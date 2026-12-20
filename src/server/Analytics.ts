import { and, desc, eq, gte, isNotNull, like, lt, or, type SQL, sql } from "drizzle-orm"
import { Context, Effect, Layer, Option, Schema } from "effect"
import {
  type Dimension,
  type EventFilters,
  type EventPage,
  type EventRow,
  type Facets,
  type Journey,
  type JourneyVisit,
  type Money,
  type PeoplePage,
  type Person,
  PersonNotFound,
  type Point,
  Props,
  type Range,
  type Row,
  SiteNotFound,
  type Stats,
  type Totals
} from "../shared/Api.ts"
import { bucketsOf, resolve, type Window } from "../shared/range.ts"
import { Db } from "./db/Db.ts"
import { events, profiles, rollups, sessions } from "./db/schema.ts"
import { day, dayKey, floorDay, Rollups, sessionColumns } from "./Rollups.ts"
import { Payments } from "./Payments.ts"
import { Sites } from "./Sites.ts"

// The window a range covers now.
export const window = (range: Range, now = Date.now()): Window => resolve(range, now)

export interface FunnelStep {
  readonly step: string
  readonly visitors: number
}

// Narrows a breakdown to the visits where an event happened, or to a country.
export interface BreakdownFilters {
  readonly event?: string | undefined
  readonly country?: string | undefined
}

// Where a journey starts: a person, a visit, or one event.
export type JourneyStart =
  | { readonly userId: string }
  | { readonly sessionId: string }
  | { readonly eventId: number }

export interface PropertySummary {
  readonly key: string
  readonly values: ReadonlyArray<{ readonly value: string; readonly count: number }>
}

