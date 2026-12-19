// RevenueCat's webhook: every RevenueCat project posts its purchases,
// renewals and refunds to /api/revenuecat/webhook with an Authorization
// header smolstat made. RevenueCat has no API to list past transactions, so
// what it sent before the webhook was added stays out.
//
// A purchase is recorded in USD, RevenueCat's `price`, so one app's revenue
// stays one number across the stores' many local currencies. It is what the
// customer paid: RevenueCat sends the store's commission and the tax only as
// estimated percentages of it, as Stripe's charges are before Stripe's fees.
//
// A refund comes as a CANCELLATION whose reason is CUSTOMER_SUPPORT, with a
// negative price. RevenueCat sends it only when a subscription's latest
// period is refunded, so refunds of earlier periods don't show. Retries
// resend an event with the same id; recording a transaction again replaces it. Trials and offers that cost nothing, and
// sandbox purchases, are left out. While Stripe is connected, purchases
// RevenueCat billed through Stripe (its Stripe and Web Billing stores) are
// left to the Stripe connection, which sees the same charges.
//
// Each purchase is routed to a site, in this order: the site its subscriber's
// `smolstat_site` (or `site`) attribute names, the site its app is routed to,
// the site its project is sent to, the fallback site. A project added with an
// API key gets its own webhook URL, `?project=<id>`, so each app that posts
// there is known to belong to it. A purchase nothing routes is kept under no site until a
// route takes it.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { and, eq, inArray, like, sql } from "drizzle-orm"
import { Config, Context, Effect, Layer, Option, Ref, Schema, Semaphore } from "effect"
import { RevenueCatEvent, RevenueCatKeyFailed, type RevenueCatProject, type RevenueCatRoute, type RevenueCatStatus } from "../shared/Api.ts"
import { formatMoney, toMajor, toMinor } from "../shared/money.ts"
import { Db } from "./db/Db.ts"
import { payments, settings } from "./db/schema.ts"
import { type ImportedPayment, Payments, toMoney } from "./Payments.ts"
import { listProjects, overview, type OverviewResult, revenueCatApiUrl } from "./RevenueCatApi.ts"
import { Sites } from "./Sites.ts"
import { routeCharge, stripeAccountPrefix } from "./Stripe.ts"

const day = 86_400_000
const currency = "USD"
export const revenueCatWebhookPath = "/api/revenuecat/webhook"

const keys = {
  secret: "revenuecat_secret",
  routes: "revenuecat_routes",
  // apps seen, with their store
  apps: "revenuecat_apps",
  lastEvent: "revenuecat_last_event",
  // projects with a v2 API key, for their current totals
  projects: "revenuecat_projects",
  // which project each app's events came through
  appProjects: "revenuecat_app_projects"
} as const

// How long a project's overview is shown before it is read again. RevenueCat
// allows 25 metrics calls a minute per project and computes them slowly anyway.
const overviewFresh = 10 * 60_000
const overviewRetry = 2 * 60_000

// What RevenueCat posts: `{ api_version, event }`. Only the fields read below.
const Attributes = Schema.Record(Schema.String, Schema.Struct({ value: Schema.optional(Schema.NullOr(Schema.String)) }))
const optional = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema))
const Event = Schema.Struct({
  id: optional(Schema.String),
  type: Schema.String,
  app_id: optional(Schema.String),
  app_user_id: optional(Schema.String),
  original_app_user_id: optional(Schema.String),
  aliases: optional(Schema.Array(Schema.String)),
  product_id: optional(Schema.String),
  transaction_id: optional(Schema.String),
  // USD; 0 for a free trial, negative on a refund
  price: optional(Schema.Number),
  purchased_at_ms: optional(Schema.Number),
  event_timestamp_ms: optional(Schema.Number),
  // SANDBOX or PRODUCTION
  environment: optional(Schema.String),
  store: optional(Schema.String),
  cancel_reason: optional(Schema.String),
  subscriber_attributes: optional(Attributes)
})
export type Event = typeof Event.Type
const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ event: Event })))

