// The server's Stripe connection: one restricted key, pasted in the
// dashboard, feeds every site's revenue.
//
// Charges come in two ways. A webhook, which smolstat adds to the Stripe
// account when Stripe can reach this server, pushes each one as it happens.
// A sync every 15 minutes (and a 90-day import on connect) lists them, so a
// server Stripe can't reach still gets them.
//
// Each charge is routed to a site, in this order: a `site` in its metadata
// (or its subscription's or checkout's), the site its product is routed to,
// the site whose domain the checkout returned to, the fallback site. A charge
// nothing routes is kept under no site until a route takes it.
import { createHmac, timingSafeEqual } from "node:crypto"
import { and, eq, inArray, sql } from "drizzle-orm"
import { Config, Context, Data, Effect, Layer, Option, Predicate, Ref, Schedule, Schema } from "effect"
import { type Site, StripeConnectFailed, type StripeRoute, type StripeStatus } from "../shared/Api.ts"
import { Db } from "./db/Db.ts"
import { payments, settings } from "./db/schema.ts"
import { Payments, type StripePayment, toMoney } from "./Payments.ts"
import { Sites } from "./Sites.ts"

// Requests and webhook payloads use this version, so the fields read below
// (charge.invoice, an invoice line's price) stay where they are.
const apiVersion = "2024-06-20"
const day = 86_400_000
const importDays = 90
const syncEvery = "15 minutes"

const keys = {
  key: "stripe_key",
  account: "stripe_account",
  webhookId: "stripe_webhook_id",
  webhookSecret: "stripe_webhook_secret",
  webhookError: "stripe_webhook_error",
  routes: "stripe_routes",
  products: "stripe_products",
  syncedUntil: "stripe_synced_until"
} as const

// Kept across key changes: where products go, and the product names.
const connectionKeys = [keys.key, keys.account, keys.webhookId, keys.webhookSecret, keys.webhookError, keys.syncedUntil]

// Stripe's API

class StripeApiError extends Data.TaggedError("StripeApiError")<{ readonly message: string }> {}

const StripeErrorBody = Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })
const decodeErrorBody = Schema.decodeUnknownOption(StripeErrorBody)

const Metadata = Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.String)))
const Line = Schema.Struct({
  price: Schema.optional(Schema.NullOr(Schema.Struct({ product: Schema.optional(Schema.NullOr(Schema.String)) })))
})
const Lines = Schema.optional(Schema.NullOr(Schema.Struct({ data: Schema.Array(Line) })))

const Invoice = Schema.Struct({
  id: Schema.String,
  customer_email: Schema.optional(Schema.NullOr(Schema.String)),
  subscription: Schema.optional(Schema.NullOr(Schema.String)),
  subscription_details: Schema.optional(Schema.NullOr(Schema.Struct({ metadata: Metadata }))),
  lines: Lines
})
type Invoice = typeof Invoice.Type

const Charge = Schema.Struct({
  id: Schema.String,
  amount: Schema.Number,
  amount_refunded: Schema.optional(Schema.Number),
  currency: Schema.String,
  status: Schema.String,
  created: Schema.Number,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  receipt_email: Schema.optional(Schema.NullOr(Schema.String)),
  billing_details: Schema.optional(Schema.NullOr(Schema.Struct({ email: Schema.optional(Schema.NullOr(Schema.String)) }))),
  metadata: Metadata,
  // an id, or the invoice when expanded
  invoice: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Invoice]))),
  payment_intent: Schema.optional(Schema.NullOr(Schema.String))
})
type Charge = typeof Charge.Type

const Session = Schema.Struct({
  id: Schema.String,
  payment_intent: Schema.optional(Schema.NullOr(Schema.String)),
  subscription: Schema.optional(Schema.NullOr(Schema.String)),
  client_reference_id: Schema.optional(Schema.NullOr(Schema.String)),
  success_url: Schema.optional(Schema.NullOr(Schema.String)),
  metadata: Metadata,
  customer_details: Schema.optional(Schema.NullOr(Schema.Struct({ email: Schema.optional(Schema.NullOr(Schema.String)) }))),
  line_items: Lines
})
type Session = typeof Session.Type