export class Analytics extends Context.Service<Analytics, {
  readonly stats: (siteId: string, range: Range) => Effect.Effect<Stats, SiteNotFound>
  // The totals, the previous span's totals and the series, without breakdowns.
  readonly headline: (siteId: string, range: Range) => Effect.Effect<Pick<Stats, "totals" | "previous" | "series">, SiteNotFound>
  readonly breakdown: (
    siteId: string,
    range: Range,
    dimension: Dimension,
    limit: number,
    filters?: BreakdownFilters
  ) => Effect.Effect<ReadonlyArray<Row>, SiteNotFound>
  readonly events: (siteId: string, filters: EventFilters) => Effect.Effect<EventPage, SiteNotFound>
  readonly facets: (siteId: string, range: Range) => Effect.Effect<Facets, SiteNotFound>
  readonly people: (siteId: string, query: { readonly q?: string | undefined; readonly limit?: number | undefined }) => Effect.Effect<PeoplePage, SiteNotFound>
  readonly person: (siteId: string, userId: string) => Effect.Effect<Person, SiteNotFound | PersonNotFound>
  readonly properties: (siteId: string, range: Range, event: string) => Effect.Effect<ReadonlyArray<PropertySummary>, SiteNotFound>
  readonly funnel: (siteId: string, range: Range, steps: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<FunnelStep>, SiteNotFound>
  readonly journey: (siteId: string, start: JourneyStart, limit: number) => Effect.Effect<Journey, SiteNotFound>
}>()("smolstat/Analytics") {
  static readonly layer = Layer.effect(
    Analytics,
    Effect.gen(function* () {
      const db = yield* Db
      const sites = yield* Sites
      const rollups_ = yield* Rollups
      const payments = yield* Payments

      const requireSite = (siteId: string) =>
        sites.lookup(siteId).pipe(
          Effect.flatMap((site) => site === undefined ? Effect.fail(new SiteNotFound({ id: siteId })) : Effect.succeed(site))
        )

      // A span [from, to) splits into whole rolled-up days in the middle and
      // live edges: the partial first day, and days not rolled up yet.
      const split = (from: number, to: number, rolledUntil: number) => {
        const rollFrom = Math.min(Math.ceil(from / day) * day, to)
        const rollTo = Math.max(rollFrom, Math.min(floorDay(to), rolledUntil))
        const live = ([[from, rollFrom], [rollTo, to]] as const).filter(([a, b]) => b > a)
        return { live, rolled: rollTo > rollFrom ? ([dayKey(rollFrom), dayKey(rollTo)] as const) : undefined }
      }

      const emptyAggregate: Aggregate = { visitors: 0, visits: 0, pageviews: 0, events: 0, bounces: 0, viewed: 0, duration: 0 }
      const addAggregates = (a: Aggregate, b: Aggregate): Aggregate => ({
        visitors: a.visitors + b.visitors,
        visits: a.visits + b.visits,
        pageviews: a.pageviews + b.pageviews,
        events: a.events + b.events,
        bounces: a.bounces + b.bounces,
        viewed: a.viewed + b.viewed,
        duration: a.duration + b.duration
      })

      const liveAggregate = (siteId: string, from: number, to: number) =>
        db.get<Aggregate>(sql`
          select count(distinct ${sessions.visitor}) as visitors, count(*) as visits,
                 coalesce(sum(${sessions.pageviews}), 0) as pageviews, coalesce(sum(${sessions.events}), 0) as events,
                 coalesce(sum(${sessions.pageviews} = 1 and ${sessions.events} = 0), 0) as bounces,
                 coalesce(sum(${sessions.pageviews} > 0), 0) as viewed,
                 coalesce(sum(${sessions.endTs} - ${sessions.startTs}), 0) as duration
          from ${sessions}
          where ${sessions.siteId} = ${siteId} and ${sessions.startTs} >= ${from} and ${sessions.startTs} < ${to}
        `).pipe(Effect.map((row) => row ?? emptyAggregate))

      const rolledAggregate = (siteId: string, [fromDay, toDay]: readonly [string, string]) =>
        db.get<Aggregate>(sql`
          select coalesce(sum(visitors), 0) as visitors, coalesce(sum(count), 0) as visits, coalesce(sum(pageviews), 0) as pageviews,
                 coalesce(sum(events), 0) as events, coalesce(sum(bounces), 0) as bounces, coalesce(sum(viewed), 0) as viewed,
                 coalesce(sum(duration), 0) as duration
          from ${rollups}
          where site_id = ${siteId} and dimension = '_totals' and day >= ${fromDay} and day < ${toDay}
        `).pipe(Effect.map((row) => row ?? emptyAggregate))

      // People are counted live: the same person often returns across days.
      // The partial index makes this an index-only scan.
      const peopleBetween = (siteId: string, from: number, to: number) =>
        db.get<{ n: number }>(sql`
          select count(distinct user_id) as n from ${sessions} indexed by sessions_site_start_user
          where site_id = ${siteId} and start_ts >= ${from} and start_ts < ${to} and user_id is not null
        `).pipe(Effect.map((row) => row?.n ?? 0))

      const totalsBetween = Effect.fnUntraced(function* (siteId: string, from: number, to: number, rolledUntil: number) {
        const { live, rolled } = split(from, to, rolledUntil)
        const parts = yield* Effect.all([
          ...live.map(([a, b]) => liveAggregate(siteId, a, b)),
          ...(rolled ? [rolledAggregate(siteId, rolled)] : [])
        ])
        const people = yield* peopleBetween(siteId, from, to)
        return toTotals(parts.reduce(addAggregates, emptyAggregate), people)
      })

      // Session dimensions count visitors and visits; event dimensions count
      // visitors and events.
      const liveSessionDimension = (siteId: string, from: number, to: number, dimension: Dimension, limit: number) => {
        const [, column, fallback] = sessionColumns.find(([d]) => d === dimension) ?? sessionColumns[0]!
        const value = fallback === undefined ? sql.raw(column) : sql`coalesce(${sql.raw(column)}, ${fallback})`
        return db.all<RawRow>(sql`
          select ${value} as name, count(distinct visitor) as visitors, count(*) as count from ${sessions}
          where site_id = ${siteId} and start_ts >= ${from} and start_ts < ${to}
            ${fallback === undefined ? sql`and ${sql.raw(column)} is not null` : sql``}
          group by 1 order by 2 desc, 3 desc limit ${limit}`)
      }

      const liveEventDimension = (siteId: string, from: number, to: number, dimension: "pages" | "events", limit: number) =>
        db.all<RawRow>(sql`
          select ${dimension === "pages" ? sql.raw("path") : sql.raw("name")} as name, count(distinct visitor) as visitors, count(*) as count
          from ${events}
          where site_id = ${siteId} and ts >= ${from} and ts < ${to} and ${dimension === "pages" ? sql`name = 'pageview'` : sql`name != 'pageview'`}
          group by 1 order by 2 desc, 3 desc limit ${limit}`)

      const rolledDimension = (siteId: string, [fromDay, toDay]: readonly [string, string], dimension: Dimension, limit: number) =>
        db.all<RawRow>(sql`
          select value as name, sum(visitors) as visitors, sum(count) as count from ${rollups}
          where site_id = ${siteId} and dimension = ${dimension} and day >= ${fromDay} and day < ${toDay}
          group by value order by 2 desc, 3 desc limit ${limit}`)

      // Each part fetches more than it shows, so merging the parts keeps the
      // true leaders.
      const dimensionBetween = Effect.fnUntraced(function* (
        siteId: string,
        from: number,
        to: number,
        rolledUntil: number,
        dimension: Dimension,
        limit: number
      ) {
        const { live, rolled } = split(from, to, rolledUntil)
        const fetch = Math.max(limit * 3, 30)
        const liveQuery = (a: number, b: number) =>
          dimension === "pages" || dimension === "events"
            ? liveEventDimension(siteId, a, b, dimension, fetch)
            : liveSessionDimension(siteId, a, b, dimension, fetch)
        const parts = yield* Effect.all([
          ...live.map(([a, b]) => liveQuery(a, b)),
          ...(rolled ? [rolledDimension(siteId, rolled, dimension, fetch)] : [])
        ])
        const merged = new Map<string, Row>()
        for (const row of parts.flat()) {
          const name = row.name ?? "(none)"
          const before = merged.get(name)
          merged.set(name, {
            name,
            visitors: (before?.visitors ?? 0) + row.visitors,
            count: (before?.count ?? 0) + row.count
          })
        }
        return [...merged.values()].sort((a, b) => b.visitors - a.visitors || b.count - a.count).slice(0, limit)
      })

      const seriesBetween = Effect.fnUntraced(function* (siteId: string, win: Window, rolledUntil: number) {
        const { since: from, until: to, step } = win
        const bucket = sql<string>`strftime(${step.format}, ${sessions.startTs} / 1000, 'unixepoch')`
        // Minute and hour buckets always come from live sessions.
        const { live, rolled } = step.unit !== "day" ? { live: [[from, to]] as const, rolled: undefined } : split(from, to, rolledUntil)
        const parts = yield* Effect.all([
          ...live.map(([a, b]) =>
            db
              .select({ bucket, visitors: sql<number>`count(distinct ${sessions.visitor})`, pageviews: sql<number>`coalesce(sum(${sessions.pageviews}), 0)` })
              .from(sessions)
              .where(and(eq(sessions.siteId, siteId), gte(sessions.startTs, a), lt(sessions.startTs, b)))
              .groupBy(bucket)
          ),
          ...(rolled
            ? [db.all<{ bucket: string; visitors: number; pageviews: number }>(sql`
                select day as bucket, visitors, pageviews from ${rollups}
                where site_id = ${siteId} and dimension = '_totals' and day >= ${rolled[0]} and day < ${rolled[1]}`)]
            : [])
        ])
        return fillSeries(parts.flat(), win)
      })

      const stats = Effect.fn("Analytics.stats")(function* (siteId: string, range: Range) {
        yield* requireSite(siteId)
        const win = window(range)
        const { since, until, previous: before } = win
        const rolledUntil = yield* rollups_.rolledUntil(siteId)
        const top = (dimension: Dimension) => dimensionBetween(siteId, since, until, rolledUntil, dimension, 10)
        const [totals, previous, series, breakdowns] = yield* Effect.all([
          totalsBetween(siteId, since, until, rolledUntil),
          totalsBetween(siteId, before.since, before.until, rolledUntil),
          seriesBetween(siteId, win, rolledUntil),
          Effect.all({
            pages: top("pages"),
            entryPages: top("entryPages"),
            exitPages: top("exitPages"),
            referrers: top("referrers"),
            utmSources: top("utmSources"),
            utmMediums: top("utmMediums"),
            utmCampaigns: top("utmCampaigns"),
            countries: top("countries"),
            browsers: top("browsers"),
            os: top("os"),
            devices: top("devices"),
            languages: top("languages"),
            events: top("events")
          })
        ]).pipe(Effect.orDie)
        return { totals, previous, series, breakdowns } satisfies Stats
      })

      const headline = Effect.fn("Analytics.headline")(function* (siteId: string, range: Range) {
        yield* requireSite(siteId)
        const win = window(range)
        const { since, until, previous: before } = win
        const rolledUntil = yield* rollups_.rolledUntil(siteId)
        const [totals, previous, series] = yield* Effect.all([
          totalsBetween(siteId, since, until, rolledUntil),
          totalsBetween(siteId, before.since, before.until, rolledUntil),
          seriesBetween(siteId, win, rolledUntil)
        ]).pipe(Effect.orDie)
        return { totals, previous, series }
      })

      // With a filter, the rollups can't answer, so it reads the visits and
      // events of the range. The event filter keeps the visits it happened in.
      const filteredDimension = (siteId: string, from: number, to: number, dimension: Dimension, limit: number, filters: BreakdownFilters) => {
        const country = filters.country ? sql`and country = ${filters.country}` : sql``
        const eventVisits = filters.event
          ? sql`select session_id from ${events} indexed by events_site_name_ts
                where site_id = ${siteId} and name = ${filters.event} and ts >= ${from} and ts < ${to}`
          : undefined
        if (dimension === "pages" || dimension === "events") {
          return db.all<RawRow>(sql`
            select ${dimension === "pages" ? sql.raw("path") : sql.raw("name")} as name, count(distinct visitor) as visitors, count(*) as count
            from ${events}
            where site_id = ${siteId} and ts >= ${from} and ts < ${to} and ${dimension === "pages" ? sql`name = 'pageview'` : sql`name != 'pageview'`}
              ${country} ${eventVisits ? sql`and session_id in (${eventVisits})` : sql``}
            group by 1 order by 2 desc, 3 desc limit ${limit}`)
        }
        const [, column, fallback] = sessionColumns.find(([d]) => d === dimension) ?? sessionColumns[0]!
        const value = fallback === undefined ? sql.raw(column) : sql`coalesce(${sql.raw(column)}, ${fallback})`
        // With an event, the visits it happened in, even one that started before the range.
        const which = eventVisits ? sql`id in (${eventVisits})` : sql`start_ts >= ${from} and start_ts < ${to}`
        return db.all<RawRow>(sql`
          select ${value} as name, count(distinct visitor) as visitors, count(*) as count from ${sessions}
          where site_id = ${siteId} and ${which} ${country}
            ${fallback === undefined ? sql`and ${sql.raw(column)} is not null` : sql``}
          group by 1 order by 2 desc, 3 desc limit ${limit}`)
      }

      const breakdown = Effect.fn("Analytics.breakdown")(function* (
        siteId: string,
        range: Range,
        dimension: Dimension,
        limit: number,
        filters: BreakdownFilters = {}
      ) {
        yield* requireSite(siteId)
        const { since, until } = window(range)
        const capped = Math.min(Math.max(limit, 1), 100)
        if (filters.event || filters.country) {
          const rows = yield* filteredDimension(siteId, since, until, dimension, capped, filters).pipe(Effect.orDie)
          return rows.map((row) => ({ name: row.name ?? "(none)", visitors: row.visitors, count: row.count }))
        }
        const rolledUntil = yield* rollups_.rolledUntil(siteId)
        return yield* dimensionBetween(siteId, since, until, rolledUntil, dimension, capped).pipe(Effect.orDie)
      })

      const eventWhere = (siteId: string, filters: EventFilters) => {
        const { since, until } = window(filters.range)
        const prop = filters.prop ? parseProp(filters.prop) : undefined
        return and(
          eq(events.siteId, siteId),
          gte(events.ts, since),
          lt(events.ts, until),
          filters.name ? eq(events.name, filters.name) : undefined,
          filters.country ? eq(events.country, filters.country) : undefined,
          filters.browser ? eq(events.browser, filters.browser) : undefined,
          filters.os ? eq(events.os, filters.os) : undefined,
          filters.device ? eq(events.device, filters.device) : undefined,
          filters.path ? like(events.path, `%${escapeLike(filters.path)}%`) : undefined,
          filters.person ? eq(events.userId, filters.person) : undefined,
          prop ? sql`cast(json_extract(${events.props}, ${prop.path}) as text) = ${prop.value}` : undefined,
          filters.source
            ? or(
              like(sessions.referrer, `%${escapeLike(filters.source)}%`),
              like(sessions.utmSource, `%${escapeLike(filters.source)}%`)
            )
            : undefined
        )
      }

      // An event's visit, for its referrer, UTM tags and landing page.
      const visitOf = and(eq(sessions.id, events.sessionId), eq(sessions.siteId, events.siteId))

      const eventsPage = Effect.fn("Analytics.events")(function* (siteId: string, filters: EventFilters) {
        yield* requireSite(siteId)
        const where = eventWhere(siteId, filters)
        const limit = Math.min(Math.max(filters.limit ?? 50, 1), 500)
        const [found, count] = yield* Effect.all([
          db
            .select({
              event: events,
              email: sql<string | null>`nullif(${profiles.traits}->>'email', '')`,
              visit: {
                referrer: sessions.referrer,
                utmSource: sessions.utmSource,
                utmMedium: sessions.utmMedium,
                utmCampaign: sessions.utmCampaign,
                entryPath: sessions.entryPath
              }
            })
            .from(events)
            .leftJoin(sessions, visitOf)
            .leftJoin(profiles, and(eq(profiles.siteId, events.siteId), eq(profiles.userId, events.userId)))
            .where(where)
            .orderBy(desc(events.ts), desc(events.id))
            .limit(limit),
          // The count joins the visit only when the filter needs it.
          filters.source
            ? db.select({ n: sql<number>`count(*)` }).from(events).leftJoin(sessions, visitOf).where(where)
            : db.select({ n: sql<number>`count(*)` }).from(events).where(where)
        ]).pipe(Effect.orDie)
        return {
          rows: found.map(({ event, email, visit }) => toEventRow(event, email, visit)),
          total: count[0]?.n ?? 0
        } satisfies EventPage
      })

      // Filter choices come from the same rollups as the overview.
      const facets = Effect.fn("Analytics.facets")(function* (siteId: string, range: Range) {
        yield* requireSite(siteId)
        const { since, until } = window(range)
        const rolledUntil = yield* rollups_.rolledUntil(siteId)
        const all = (dimension: Dimension) => dimensionBetween(siteId, since, until, rolledUntil, dimension, 100)
        const [totals, names, countries, browsers, os, devices] = yield* Effect.all([
          totalsBetween(siteId, since, until, rolledUntil),
          all("events"),
          all("countries"),
          all("browsers"),
          all("os"),
          all("devices")
        ]).pipe(Effect.orDie)
        const values = (list: ReadonlyArray<Row>) =>
          list.map((row) => row.name).filter((name) => name !== "Unknown").sort((a, b) => a.localeCompare(b))
        return {
          names: [
            ...(totals.pageviews > 0 ? [{ name: "pageview", visitors: totals.visitors, count: totals.pageviews }] : []),
            ...names
          ],
          countries: values(countries),
          browsers: values(browsers),
          os: values(os),
          devices: values(devices)
        } satisfies Facets
      })

      const eventCount = sql<number>`(select count(*) from ${events} where ${events.siteId} = ${profiles.siteId} and ${events.userId} = ${profiles.userId})`

      const people = Effect.fn("Analytics.people")(function* (siteId: string, query: { readonly q?: string | undefined; readonly limit?: number | undefined }) {
        yield* requireSite(siteId)
        const q = query.q?.trim()
        const where = and(
          eq(profiles.siteId, siteId),
          q ? or(like(profiles.userId, `%${escapeLike(q)}%`), like(profiles.traits, `%${escapeLike(q)}%`)) : undefined
        )
        const limit = Math.min(Math.max(query.limit ?? 50, 1), 500)
        const [found, count] = yield* Effect.all([
          db.select({ profile: profiles, events: eventCount }).from(profiles).where(where).orderBy(desc(profiles.lastSeen)).limit(limit),
          db.select({ n: sql<number>`count(*)` }).from(profiles).where(where)
        ]).pipe(Effect.orDie)
        const revenue = yield* payments.forPeople(siteId, found.map(({ profile }) => profile.userId))
        return {
          rows: found.map(({ profile, events }) => toPerson(profile, events, revenue.get(profile.userId) ?? [])),
          total: count[0]?.n ?? 0
        } satisfies PeoplePage
      })

      const person = Effect.fn("Analytics.person")(function* (siteId: string, userId: string) {
        yield* requireSite(siteId)
        const [found] = yield* db
          .select({ profile: profiles, events: eventCount })
          .from(profiles)
          .where(and(eq(profiles.siteId, siteId), eq(profiles.userId, userId)))
          .pipe(Effect.orDie)
        if (found === undefined) return yield* new PersonNotFound({ userId })
        const revenue = yield* payments.forPeople(siteId, [userId])
        return toPerson(found.profile, found.events, revenue.get(userId) ?? [])
      })

      const properties = Effect.fn("Analytics.properties")(function* (siteId: string, range: Range, event: string) {
        yield* requireSite(siteId)
        const { since, until } = window(range)
        const found = yield* db
          .select({ props: events.props })
          .from(events)
          .where(
            and(eq(events.siteId, siteId), eq(events.name, event), gte(events.ts, since), lt(events.ts, until), isNotNull(events.props))
          )
          .orderBy(desc(events.ts))
          .limit(5000)
          .pipe(Effect.orDie)
        const counts = new Map<string, Map<string, number>>()
        for (const row of found) {
          for (const [key, value] of Object.entries(parseProps(row.props) ?? {})) {
            const values = counts.get(key) ?? new Map<string, number>()
            values.set(String(value), (values.get(String(value)) ?? 0) + 1)
            counts.set(key, values)
          }
        }
        return [...counts].map(([key, values]) => ({
          key,
          values: [...values].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([value, count]) => ({ value, count }))
        }))
      })

      // Each step counts the people who did it after the previous one. A person
      // is the identified user when there is one, else the anonymous visitor.
      // Events from before someone signs in carry no user id, so a visitor who
      // signs in during the range counts as that user for all their events:
      // signup_view → signup follows the same person across the sign-up.
      const funnel = Effect.fn("Analytics.funnel")(function* (siteId: string, range: Range, steps: ReadonlyArray<string>) {
        yield* requireSite(siteId)
        if (steps.length === 0) return []
        const { since, until } = window(range)
        const matches = (step: string) => {
          const [name, path] = step.startsWith("pageview:") ? ["pageview", step.slice("pageview:".length)] : [step, undefined]
          return path === undefined ? sql`name = ${name}` : sql`name = ${name} and path = ${path}`
        }
        const inRange = sql`site_id = ${siteId} and ts >= ${since} and ts < ${until}`
        const names = [...new Set(steps.map((step) => step.startsWith("pageview:") ? "pageview" : step))]
        const ctes = steps.map((step, index) =>
          index === 0
            ? sql`s0 as (select person, min(ts) as ts from stitched where ${matches(step)} group by person)`
            : sql`${sql.raw(`s${index}`)} as (
                select stitched.person, min(stitched.ts) as ts from stitched
                join ${sql.raw(`s${index - 1}`)} as prev on prev.person = stitched.person and stitched.ts > prev.ts
                where ${matches(step)} group by stitched.person)`
        )
        const counts = steps.map((_, index) => sql`(select count(*) from ${sql.raw(`s${index}`)}) as ${sql.raw(`c${index}`)}`)
        const row = yield* db.get<Record<string, number>>(sql`
          with signedIn as (
            select visitor, min(user_id) as user_id from ${events} where ${inRange} and user_id is not null group by visitor
          ),
          stitched as materialized (
            select e.name, e.path, e.ts, coalesce(e.user_id, signedIn.user_id, e.visitor) as person
            from ${events} as e left join signedIn on signedIn.visitor = e.visitor
            where e.site_id = ${siteId} and e.ts >= ${since} and e.ts < ${until}
              and e.name in (${sql.join(names.map((name) => sql`${name}`), sql`, `)})
          ),
          ${sql.join(ctes, sql`, `)}
          select ${sql.join(counts, sql`, `)}`).pipe(Effect.orDie)
        return steps.map((step, index) => ({ step, visitors: row?.[`c${index}`] ?? 0 }))
      })

      // A person's visits in order, each with its referrer, landing page and
      // events. From a visit or an event it follows the same visitor (whose id
      // is the same for a day on the web) and, once they signed in, the user.
      const journey = Effect.fn("Analytics.journey")(function* (siteId: string, start: JourneyStart, limit: number) {
        yield* requireSite(siteId)
        const capped = Math.min(Math.max(limit, 1), 50)
        const anchor = "userId" in start
          ? { userId: start.userId, visitor: undefined }
          : yield* Effect.gen(function* () {
            const [found] = "sessionId" in start
              ? yield* db.select({ visitor: sessions.visitor, userId: sessions.userId }).from(sessions)
                .where(and(eq(sessions.siteId, siteId), eq(sessions.id, start.sessionId)))
              : yield* db.select({ visitor: events.visitor, userId: sql<string | null>`coalesce(${events.userId}, ${sessions.userId})` })
                .from(events).leftJoin(sessions, and(eq(sessions.id, events.sessionId), eq(sessions.siteId, events.siteId)))
                .where(and(eq(events.siteId, siteId), eq(events.id, start.eventId)))
            return { userId: found?.userId ?? null, visitor: found?.visitor }
          }).pipe(Effect.orDie)
        if (anchor.userId === null && anchor.visitor === undefined) return { userId: null, visits: [], total: 0 } satisfies Journey
        // The visitors the user was seen as, so visits from before they signed in count too.
        const visitors = anchor.userId === null
          ? [anchor.visitor!]
          : yield* db.selectDistinct({ visitor: events.visitor }).from(events)
            .where(and(eq(events.siteId, siteId), eq(events.userId, anchor.userId)))
            .pipe(Effect.orDie, Effect.map((rows) => [...new Set([...rows.map((row) => row.visitor), ...(anchor.visitor ? [anchor.visitor] : [])])]))
        const whose = and(
          eq(sessions.siteId, siteId),
          or(
            visitors.length > 0 ? sql`${sessions.visitor} in (${sql.join(visitors.map((v) => sql`${v}`), sql`, `)})` : undefined,
            anchor.userId === null ? undefined : eq(sessions.userId, anchor.userId)
          )
        )
        const [visits, count] = yield* Effect.all([
          db.select().from(sessions).where(whose).orderBy(sessions.startTs).limit(capped),
          db.select({ n: sql<number>`count(*)` }).from(sessions).where(whose)
        ]).pipe(Effect.orDie)
        const ids = visits.map((visit) => visit.id)
        const happened = ids.length === 0 ? [] : yield* db
          .select({ sessionId: events.sessionId, ts: events.ts, name: events.name, path: events.path, userId: events.userId, props: events.props })
          .from(events)
          .where(and(eq(events.siteId, siteId), sql`${events.sessionId} in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`))
          .orderBy(events.ts, events.id)
          .limit(2000)
          .pipe(Effect.orDie)
        return {
          userId: anchor.userId,
          visits: visits.map((visit): JourneyVisit => ({
            sessionId: visit.id,
            visitor: visit.visitor,
            startTs: visit.startTs,
            endTs: visit.endTs,
            referrer: visit.referrer,
            utmSource: visit.utmSource,
            utmMedium: visit.utmMedium,
            utmCampaign: visit.utmCampaign,
            entryPath: visit.entryPath,
            country: visit.country,
            device: visit.device,
            events: happened
              .filter((event) => event.sessionId === visit.id)
              .map(({ ts, name, path, userId, props }) => ({ ts, name, path, userId, props: parseProps(props) }))
          })),
          total: count[0]?.n ?? 0
        } satisfies Journey
      })

      return Analytics.of({ stats, headline, breakdown, events: eventsPage, facets, people, person, properties, funnel, journey })
    })
  )
}

