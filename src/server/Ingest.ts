import { and, desc, eq, gt, sql } from "drizzle-orm"
import { type Cause, Context, Effect, Fiber, Layer, Queue, Schedule, Stream } from "effect"
import type { IncomingEvent, Props } from "../shared/Api.ts"
import { Db } from "./db/Db.ts"
import { events, payments, profiles, sessions, settings } from "./db/schema.ts"
import { GeoIp } from "./GeoIp.ts"
import { Live } from "./Live.ts"
import { Sites } from "./Sites.ts"
import { isBot, type ParsedAgent, parseUserAgent } from "./userAgent.ts"

export interface RequestInfo {
  readonly ip: string
  readonly userAgent: string
  // From a CDN header such as cf-ipcountry, when one is present.
  readonly country: string | undefined
}

type EventRow = typeof events.$inferInsert
type SessionRow = typeof sessions.$inferSelect

// What memory keeps per open visit: only what changes with each event. The
// static facts (referrer, UTM tags, device, ...) go to the database once, in
// the row written when the visit starts.
interface OpenSession {
  readonly id: string
  readonly startTs: number
  readonly endTs: number
  readonly pageviews: number
  readonly events: number
  readonly entryPath: string | null
  readonly exitPath: string | null
  readonly userId: string | null
}

interface ProfileUpdate {
  readonly siteId: string
  readonly userId: string
  readonly traits: Props
  readonly ts: number
  readonly country: string | null
  readonly browser: string | null
  readonly os: string | null
  readonly device: string | null
}

// What one tracked event writes. `session` is the full row when the visit
// starts and its changing fields after that; the writer merges them per batch.
interface Write {
  readonly event: EventRow | undefined
  readonly session: SessionRow | undefined
  readonly profile: ProfileUpdate | undefined
}

const toRow = (siteId: string, visitor: string, open: OpenSession): SessionRow => ({
  ...open,
  siteId,
  visitor,
  referrer: null,
  utmSource: null,
  utmMedium: null,
  utmCampaign: null,
  country: null,
  browser: null,
  os: null,
  device: null,
  language: null
})

const toOpen = (row: SessionRow): OpenSession => ({
  id: row.id,
  startTs: row.startTs,
  endTs: row.endTs,
  pageviews: row.pageviews,
  events: row.events,
  entryPath: row.entryPath,
  exitPath: row.exitPath,
  userId: row.userId
})

// A visit ends after this long without an event from the same visitor.
export const sessionGap = 30 * 60_000
// Batches are written once they hold this many writes, or a second after the
// first one arrived, whichever comes first.
const batchSize = 1000
const batchWindow = "1 second"
// Past this backlog new events are dropped rather than growing memory.
const queueCapacity = 50_000