const list = <S extends Schema.Top>(item: S) => Schema.Struct({ data: Schema.Array(item), has_more: Schema.Boolean })

const Product = Schema.Struct({ id: Schema.String, name: Schema.String })
const Products = Schema.Array(Product)
type Product = typeof Product.Type

const Account = Schema.Struct({
  email: Schema.optional(Schema.NullOr(Schema.String)),
  settings: Schema.optional(Schema.NullOr(Schema.Struct({
    dashboard: Schema.optional(Schema.NullOr(Schema.Struct({ display_name: Schema.optional(Schema.NullOr(Schema.String)) })))
  }))),
  business_profile: Schema.optional(Schema.NullOr(Schema.Struct({ name: Schema.optional(Schema.NullOr(Schema.String)) })))
})

const WebhookEndpoint = Schema.Struct({ id: Schema.String, secret: Schema.optional(Schema.String) })

const Event = Schema.Struct({ type: Schema.String, data: Schema.Struct({ object: Schema.Unknown }) })
const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(Event))
const decodeCharge = Schema.decodeUnknownOption(Charge)

type Params = ReadonlyArray<readonly [string, string]>

const callStripe = <S extends Schema.Top>(
  key: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  params: Params,
  schema: S
): Effect.Effect<S["Type"], StripeApiError, S["DecodingServices"]> =>
  Effect.tryPromise({
    try: async (signal) => {
      const query = new URLSearchParams(params.map(([k, v]) => [k, v])).toString()
      const response = await fetch(`https://api.stripe.com${path}${method !== "POST" && query !== "" ? `?${query}` : ""}`, {
        method,
        signal,
        headers: {
          authorization: `Bearer ${key}`,
          "stripe-version": apiVersion,
          "content-type": "application/x-www-form-urlencoded"
        },
        ...(method === "POST" ? { body: query } : undefined)
      })
      return { ok: response.ok, status: response.status, body: await response.json() }
    },
    catch: () => new StripeApiError({ message: "Couldn't reach Stripe" })
  }).pipe(
    Effect.flatMap(({ ok, status, body }) =>
      ok
        ? Schema.decodeUnknownEffect(schema)(body).pipe(
          Effect.mapError(() => new StripeApiError({ message: "Stripe answered with something unexpected" }))
        )
        : Effect.fail(new StripeApiError({
          message: Option.match(decodeErrorBody(body), {
            onNone: () => `Stripe answered ${status}`,
            onSome: (parsed) => parsed.error.message
          })
        }))
    )
  )