// The value RevenueCat sends as the Authorization header is the one pasted in
// its dashboard, `Bearer <secret>`. A value pasted without "Bearer " passes too.
export const authorized = (secret: string, header: string | undefined) => {
  if (header === undefined) return false
  const given = header.trim().replace(/^Bearer\s+/i, "")
  const digest = (text: string) => createHash("sha256").update(text).digest()
  return timingSafeEqual(digest(given), digest(secret))
}

// What an event asks for. Amounts in USD cents.
export type Action =
  | {
    readonly _tag: "Record"
    readonly id: string
    readonly ts: number
    readonly amount: number
    readonly userId: string | null
    readonly email: string | null
    readonly product: string | null
    readonly app: string | null
    readonly siteHint: string | null
  }
  // a refund of the purchase with this transaction id; `amount` null for all of it
  | { readonly _tag: "Refund"; readonly id: string; readonly amount: number | null }
  | { readonly _tag: "Unrefund"; readonly id: string }
  | { readonly _tag: "Skip"; readonly reason: string }

const paid = new Set(["INITIAL_PURCHASE", "RENEWAL", "NON_RENEWING_PURCHASE"])
// Stores whose charges land in the developer's Stripe account.
const billedByStripe = new Set(["STRIPE", "RC_BILLING"])

// Users RevenueCat made up before the app logged anyone in.
const isAnonymous = (id: string) => id.startsWith("$RCAnonymousID:")

const attribute = (event: Event, name: string) => {
  const value = event.subscriber_attributes?.[name]?.value?.trim()
  return value === undefined || value === "" ? null : value
}

export const interpret = (event: Event, now: number, stripeConnected: boolean): Action => {
  if (event.type === "TEST") return { _tag: "Skip", reason: "Test event: the webhook works" }
  // Test Store purchases are sandbox data too, whatever the environment says.
  if (event.environment === "SANDBOX" || event.store === "TEST_STORE") return { _tag: "Skip", reason: "Skipped: sandbox" }
  if (stripeConnected && event.store !== null && event.store !== undefined && billedByStripe.has(event.store)) {
    return { _tag: "Skip", reason: "Skipped: billed through Stripe, which the Stripe connection counts" }
  }
  const id = event.transaction_id ?? null
  if (event.type === "CANCELLATION" && event.cancel_reason === "CUSTOMER_SUPPORT") {
    if (id === null) return { _tag: "Skip", reason: "Skipped: a refund without a transaction id" }
    const price = event.price ?? null
    return { _tag: "Refund", id, amount: price === null || price === 0 ? null : toMinor(Math.abs(price), currency) }
  }
  if (event.type === "REFUND_REVERSED") {
    return id === null ? { _tag: "Skip", reason: "Skipped: no transaction id" } : { _tag: "Unrefund", id }
  }
  if (!paid.has(event.type)) return { _tag: "Skip", reason: "Nothing to record" }
  const price = event.price ?? null
  if (price === null) return { _tag: "Skip", reason: "Skipped: no price" }
  if (price <= 0) return { _tag: "Skip", reason: "Skipped: free (a trial or an offer)" }
  const transaction = id ?? event.id ?? null
  if (transaction === null) return { _tag: "Skip", reason: "Skipped: no transaction id" }
  const userId = [event.app_user_id, event.original_app_user_id, ...(event.aliases ?? [])]
    .find((candidate) => candidate !== null && candidate !== undefined && candidate !== "" && !isAnonymous(candidate)) ?? null
  const email = attribute(event, "$email")
  return {
    _tag: "Record",
    id: transaction,
    ts: event.purchased_at_ms ?? event.event_timestamp_ms ?? now,
    amount: toMinor(price, currency),
    userId,
    email: email === null ? null : email.toLowerCase(),
    product: event.product_id ?? null,
    app: event.app_id ?? null,
    siteHint: attribute(event, "smolstat_site") ?? attribute(event, "site")
  }
}