export class Ingest extends Context.Service<Ingest, {
  // Returns whether the event was accepted.
  readonly track: (event: IncomingEvent, info: RequestInfo) => Effect.Effect<boolean>
}>()("smolstat/Ingest") {
  static readonly layer = Layer.effect(
    Ingest,
    Effect.gen(function* () {
      const db = yield* Db
      const sites = yield* Sites
      const geo = yield* GeoIp
      const live = yield* Live
      const secret = yield* loadSecret
      const queue = yield* Queue.dropping<Write, Cause.Done>(queueCapacity)
      const startedAt = Date.now()

      // Open visits by `${site}|${visitor}`. Expired ones are pruned below.
      const open = new Map<string, OpenSession>()

      const writeBatch = (batch: ReadonlyArray<Write>) => {
        const eventRows: Array<EventRow> = []
        const sessionRows = new Map<string, SessionRow>()
        const profileRows = new Map<string, ProfileUpdate>()
        for (const write of batch) {
          if (write.event) eventRows.push(write.event)
          if (write.session) {
            // An update keeps the static fields of a start row in the same batch.
            const before = sessionRows.get(write.session.id)
            sessionRows.set(write.session.id, before ? { ...before, ...toOpen(write.session) } : write.session)
          }
          if (write.profile) {
            const key = `${write.profile.siteId}|${write.profile.userId}`
            const before = profileRows.get(key)
            profileRows.set(key, before ? { ...write.profile, traits: { ...before.traits, ...write.profile.traits } } : write.profile)
          }
        }
        // Each statement takes its rows as one JSON parameter. A multi-row
        // VALUES list has a different text for every batch size, compiles to
        // a SQLite program of over a kilobyte per row, and makes Drizzle
        // build an object per value: megabytes for a batch of 1000. This way
        // the three statements stay the same and small. That cut about 10 MB
        // from the peak of a 20,000-event burst.
        return db.transaction((tx) =>
          Effect.gen(function* () {
            if (eventRows.length > 0) {
              yield* tx.run(sql`
                insert into ${events} (site_id, name, ts, path, visitor, session_id, user_id, country, browser, os, device, props)
                select value->>'siteId', value->>'name', value->>'ts', value->>'path', value->>'visitor', value->>'sessionId',
                       value->>'userId', value->>'country', value->>'browser', value->>'os', value->>'device', value->>'props'
                from json_each(${JSON.stringify(eventRows)})`)
            }
            if (sessionRows.size > 0) {
              yield* tx.run(sql`
                insert into ${sessions} (id, site_id, visitor, user_id, start_ts, end_ts, pageviews, events, entry_path, exit_path,
                                         referrer, utm_source, utm_medium, utm_campaign, country, browser, os, device, language)
                select value->>'id', value->>'siteId', value->>'visitor', value->>'userId', value->>'startTs', value->>'endTs',
                       value->>'pageviews', value->>'events', value->>'entryPath', value->>'exitPath', value->>'referrer',
                       value->>'utmSource', value->>'utmMedium', value->>'utmCampaign', value->>'country', value->>'browser',
                       value->>'os', value->>'device', value->>'language'
                from json_each(${JSON.stringify([...sessionRows.values()])}) where true
                on conflict (id) do update set
                  end_ts = excluded.end_ts,
                  pageviews = excluded.pageviews,
                  events = excluded.events,
                  entry_path = coalesce(${sessions.entryPath}, excluded.entry_path),
                  exit_path = coalesce(excluded.exit_path, ${sessions.exitPath}),
                  user_id = coalesce(excluded.user_id, ${sessions.userId})`)
            }
            if (profileRows.size > 0) {
              const rows = [...profileRows.values()].map((p) => ({ ...p, traits: JSON.stringify(p.traits) }))
              yield* tx.run(sql`
                insert into ${profiles} (site_id, user_id, traits, first_seen, last_seen, country, browser, os, device)
                select value->>'siteId', value->>'userId', value->>'traits', value->>'ts', value->>'ts',
                       value->>'country', value->>'browser', value->>'os', value->>'device'
                from json_each(${JSON.stringify(rows)}) where true
                on conflict (site_id, user_id) do update set
                  traits = json_patch(${profiles.traits}, excluded.traits),
                  first_seen = min(${profiles.firstSeen}, excluded.first_seen),
                  last_seen = max(${profiles.lastSeen}, excluded.last_seen),
                  country = coalesce(excluded.country, ${profiles.country}),
                  browser = coalesce(excluded.browser, ${profiles.browser}),
                  os = coalesce(excluded.os, ${profiles.os}),
                  device = coalesce(excluded.device, ${profiles.device})`)
              // Payments that came with only an email belong to whoever has it.
              const emails = [...profileRows.values()].flatMap((p) => {
                const email = p.traits["email"]
                return email === undefined || email === "" ? [] : [{ siteId: p.siteId, userId: p.userId, email: String(email).trim().toLowerCase() }]
              })
              if (emails.length > 0) {
                yield* tx.run(sql`
                  update ${payments} set user_id = j.value->>'userId'
                  from json_each(${JSON.stringify(emails)}) as j
                  where ${payments.siteId} = j.value->>'siteId' and ${payments.userId} is null and ${payments.email} = j.value->>'email'`)
              }
            }
          })
        ).pipe(
          Effect.catchCause((cause) => Effect.logError(`Dropped a batch of ${batch.length} writes`, cause))
        )
      }

      const writer = yield* Stream.fromQueue(queue).pipe(
        Stream.groupedWithin(batchSize, batchWindow),
        // A site deleted while its writes waited here takes them along.
        Stream.runForEach((batch) =>
          sites.list.pipe(Effect.flatMap((list) => {
            const known = new Set(list.map((site) => site.id))
            const siteOf = (write: Write) => write.event?.siteId ?? write.session?.siteId ?? write.profile?.siteId
            const kept = batch.filter((write) => {
              const id = siteOf(write)
              return id === undefined || known.has(id)
            })
            return kept.length > 0 ? writeBatch(kept) : Effect.void
          }))
        ),
        Effect.forkScoped
      )

      // Registered after the fork, so it runs first on shutdown: stop taking
      // events, then wait for the writer to flush what is left.
      yield* Effect.addFinalizer(() => Queue.end(queue).pipe(Effect.andThen(Fiber.await(writer))))

      yield* Effect.sync(() => {
        const cutoff = Date.now() - sessionGap
        for (const [key, session] of open) if (session.endTs < cutoff) open.delete(key)
      }).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.forkScoped)

      // A visit still open in the database from before a restart. Once the
      // process has run longer than the gap, memory holds every open visit.
      const resume = (siteId: string, visitor: string, now: number) =>
        now - startedAt > sessionGap
          ? Effect.succeed(undefined)
          : db
            .select()
            .from(sessions)
            .where(and(eq(sessions.siteId, siteId), eq(sessions.visitor, visitor), gt(sessions.endTs, now - sessionGap)))
            .orderBy(desc(sessions.endTs))
            .limit(1)
            .pipe(Effect.map((rows) => rows[0]), Effect.orElseSucceed(() => undefined))

      const track = Effect.fn("Ingest.track")(function* (event: IncomingEvent, info: RequestInfo) {
        // Apps send an install id. They aren't crawled, and their user agent
        // is the HTTP library's, so it says nothing about bots or devices.
        const app = event.v !== undefined
        const bot = !app && isBot(info.userAgent)
        // A server-side send: no browser, but it names the user.
        const fromServer = bot && event.i !== undefined
        if (bot && !fromServer) return false

        const site = yield* sites.lookup(event.s)
        if (site === undefined) return false
        const url = resolveUrl(event.u, site.domain)
        if (url === undefined || !hostMatches(url.hostname, site.domain)) return false

        const now = Date.now()
        const agent = fromServer ? undefined : app ? appAgent(event) : parseUserAgent(info.userAgent)
        const country = (fromServer ? undefined : geo.country(info.ip)) ?? info.country ?? null
        const visitor = fromServer
          ? hash(`${secret}|${site.id}|user|${event.i}`)
          : dailyVisitor(secret, site.id, app ? `app|${event.v}` : `${info.ip}|${info.userAgent}`, now)
        const userId = event.i ?? null

        const profile: ProfileUpdate | undefined = userId === null ? undefined : {
          siteId: site.id,
          userId,
          traits: event.n === "$identify" ? event.p ?? {} : {},
          ts: now,
          country,
          browser: agent?.browser ?? null,
          os: agent?.os ?? null,
          device: agent?.device ?? null
        }

        // identify() only updates the person.
        if (event.n === "$identify") {
          return profile === undefined ? false : Queue.offerUnsafe(queue, { event: undefined, session: undefined, profile })
        }

        const key = `${site.id}|${visitor}`
        let session = open.get(key)
        let started: SessionRow | undefined
        if (session === undefined || now - session.endTs > sessionGap) {
          const resumed = yield* resume(site.id, visitor, now)
          if (resumed === undefined) {
            started = newSession(site.id, visitor, now, url, event, agent, country)
            session = toOpen(started)
          } else {
            session = toOpen(resumed)
          }
        }
        const pageview = event.n === "pageview"
        session = {
          ...session,
          endTs: now,
          userId: session.userId ?? userId,
          pageviews: session.pageviews + (pageview ? 1 : 0),
          events: session.events + (pageview ? 0 : 1),
          entryPath: session.entryPath ?? (pageview ? url.pathname : null),
          exitPath: pageview ? url.pathname : session.exitPath
        }
        open.set(key, session)
        // Server sends have no browser, so nobody to show on the live view.
        if (!fromServer) {
          live.record(site.id, visitor, {
            country,
            path: url.pathname,
            browser: agent?.browser ?? null,
            os: agent?.os ?? null,
            device: agent?.device ?? null,
            userId: session.userId
          }, now)
        }

        return Queue.offerUnsafe(queue, {
          event: {
            siteId: site.id,
            name: event.n,
            ts: now,
            path: url.pathname,
            visitor,
            sessionId: session.id,
            userId,
            country,
            browser: agent?.browser ?? null,
            os: agent?.os ?? null,
            device: agent?.device ?? null,
            props: event.p && Object.keys(event.p).length > 0 ? JSON.stringify(event.p) : null
          },
          // A start row carries the static fields; later writes only what changed.
          session: started ? { ...started, ...session } : toRow(site.id, visitor, session),
          profile
        })
      })

      return Ingest.of({ track })
    })
  )
}