interface Aggregate {
  readonly visitors: number
  readonly visits: number
  readonly pageviews: number
  readonly events: number
  readonly bounces: number
  readonly viewed: number
  // summed visit length in milliseconds
  readonly duration: number
}

interface RawRow {
  readonly name: string | null
  readonly visitors: number
  readonly count: number
}

const toTotals = (a: Aggregate, people: number): Totals => ({
  visitors: a.visitors,
  pageviews: a.pageviews,
  visits: a.visits,
  bounceRate: a.viewed === 0 ? 0 : Math.round((a.bounces / a.viewed) * 100),
  duration: a.visits === 0 ? 0 : Math.round(a.duration / a.visits / 1000),
  events: a.events,
  people
})

const decodeProps = Schema.decodeUnknownOption(Schema.fromJsonString(Props))

const parseProps = (input: string | null): Props | null =>
  input === null ? null : Option.getOrNull(decodeProps(input))

interface VisitColumns {
  readonly referrer: string | null
  readonly utmSource: string | null
  readonly utmMedium: string | null
  readonly utmCampaign: string | null
  readonly entryPath: string | null
}

const toEventRow = (row: typeof events.$inferSelect, email: string | null, visit: VisitColumns | null): EventRow => ({
  id: row.id,
  ts: row.ts,
  name: row.name,
  path: row.path,
  visitor: row.visitor,
  sessionId: row.sessionId,
  userId: row.userId,
  email: email === null ? null : String(email),
  country: row.country,
  browser: row.browser,
  os: row.os,
  device: row.device,
  props: parseProps(row.props),
  referrer: visit?.referrer ?? null,
  utmSource: visit?.utmSource ?? null,
  utmMedium: visit?.utmMedium ?? null,
  utmCampaign: visit?.utmCampaign ?? null,
  entryPath: visit?.entryPath ?? null
})