const RoutingJson = Schema.fromJsonString(Schema.Struct({
  apps: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  fallback: Schema.NullOr(Schema.String)
}))
const decodeRouting = Schema.decodeUnknownOption(RoutingJson)
const encodeRouting = Schema.encodeSync(RoutingJson)
const AppsJson = Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, Schema.NullOr(Schema.String)])))
const decodeApps = Schema.decodeUnknownOption(AppsJson)
const encodeApps = Schema.encodeSync(AppsJson)
const LastEventJson = Schema.fromJsonString(RevenueCatEvent)
const decodeLastEvent = Schema.decodeUnknownOption(LastEventJson)

const StoredProject = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  key: Schema.String,
  // the site its purchases go to
  site: optional(Schema.String),
  // when its webhook URL last got an event
  seenAt: optional(Schema.Number)
})
type StoredProject = typeof StoredProject.Type
const ProjectsJson = Schema.fromJsonString(Schema.Array(StoredProject))
const decodeProjects = Schema.decodeUnknownOption(ProjectsJson)
const encodeProjects = Schema.encodeSync(ProjectsJson)
const AppProjectsJson = Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, Schema.String])))
const decodeAppProjects = Schema.decodeUnknownOption(AppProjectsJson)
const encodeAppProjects = Schema.encodeSync(AppProjectsJson)

interface Routing {
  // app id → site
  readonly products: ReadonlyMap<string, string>
  readonly fallback: string | null
}

// The routes an app gets from its project: an app routed by hand keeps its
// route, any other app of a project sent to a site goes there.
export const withProjects = (
  routing: Routing,
  appProjects: ReadonlyMap<string, string>,
  projects: ReadonlyArray<{ readonly id: string; readonly site?: string | null | undefined }>
): Routing => {
  const products = new Map(routing.products)
  for (const [app, project] of appProjects) {
    const site = projects.find((p) => p.id === project)?.site
    if (site != null && !products.has(app)) products.set(app, site)
  }
  return { products, fallback: routing.fallback }
}

// The last read of a project's overview.
interface Cached {
  readonly at: number
  readonly result: OverviewResult | null
  readonly error: string | null
}
const encodeLastEvent = Schema.encodeSync(LastEventJson)

export type RevenueCatRejection = "notConnected" | "unauthorized" | "badBody"