const newSession = (
  siteId: string,
  visitor: string,
  now: number,
  url: URL,
  event: IncomingEvent,
  agent: ReturnType<typeof parseUserAgent> | undefined,
  country: string | null
): SessionRow => {
  const params = url.searchParams
  const referrer = event.r ? parseUrl(event.r) : undefined
  return {
    id: crypto.randomUUID(),
    siteId,
    visitor,
    userId: null,
    startTs: now,
    endTs: now,
    pageviews: 0,
    events: 0,
    entryPath: null,
    exitPath: null,
    referrer: referrer && referrer.hostname !== url.hostname ? referrer.hostname.replace(/^www\./, "") : null,
    utmSource: tag(params.get("utm_source") ?? params.get("ref") ?? params.get("source")),
    utmMedium: tag(params.get("utm_medium")),
    utmCampaign: tag(params.get("utm_campaign")),
    country,
    browser: agent?.browser ?? null,
    os: agent?.os ?? null,
    device: agent?.device ?? null,
    language: event.l ?? null
  }
}

const tag = (value: string | null) => {
  const trimmed = value?.trim().slice(0, 100)
  return trimmed ? trimmed : null
}

// The secret salts visitor hashes. It lives in the database so visitors stay
// stable across restarts, and it is never sent anywhere.
const loadSecret = Effect.gen(function* () {
  const db = yield* Db
  const [row] = yield* db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, "visitor_secret"))
  if (row !== undefined) return row.value
  const value = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")
  yield* db.insert(settings).values({ key: "visitor_secret", value })
  return value
}).pipe(Effect.orDie)