// Stripe signs `${timestamp}.${body}` with HMAC-SHA256 and the endpoint's
// secret, and sends `t=<timestamp>,v1=<hex>` (several v1 while a secret rolls).
// Calls older than five minutes are refused, so a captured one can't be replayed.
export const verifyStripeSignature = (secret: string, body: string, header: string | undefined, now: number) => {
  if (header === undefined) return false
  let timestamp: number | undefined
  const signatures: Array<string> = []
  for (const part of header.split(",")) {
    const at = part.indexOf("=")
    const name = part.slice(0, at).trim()
    const value = part.slice(at + 1).trim()
    if (name === "t") timestamp = Number(value)
    else if (name === "v1") signatures.push(value)
  }
  if (timestamp === undefined || !Number.isFinite(timestamp) || Math.abs(now / 1000 - timestamp) > 300) return false
  const expected = Buffer.from(createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex"))
  return signatures.some((signature) => {
    const given = Buffer.from(signature)
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
}

// Routing

interface Routing {
  // product id → site id
  readonly products: ReadonlyMap<string, string>
  readonly fallback: string | null
}

const RoutingJson = Schema.fromJsonString(Schema.Struct({
  products: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  fallback: Schema.NullOr(Schema.String)
}))
const decodeRouting = Schema.decodeUnknownOption(RoutingJson)
const encodeRouting = Schema.encodeSync(RoutingJson)
const decodeProducts = Schema.decodeUnknownOption(Schema.fromJsonString(Products))
const encodeProducts = Schema.encodeSync(Schema.fromJsonString(Products))

interface Facts {
  readonly product: string | null
  readonly domain: string | null
  readonly siteHint: string | null
}

export const routeCharge = (facts: Facts, routing: Routing, sites: ReadonlyArray<Site>): string => {
  const known = (id: string | null | undefined) => (id !== null && id !== undefined && sites.some((site) => site.id === id) ? id : undefined)
  const byDomain = facts.domain === null
    ? undefined
    : sites.find((site) => facts.domain === site.domain || facts.domain!.endsWith(`.${site.domain}`))?.id
  return known(facts.siteHint) ??
    known(facts.product === null ? undefined : routing.products.get(facts.product)) ??
    byDomain ??
    known(routing.fallback) ??
    ""
}

const hostOf = (url: string | null | undefined) => {
  if (url === null || url === undefined) return null
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "")
  } catch {
    return null
  }
}

const firstProduct = (lines: typeof Lines.Type) => lines?.data.find((line) => line.price?.product)?.price?.product ?? null

const fromMetadata = (metadata: typeof Metadata.Type) => ({
  userId: metadata?.["userId"] ?? metadata?.["user_id"] ?? metadata?.["smolstat_user"],
  site: metadata?.["site"] ?? metadata?.["smolstat_site"]
})

// Looks up what a charge alone doesn't say. Results are cached for one sync.
interface Lookups {
  readonly invoice: (id: string) => Effect.Effect<Invoice | undefined>
  readonly sessionByPaymentIntent: (id: string) => Effect.Effect<Session | undefined>
  readonly sessionBySubscription: (id: string) => Effect.Effect<Session | undefined>
}

const makeLookups = (key: string, known: { readonly byPaymentIntent: Map<string, Session>; readonly bySubscription: Map<string, Session> }): Lookups => {
  const invoices = new Map<string, Invoice | undefined>()
  const cached = <A>(cache: Map<string, A | undefined>, id: string, load: Effect.Effect<A | undefined>) =>
    cache.has(id) ? Effect.succeed(cache.get(id)) : load.pipe(Effect.tap((value) => Effect.sync(() => cache.set(id, value))))
  const sessionWhere = (cache: Map<string, Session>, filter: string, id: string) =>
    cached(
      cache,
      id,
      callStripe(key, "GET", "/v1/checkout/sessions", [[filter, id], ["limit", "1"], ["expand[]", "data.line_items"]], list(Session)).pipe(
        Effect.map((page) => page.data[0]),
        Effect.orElseSucceed(() => undefined)
      )
    )
  return {
    invoice: (id) => cached(invoices, id, callStripe(key, "GET", `/v1/invoices/${encodeURIComponent(id)}`, [], Invoice).pipe(Effect.orElseSucceed(() => undefined))),
    sessionByPaymentIntent: (id) => sessionWhere(known.byPaymentIntent, "payment_intent", id),
    sessionBySubscription: (id) => sessionWhere(known.bySubscription, "subscription", id)
  }
}

const describe = Effect.fnUntraced(function* (charge: Charge, lookups: Lookups) {
  const invoice = charge.invoice === null || charge.invoice === undefined
    ? undefined
    : Predicate.isString(charge.invoice)
    ? yield* lookups.invoice(charge.invoice)
    : charge.invoice
  const session = invoice?.subscription
    ? yield* lookups.sessionBySubscription(invoice.subscription)
    : charge.payment_intent
    ? yield* lookups.sessionByPaymentIntent(charge.payment_intent)
    : undefined
  const own = fromMetadata(charge.metadata)
  const subscription = fromMetadata(invoice?.subscription_details?.metadata)
  const checkout = fromMetadata(session?.metadata)
  const email = charge.billing_details?.email ?? charge.receipt_email ?? invoice?.customer_email ?? session?.customer_details?.email
  return {
    userId: own.userId ?? subscription.userId ?? checkout.userId ?? session?.client_reference_id ?? null,
    email: email ? email.trim().toLowerCase() : null,
    product: firstProduct(invoice?.lines) ?? firstProduct(session?.line_items),
    domain: hostOf(session?.success_url),
    siteHint: own.site ?? subscription.site ?? checkout.site ?? null
  }
})

// The service

export type WebhookRejection = "notConnected" | "badSignature"

interface SyncState {
  readonly syncing: boolean
  readonly synced: number
  readonly error: string | null
}

export class Stripe extends Context.Service<Stripe, {
  readonly status: Effect.Effect<StripeStatus>
  // `origin` is where Stripe can reach this server, for the webhook.
  readonly connect: (key: string, origin: string) => Effect.Effect<StripeStatus, StripeConnectFailed>
  readonly disconnect: Effect.Effect<StripeStatus>
  readonly setRoutes: (
    routes: ReadonlyArray<{ readonly product: string; readonly site: string | null }>,
    fallback: string | null
  ) => Effect.Effect<StripeStatus>
  // Starts a sync of the charges since the last one, unless one runs.
  readonly sync: Effect.Effect<StripeStatus>
  // Takes a webhook call: the raw body and its Stripe-Signature header.
  readonly webhook: (body: string, signature: string | undefined) => Effect.Effect<void, WebhookRejection>
}>()("smolstat/Stripe") {
  static readonly layer = Layer.effect(
    Stripe,
    Effect.gen(function* () {
      const db = yield* Db
      const sites = yield* Sites
      const payments_ = yield* Payments
      const scope = yield* Effect.scope
      const publicUrl = yield* Config.option(Config.String("PUBLIC_URL"))

      const read = Effect.fnUntraced(function* () {
        const rows = yield* db.select().from(settings).where(inArray(settings.key, Object.values(keys))).pipe(Effect.orDie)
        return new Map(rows.map((row) => [row.key, row.value]))
      })
      const write = (values: ReadonlyArray<readonly [string, string]>) =>
        values.length === 0
          ? Effect.void
          : db
            .insert(settings)
            .values(values.map(([key, value]) => ({ key, value })))
            .onConflictDoUpdate({ target: settings.key, set: { value: sql`excluded.value` } })
            .pipe(Effect.asVoid, Effect.orDie)
      const forget = (names: ReadonlyArray<string>) => db.delete(settings).where(inArray(settings.key, [...names])).pipe(Effect.asVoid, Effect.orDie)

      const routingOf = (stored: ReadonlyMap<string, string>): Routing =>
        Option.match(decodeRouting(stored.get(keys.routes) ?? ""), {
          onNone: () => ({ products: new Map(), fallback: null }),
          onSome: (parsed) => ({ products: new Map(parsed.products), fallback: parsed.fallback })
        })

      const state = yield* Ref.make<SyncState>({ syncing: false, synced: 0, error: null })

      const status = Effect.gen(function* () {
        const stored = yield* read()
        const key = stored.get(keys.key)
        const routing = routingOf(stored)
        const products = Option.getOrElse(decodeProducts(stored.get(keys.products) ?? ""), (): ReadonlyArray<Product> => [])
        const since = Date.now() - 30 * day
        const [perProduct, unrouted] = yield* Effect.all([
          db.all<{ product: string | null; currency: string; n: number; minor: number }>(sql`
            select product, currency, count(*) as n, sum(amount - refunded) as minor from ${payments}
            where source = 'stripe' and ts >= ${since} group by product, currency`),
          db.all<{ currency: string; n: number; minor: number }>(sql`
            select currency, count(*) as n, sum(amount - refunded) as minor from ${payments}
            where source = 'stripe' and site_id = '' and ts >= ${since} group by currency`)
        ]).pipe(Effect.orDie)
        const names = new Map(products.map((product) => [product.id, product.name]))
        const ids = new Set([...products.map((product) => product.id), ...perProduct.flatMap((row) => (row.product === null ? [] : [row.product]))])
        const routes: Array<StripeRoute> = [...ids].map((id) => {
          const rows = perProduct.filter((row) => row.product === id)
          return {
            product: id,
            name: names.get(id) ?? id,
            site: routing.products.get(id) ?? null,
            payments: rows.reduce((n, row) => n + row.n, 0),
            revenue: toMoney(rows)
          }
        }).sort((a, b) => b.payments - a.payments || a.name.localeCompare(b.name))
        const current = yield* Ref.get(state)
        const syncedUntil = Number(stored.get(keys.syncedUntil))
        return {
          connected: key !== undefined,
          account: stored.get(keys.account) ?? null,
          livemode: key?.includes("_live_") ?? false,
          webhook: stored.get(keys.webhookSecret) !== undefined,
          webhookError: stored.get(keys.webhookError) ?? null,
          syncing: current.syncing,
          synced: current.synced,
          lastSync: Number.isFinite(syncedUntil) && syncedUntil > 0 ? syncedUntil : null,
          error: current.error,
          routes,
          fallback: routing.fallback,
          unrouted: { payments: unrouted.reduce((n, row) => n + row.n, 0), revenue: toMoney(unrouted) }
        } satisfies StripeStatus
      })

      const save = Effect.fnUntraced(function* (charge: Charge, lookups: Lookups, routing: Routing, siteList: ReadonlyArray<Site>) {
        if (charge.status !== "succeeded") return false
        const facts = yield* describe(charge, lookups)
        const payment: StripePayment = {
          siteId: routeCharge(facts, routing, siteList),
          id: charge.id,
          ts: charge.created * 1000,
          amount: charge.amount,
          refunded: Math.min(charge.amount, charge.amount_refunded ?? 0),
          currency: charge.currency.toUpperCase(),
          userId: facts.userId,
          email: facts.email,
          description: charge.description ?? null,
          product: facts.product,
          domain: facts.domain,
          siteHint: facts.siteHint
        }
        yield* payments_.saveStripe(payment)
        return true
      })

      // Pages through a Stripe list, handing each page to `onPage`.
      const eachPage = <A extends { readonly id: string }, I>(
        key: string,
        path: string,
        params: Params,
        item: Schema.Codec<A, I>,
        onPage: (items: ReadonlyArray<A>) => Effect.Effect<void>
      ) =>
        Effect.gen(function* () {
          let after: string | undefined
          while (true) {
            const paging: Params = after === undefined ? [["limit", "100"]] : [["limit", "100"], ["starting_after", after]]
            const page = yield* callStripe(key, "GET", path, [...params, ...paging], list(item))
            yield* onPage(page.data)
            const last = page.data.at(-1)
            if (!page.has_more || last === undefined) return
            after = last.id
          }
        })

      // Re-routes every stored Stripe charge, after the routes or sites change.
      const reroute = Effect.fnUntraced(function* () {
        const stored = yield* read()
        const routing = routingOf(stored)
        const siteList = yield* sites.list
        const rows = yield* db
          .select({ id: payments.id, siteId: payments.siteId, product: payments.product, domain: payments.domain, siteHint: payments.siteHint })
          .from(payments)
          .where(eq(payments.source, "stripe"))
          .pipe(Effect.orDie)
        for (const row of rows) {
          const siteId = routeCharge(row, routing, siteList)
          if (siteId === row.siteId) continue
          yield* db
            .update(payments)
            .set({ siteId })
            .where(and(eq(payments.source, "stripe"), eq(payments.id, row.id)))
            .pipe(Effect.orDie)
        }
        yield* payments_.linkEmails
      })

      const runSync = Effect.fnUntraced(function* (key: string, since: number) {
        const started = Date.now()
        yield* Ref.set(state, { syncing: true, synced: 0, error: null })
        const stored = yield* read()
        const routing = routingOf(stored)
        const siteList = yield* sites.list
        const created = String(Math.floor(since / 1000))

        // Product names, for the routes table.
        const products: Array<Product> = []
        yield* eachPage(key, "/v1/products", [], Product, (items) => Effect.sync(() => products.push(...items))).pipe(
          Effect.catch(() => Effect.void)
        )
        if (products.length > 0) yield* write([[keys.products, encodeProducts(products)]])

        // Checkout sessions in the window, so most charges need no lookup.
        const byPaymentIntent = new Map<string, Session>()
        const bySubscription = new Map<string, Session>()
        const note = (items: ReadonlyArray<Session>) =>
          Effect.sync(() => {
            for (const session of items) {
              if (session.payment_intent) byPaymentIntent.set(session.payment_intent, session)
              if (session.subscription) bySubscription.set(session.subscription, session)
            }
          })
        yield* eachPage(key, "/v1/checkout/sessions", [["created[gte]", created], ["expand[]", "data.line_items"]], Session, note).pipe(
          Effect.catch(() => eachPage(key, "/v1/checkout/sessions", [["created[gte]", created]], Session, note)),
          Effect.catch(() => Effect.void)
        )
        const lookups = makeLookups(key, { byPaymentIntent, bySubscription })

        yield* eachPage(key, "/v1/charges", [["created[gte]", created], ["expand[]", "data.invoice"]], Charge, (items) =>
          Effect.forEach(items, (charge) =>
            save(charge, lookups, routing, siteList).pipe(
              Effect.flatMap((saved) => (saved ? Ref.update(state, (s) => ({ ...s, synced: s.synced + 1 })) : Effect.void))
            ), { discard: true }))
        yield* payments_.linkEmails
        yield* write([[keys.syncedUntil, String(started)]])
      }, (effect) =>
        effect.pipe(
          Effect.tap(() => Ref.update(state, (s) => ({ ...s, syncing: false }))),
          Effect.catch((error: StripeApiError) => Ref.update(state, (s) => ({ ...s, syncing: false, error: error.message }))),
          Effect.onInterrupt(() => Ref.update(state, (s) => ({ ...s, syncing: false })))
        ))

      // Starts a sync in the background, unless one runs or Stripe isn't connected.
      const startSync = (since: Option.Option<number>) =>
        Effect.gen(function* () {
          if ((yield* Ref.get(state)).syncing) return
          const stored = yield* read()
          const key = stored.get(keys.key)
          if (key === undefined) return
          const last = Number(stored.get(keys.syncedUntil))
          // A day of overlap catches charges created just before the last sync finished.
          const from = Option.getOrElse(since, () => (Number.isFinite(last) && last > 0 ? last - day : Date.now() - importDays * day))
          yield* Ref.update(state, (s) => ({ ...s, syncing: true }))
          yield* runSync(key, from).pipe(Effect.forkIn(scope))
        })

      yield* startSync(Option.none()).pipe(
        Effect.catchCause((cause) => Effect.logError("Stripe sync failed", cause)),
        Effect.repeat(Schedule.spaced(syncEvery)),
        Effect.forkScoped
      )

      const deleteWebhook = (key: string, id: string | undefined) =>
        id === undefined
          ? Effect.void
          : callStripe(key, "DELETE", `/v1/webhook_endpoints/${encodeURIComponent(id)}`, [], Schema.Struct({ id: Schema.String })).pipe(Effect.ignore)

      const connect = Effect.fn("Stripe.connect")(function* (input: string, origin: string) {
        const key = input.trim()
        if (!/^(rk|sk)_(live|test)_[A-Za-z0-9]+$/.test(key)) {
          return yield* new StripeConnectFailed({ message: "That isn't a Stripe key. A restricted key starts with rk_live_ or rk_test_." })
        }
        // The one permission everything needs.
        yield* callStripe(key, "GET", "/v1/charges", [["limit", "1"]], list(Schema.Struct({ id: Schema.String }))).pipe(
          Effect.mapError((error) => new StripeConnectFailed({ message: `Stripe refused the key: ${error.message}` }))
        )
        const account = yield* callStripe(key, "GET", "/v1/account", [], Account).pipe(
          Effect.map((found) => found.settings?.dashboard?.display_name ?? found.business_profile?.name ?? found.email ?? null),
          Effect.orElseSucceed(() => null)
        )

        const before = yield* read()
        const oldKey = before.get(keys.key)
        if (oldKey !== undefined) yield* deleteWebhook(oldKey, before.get(keys.webhookId))

        const base = Option.getOrElse(publicUrl, () => origin).replace(/\/$/, "")
        const reachable = base.startsWith("https://") && !/^https:\/\/(localhost|127\.|\[::1\])/.test(base)
        const webhook = reachable
          ? yield* callStripe(
            key,
            "POST",
            "/v1/webhook_endpoints",
            [
              ["url", `${base}/api/stripe/webhook`],
              ["enabled_events[]", "charge.succeeded"],
              ["enabled_events[]", "charge.refunded"],
              ["api_version", apiVersion],
              ["description", "smolstat: revenue per site"]
            ],
            WebhookEndpoint
          ).pipe(Effect.result)
          : undefined

        yield* forget(connectionKeys)
        yield* write([
          [keys.key, key],
          ...(account === null ? [] : [[keys.account, account] as const]),
          ...(webhook === undefined
            ? [[keys.webhookError, "Stripe can only call a public https address, so new charges arrive with the sync every 15 minutes."] as const]
            : webhook._tag === "Success" && webhook.success.secret !== undefined
            ? [[keys.webhookId, webhook.success.id] as const, [keys.webhookSecret, webhook.success.secret] as const]
            : [[keys.webhookError, webhook._tag === "Failure"
              ? `Couldn't add the webhook (${webhook.failure.message}), so new charges arrive with the sync every 15 minutes.`
              : "Couldn't add the webhook, so new charges arrive with the sync every 15 minutes."] as const])
        ])
        yield* Ref.set(state, { syncing: false, synced: 0, error: null })
        yield* startSync(Option.some(Date.now() - importDays * day))
        return yield* status
      })

      const disconnect = Effect.gen(function* () {
        const stored = yield* read()
        const key = stored.get(keys.key)
        if (key !== undefined) yield* deleteWebhook(key, stored.get(keys.webhookId))
        yield* forget(connectionKeys)
        yield* Ref.set(state, { syncing: false, synced: 0, error: null })
        return yield* status
      })

      const setRoutes = Effect.fn("Stripe.setRoutes")(function* (
        routes: ReadonlyArray<{ readonly product: string; readonly site: string | null }>,
        fallback: string | null
      ) {
        yield* write([[keys.routes, encodeRouting({
          products: routes.flatMap((route) => (route.site === null ? [] : [[route.product, route.site] as const])),
          fallback
        })]])
        yield* reroute()
        return yield* status
      })

      const sync = startSync(Option.none()).pipe(Effect.andThen(status))

      const webhook = Effect.fn("Stripe.webhook")(function* (body: string, signature: string | undefined) {
        const stored = yield* read()
        const key = stored.get(keys.key)
        const secret = stored.get(keys.webhookSecret)
        if (key === undefined || secret === undefined) return yield* Effect.fail<WebhookRejection>("notConnected")
        if (!verifyStripeSignature(secret, body, signature, Date.now())) return yield* Effect.fail<WebhookRejection>("badSignature")
        // Anything else is answered 200 and ignored, so Stripe doesn't retry it.
        const event = Option.getOrUndefined(decodeEvent(body))
        if (event === undefined || !event.type.startsWith("charge.")) return
        const charge = Option.getOrUndefined(decodeCharge(event.data.object))
        if (charge === undefined) return
        const lookups = makeLookups(key, { byPaymentIntent: new Map(), bySubscription: new Map() })
        yield* save(charge, lookups, routingOf(stored), yield* sites.list)
      })

      return Stripe.of({ status, connect, disconnect, setRoutes, sync, webhook })
    })
  )
}