export class RevenueCat extends Context.Service<RevenueCat, {
  // `origin` is where the browser reached this server, for the webhook URL.
  readonly status: (origin: string) => Effect.Effect<RevenueCatStatus>
  readonly connect: (origin: string) => Effect.Effect<RevenueCatStatus>
  readonly disconnect: (origin: string) => Effect.Effect<RevenueCatStatus>
  readonly setRoutes: (
    routes: ReadonlyArray<{ readonly app: string; readonly site: string | null }>,
    fallback: string | null,
    origin: string
  ) => Effect.Effect<RevenueCatStatus>
  // Keeps a v2 secret key to show its project's current totals.
  readonly addKey: (key: string, origin: string) => Effect.Effect<RevenueCatStatus, RevenueCatKeyFailed>
  readonly removeProject: (project: string, origin: string) => Effect.Effect<RevenueCatStatus>
  readonly setProjectSite: (project: string, site: string | null, origin: string) => Effect.Effect<RevenueCatStatus>
  // Takes a webhook call: the raw body, its Authorization header, and the
  // project its URL names.
  readonly webhook: (body: string, authorization: string | undefined, project: string | undefined) => Effect.Effect<void, RevenueCatRejection>
}>()("smolstat/RevenueCat") {
  static readonly layer = Layer.effect(
    RevenueCat,
    Effect.gen(function* () {
      const db = yield* Db
      const sites = yield* Sites
      const payments_ = yield* Payments
      const publicUrl = yield* Config.option(Config.String("PUBLIC_URL"))
      const apiUrl = yield* Config.String("REVENUECAT_API_URL").pipe(Config.withDefault(revenueCatApiUrl))
      // One event at a time, so the apps list isn't written over by another.
      const lock = yield* Semaphore.make(1)
      const scope = yield* Effect.scope
      const overviews = yield* Ref.make<ReadonlyMap<string, Cached>>(new Map())
      const reading = new Set<string>()

      const read = Effect.fnUntraced(function* () {
        const rows = yield* db.select().from(settings).where(inArray(settings.key, Object.values(keys))).pipe(Effect.orDie)
        return new Map(rows.map((row) => [row.key, row.value]))
      })
      const write = (values: ReadonlyArray<readonly [string, string]>) =>
        db
          .insert(settings)
          .values(values.map(([key, value]) => ({ key, value })))
          .onConflictDoUpdate({ target: settings.key, set: { value: sql`excluded.value` } })
          .pipe(Effect.asVoid, Effect.orDie)
      const forget = (names: ReadonlyArray<string>) => db.delete(settings).where(inArray(settings.key, [...names])).pipe(Effect.asVoid, Effect.orDie)

      // The routes picked by hand, per app.
      const routingOf = (stored: ReadonlyMap<string, string>): Routing =>
        Option.match(decodeRouting(stored.get(keys.routes) ?? ""), {
          onNone: () => ({ products: new Map<string, string>(), fallback: null }),
          onSome: (parsed) => ({ products: new Map(parsed.apps), fallback: parsed.fallback })
        })
      const appProjectsOf = (stored: ReadonlyMap<string, string>) =>
        new Map(Option.getOrElse(decodeAppProjects(stored.get(keys.appProjects) ?? ""), (): ReadonlyArray<readonly [string, string]> => []))
      // The routes purchases follow: those picked by hand, then each project's.
      const effectiveRouting = (stored: ReadonlyMap<string, string>) =>
        withProjects(routingOf(stored), appProjectsOf(stored), projectsOf(stored))
      const appsOf = (stored: ReadonlyMap<string, string>) =>
        new Map(Option.getOrElse(decodeApps(stored.get(keys.apps) ?? ""), (): ReadonlyArray<readonly [string, string | null]> => []))

      const projectsOf = (stored: ReadonlyMap<string, string>) =>
        Option.getOrElse(decodeProjects(stored.get(keys.projects) ?? ""), (): ReadonlyArray<StoredProject> => [])

      const remember = (id: string, cached: Cached) => Ref.update(overviews, (all) => new Map(all).set(id, cached))

      // Reads a project's overview again, keeping the last good numbers on a failure.
      const refresh = (project: StoredProject) =>
        overview(apiUrl, project.key, project.id).pipe(
          Effect.matchEffect({
            onSuccess: (result) => remember(project.id, { at: Date.now(), result, error: null }),
            onFailure: (error) =>
              Ref.get(overviews).pipe(
                Effect.flatMap((all) => remember(project.id, { at: Date.now(), result: all.get(project.id)?.result ?? null, error: error.message }))
              )
          }),
          Effect.ensuring(Effect.sync(() => reading.delete(project.id)))
        )

      // The status is polled every few seconds. A project never read (after a
      // restart) is read now; a stale one in the background, for a later poll.
      const projectsStatus = Effect.fnUntraced(function* (projects: ReadonlyArray<StoredProject>, url: string) {
        const before = yield* Ref.get(overviews)
        const now = Date.now()
        const first: Array<StoredProject> = []
        for (const project of projects) {
          const last = before.get(project.id)
          const stale = last === undefined || now - last.at > (last.error === null ? overviewFresh : overviewRetry)
          if (!stale || reading.has(project.id)) continue
          reading.add(project.id)
          if (last === undefined) first.push(project)
          else yield* refresh(project).pipe(Effect.forkIn(scope))
        }
        yield* Effect.forEach(first, refresh, { concurrency: "unbounded", discard: true })
        const cached = yield* Ref.get(overviews)
        return projects.map((project): RevenueCatProject => {
          const last = cached.get(project.id)
          return {
            id: project.id,
            name: project.name,
            site: project.site ?? null,
            url: `${url}?project=${encodeURIComponent(project.id)}`,
            seenAt: project.seenAt ?? null,
            metrics: last?.result?.metrics ?? [],
            currency: last?.result?.currency ?? "USD",
            // RevenueCat may leave out when it computed them; then when smolstat read them
            updatedAt: last?.result == null ? null : last.result.updatedAt ?? last.at,
            error: last?.error ?? null
          }
        })
      })

      const status = Effect.fnUntraced(function* (origin: string) {
        const stored = yield* read()
        const secret = stored.get(keys.secret)
        const routing = routingOf(stored)
        const since = Date.now() - 30 * day
        const [perApp, unrouted] = yield* Effect.all([
          db.all<{ product: string | null; currency: string; n: number; minor: number }>(sql`
            select product, currency, count(*) as n, sum(amount - refunded) as minor from ${payments}
            where source = 'revenuecat' and ts >= ${since} group by product, currency`),
          db.all<{ currency: string; n: number; minor: number }>(sql`
            select currency, count(*) as n, sum(amount - refunded) as minor from ${payments}
            where source = 'revenuecat' and site_id = '' and ts >= ${since} group by currency`)
        ]).pipe(Effect.orDie)
        const apps = appsOf(stored)
        const appProjects = appProjectsOf(stored)
        const ids = new Set([...apps.keys(), ...routing.products.keys(), ...perApp.flatMap((row) => (row.product === null ? [] : [row.product]))])
        const routes: Array<RevenueCatRoute> = [...ids].map((app) => {
          const rows = perApp.filter((row) => row.product === app)
          return {
            app,
            store: apps.get(app) ?? null,
            site: routing.products.get(app) ?? null,
            project: appProjects.get(app) ?? null,
            payments: rows.reduce((n, row) => n + row.n, 0),
            revenue: toMoney(rows)
          }
        }).sort((a, b) => b.payments - a.payments || a.app.localeCompare(b.app))
        const base = Option.getOrElse(publicUrl, () => origin).replace(/\/$/, "")
        const url = `${base}${revenueCatWebhookPath}`
        return {
          connected: secret !== undefined,
          url,
          authorization: secret === undefined ? null : `Bearer ${secret}`,
          lastEvent: Option.getOrNull(decodeLastEvent(stored.get(keys.lastEvent) ?? "")),
          routes,
          fallback: routing.fallback,
          unrouted: { payments: unrouted.reduce((n, row) => n + row.n, 0), revenue: toMoney(unrouted) },
          projects: yield* projectsStatus(projectsOf(stored), url)
        } satisfies RevenueCatStatus
      })

      const connect = Effect.fn("RevenueCat.connect")(function* (origin: string) {
        yield* write([[keys.secret, `rc_${randomBytes(24).toString("hex")}`]])
        yield* forget([keys.lastEvent])
        return yield* status(origin)
      })

      const disconnect = Effect.fn("RevenueCat.disconnect")(function* (origin: string) {
        yield* forget([keys.secret, keys.lastEvent, keys.projects])
        yield* Ref.set(overviews, new Map())
        return yield* status(origin)
      })

      const addKey = Effect.fn("RevenueCat.addKey")(function* (key: string, origin: string) {
        const trimmed = key.trim()
        const fail = (message: string) => Effect.fail(new RevenueCatKeyFailed({ message }))
        if (/^(appl|goog|amzn|strp|rcb|test)_/.test(trimmed)) {
          return yield* fail("That's a public SDK key. Create a v2 secret key under Project settings → API keys.")
        }
        const found = yield* listProjects(apiUrl, trimmed).pipe(Effect.catch((error) => fail(error.message)))
        if (found.length === 0) return yield* fail("The key can't see any project")
        // A key belongs to one project; read it now so a missing permission shows here.
        const results = yield* Effect.forEach(found, (project) =>
          overview(apiUrl, trimmed, project.id).pipe(
            Effect.map((result) => ({ project, result })),
            Effect.catch((error) => fail(error.message))
          ))
        // The webhook writes the projects too, so under its lock.
        yield* lock.withPermits(1)(Effect.gen(function* () {
          const before = projectsOf(yield* read())
          const kept = before.filter((project) => !found.some((f) => f.id === project.id))
          // A new key for a project already here keeps its site and webhook.
          const added = found.map((project) => {
            const old = before.find((p) => p.id === project.id)
            return { id: project.id, name: project.name, key: trimmed, site: old?.site ?? null, seenAt: old?.seenAt ?? null }
          })
          yield* write([[keys.projects, encodeProjects([...kept, ...added])]])
        }))
        for (const { project, result } of results) yield* remember(project.id, { at: Date.now(), result, error: null })
        return yield* status(origin)
      })

      const removeProject = Effect.fn("RevenueCat.removeProject")(function* (project: string, origin: string) {
        yield* lock.withPermits(1)(Effect.gen(function* () {
          const kept = projectsOf(yield* read()).filter((p) => p.id !== project)
          yield* (kept.length === 0 ? forget([keys.projects]) : write([[keys.projects, encodeProjects(kept)]]))
        }))
        yield* Ref.update(overviews, (all) => {
          const next = new Map(all)
          next.delete(project)
          return next
        })
        // Its apps' purchases lose the project's site.
        yield* reroute()
        return yield* status(origin)
      })

      // Re-routes every stored RevenueCat purchase, after the routes change.
      const reroute = Effect.fnUntraced(function* () {
        const routing = effectiveRouting(yield* read())
        const siteList = yield* sites.list
        const rows = yield* db
          .select({ id: payments.id, siteId: payments.siteId, product: payments.product, siteHint: payments.siteHint })
          .from(payments)
          .where(eq(payments.source, "revenuecat"))
          .pipe(Effect.orDie)
        for (const row of rows) {
          const siteId = routeCharge({ ...row, domain: null }, routing, siteList)
          if (siteId === row.siteId) continue
          yield* db
            .update(payments)
            .set({ siteId })
            .where(and(eq(payments.source, "revenuecat"), eq(payments.id, row.id)))
            .pipe(Effect.orDie)
        }
        yield* payments_.linkEmails
      })

      const setRoutes = Effect.fn("RevenueCat.setRoutes")(function* (
        routes: ReadonlyArray<{ readonly app: string; readonly site: string | null }>,
        fallback: string | null,
        origin: string
      ) {
        yield* write([[keys.routes, encodeRouting({
          apps: routes.flatMap((route) => (route.site === null ? [] : [[route.app, route.site] as const])),
          fallback
        })]])
        yield* reroute()
        return yield* status(origin)
      })

      const setProjectSite = Effect.fn("RevenueCat.setProjectSite")(function* (project: string, site: string | null, origin: string) {
        yield* lock.withPermits(1)(Effect.gen(function* () {
          const projects = projectsOf(yield* read())
          if (!projects.some((p) => p.id === project)) return
          yield* write([[keys.projects, encodeProjects(projects.map((p) => (p.id === project ? { ...p, site } : p)))]])
        }))
        yield* reroute()
        return yield* status(origin)
      })

      // The stored copy of a purchase, wherever it was routed.
      const stored = (id: string) =>
        db
          .select({ amount: payments.amount, refunded: payments.refunded })
          .from(payments)
          .where(and(eq(payments.source, "revenuecat"), eq(payments.id, id)))
          .limit(1)
          .pipe(Effect.map((rows) => rows[0]), Effect.orDie)

      const setRefunded = (id: string, refunded: number) =>
        db
          .update(payments)
          .set({ refunded })
          .where(and(eq(payments.source, "revenuecat"), eq(payments.id, id)))
          .pipe(Effect.asVoid, Effect.orDie)

      const usd = (minor: number) => formatMoney(toMajor(minor, currency), currency)

      // Carries out what an event asks for, and says what it did.
      const apply = Effect.fnUntraced(function* (action: Action, routing: Routing) {
        switch (action._tag) {
          case "Skip":
            return action.reason
          case "Record": {
            const before = yield* stored(action.id)
            const payment: ImportedPayment = {
              siteId: routeCharge({ product: action.app, domain: null, siteHint: action.siteHint }, routing, yield* sites.list),
              id: action.id,
              ts: action.ts,
              amount: action.amount,
              // A purchase sent again keeps its refund.
              refunded: Math.min(action.amount, before?.refunded ?? 0),
              currency,
              userId: action.userId,
              email: action.email,
              description: action.product,
              product: action.app,
              domain: null,
              siteHint: action.siteHint
            }
            yield* payments_.saveImported("revenuecat", payment)
            return payment.siteId === "" ? `Recorded ${usd(action.amount)}, not on any site yet` : `Recorded ${usd(action.amount)}`
          }
          case "Refund": {
            const before = yield* stored(action.id)
            if (before === undefined) return "Skipped: a refund of a purchase smolstat didn't get"
            const refunded = Math.min(before.amount, action.amount ?? before.amount)
            yield* setRefunded(action.id, refunded)
            return `Refunded ${usd(refunded)}`
          }
          case "Unrefund": {
            const before = yield* stored(action.id)
            if (before === undefined) return "Skipped: a purchase smolstat didn't get"
            yield* setRefunded(action.id, 0)
            return `Refund reversed, ${usd(before.amount)} counts again`
          }
        }
      })

      const webhook = Effect.fn("RevenueCat.webhook")(function* (body: string, authorization: string | undefined, projectId: string | undefined) {
        const settingsNow = yield* read()
        const secret = settingsNow.get(keys.secret)
        if (secret === undefined) return yield* Effect.fail<RevenueCatRejection>("notConnected")
        if (!authorized(secret, authorization)) return yield* Effect.fail<RevenueCatRejection>("unauthorized")
        const event = Option.getOrUndefined(decodeBody(body))?.event
        if (event === undefined) return yield* Effect.fail<RevenueCatRejection>("badBody")
        yield* lock.withPermits(1)(Effect.gen(function* () {
          const latest = yield* read()
          const now = Date.now()
          // Any Stripe account connected: its own import counts Stripe-billed purchases.
          const stripeAccounts = yield* db
            .select({ key: settings.key })
            .from(settings)
            .where(like(settings.key, `${stripeAccountPrefix}%`))
            .limit(1)
            .pipe(Effect.orDie)
          const app = event.app_id ?? null
          // An event on a project's own URL: the project has its webhook, and the app belongs to it.
          const projects = projectsOf(latest)
          const project = projects.find((p) => p.id === projectId)
          const appProjects = appProjectsOf(latest)
          const linked = project !== undefined && app !== null && appProjects.get(app) !== project.id
          if (linked) appProjects.set(app, project.id)
          const routing = withProjects(routingOf(latest), appProjects, projects)
          const outcome = yield* apply(interpret(event, now, stripeAccounts.length > 0), routing)
          const apps = appsOf(latest)
          const changed = app !== null && event.type !== "TEST" && apps.get(app) !== (event.store ?? null)
          if (changed) apps.set(app, event.store ?? null)
          yield* write([
            [keys.lastEvent, encodeLastEvent({ type: event.type, at: now, app, environment: event.environment ?? null, outcome })],
            ...(changed ? [[keys.apps, encodeApps([...apps])] as const] : []),
            ...(linked ? [[keys.appProjects, encodeAppProjects([...appProjects])] as const] : []),
            ...(project === undefined
              ? []
              : [[keys.projects, encodeProjects(projects.map((p) => (p.id === project.id ? { ...p, seenAt: now } : p)))] as const])
          ])
          return linked
        })).pipe(
          // Purchases the app sent before, through the shared URL, follow its project too.
          Effect.flatMap((linked) => (linked ? reroute() : Effect.void))
        )
      })

      return RevenueCat.of({ status, connect, disconnect, setRoutes, addKey, removeProject, setProjectSite, webhook })
    })
  )
}