// A browser visitor is a hash of the day, site, IP and user agent, so no
// cookie is set and the same person counts as a new visitor the next day (UTC).
// An app visitor is the same with its install id in place of IP and user agent:
// the id never reaches the database, so visits can't be joined across days.
const dailyVisitor = (secret: string, siteId: string, device: string, now: number) => {
  const day = new Date(now).toISOString().slice(0, 10)
  return hash(`${secret}|${day}|${siteId}|${device}`)
}

const hash = (input: string) => new Bun.CryptoHasher("sha256").update(input).digest("hex").slice(0, 16)

const parseUrl = (input: string) => URL.parse(input) ?? undefined

// A bare path, such as an app's screen, is a page on the site's own domain.
export const resolveUrl = (input: string, domain: string) =>
  (input.startsWith("/") && !input.startsWith("//") ? URL.parse(input, `https://${domain}`) : URL.parse(input)) ?? undefined

const osNames = new Map([
  ["ios", "iOS"],
  ["ipados", "iOS"],
  ["android", "Android"],
  ["macos", "macOS"],
  ["windows", "Windows"],
  ["linux", "Linux"],
  ["visionos", "visionOS"],
  ["tvos", "tvOS"],
  ["watchos", "watchOS"]
])

// What an app says about itself, in the names the dashboard uses for browsers:
// React Native's Platform.OS ("ios") reads the same as Swift's "iOS".
export const appAgent = (event: IncomingEvent): ParsedAgent => {
  const os = event.o === undefined || event.o === "" ? "Other" : osNames.get(event.o.toLowerCase()) ?? event.o
  return {
    browser: "App",
    os,
    device: event.d ?? (os === "macOS" || os === "Windows" || os === "Linux" ? "Desktop" : "Mobile")
  }
}

export const hostMatches = (hostname: string, domain: string) => {
  const host = hostname.toLowerCase().replace(/^www\./, "")
  return host === domain || host.endsWith(`.${domain}`)
}