const toPerson = (row: typeof profiles.$inferSelect, events: number, revenue: ReadonlyArray<Money>): Person => ({
  userId: row.userId,
  traits: parseProps(row.traits) ?? {},
  firstSeen: row.firstSeen,
  lastSeen: row.lastSeen,
  country: row.country,
  browser: row.browser,
  os: row.os,
  device: row.device,
  events,
  revenue
})

// "plan=pro" filters on props.plan. The key goes into a bound JSON path.
const parseProp = (input: string) => {
  const at = input.indexOf("=")
  if (at <= 0) return undefined
  const key = input.slice(0, at).trim().replace(/["\\]/g, "")
  return { path: `$."${key}"`, value: input.slice(at + 1).trim() }
}

const escapeLike = (input: string) => input.replace(/[%_]/g, "")

// Every bucket in the range gets a point, so the chart shows quiet hours as zero.
const fillSeries = (found: ReadonlyArray<{ bucket: string; visitors: number; pageviews: number }>, win: Window): Array<Point> => {
  const byBucket = new Map(found.map((point) => [point.bucket, point]))
  return bucketsOf(win).map((bucket) => {
    const point = byBucket.get(bucket)
    return { bucket, visitors: point?.visitors ?? 0, pageviews: point?.pageviews ?? 0 }
  })
}
