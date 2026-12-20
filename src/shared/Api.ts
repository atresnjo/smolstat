import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { isCurrency } from "./money.ts"

import { Range } from "./range.ts"

export { Range }

export const SiteId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/)
)

export const Site = Schema.Struct({
  id: SiteId,
  domain: Schema.String
})
export interface Site extends Schema.Schema.Type<typeof Site> {}

export const PropValue = Schema.Union([Schema.String, Schema.Number, Schema.Boolean])
export const Props = Schema.Record(Schema.String, PropValue)
export type Props = typeof Props.Type

export const Totals = Schema.Struct({
  visitors: Schema.Number,
  pageviews: Schema.Number,
  visits: Schema.Number,
  bounceRate: Schema.Number,
  // average visit length in seconds
  duration: Schema.Number,
  // custom events, everything that isn't a pageview
  events: Schema.Number,
  // identified people seen in the period
  people: Schema.Number
})
export interface Totals extends Schema.Schema.Type<typeof Totals> {}

export const Point = Schema.Struct({
  bucket: Schema.String,
  visitors: Schema.Number,
  pageviews: Schema.Number
})
export interface Point extends Schema.Schema.Type<typeof Point> {}

export const Row = Schema.Struct({
  name: Schema.String,
  visitors: Schema.Number,
  count: Schema.Number
})
export interface Row extends Schema.Schema.Type<typeof Row> {}

export const Dimension = Schema.Literals([
  "pages",
  "entryPages",
  "exitPages",
  "referrers",
  "utmSources",
  "utmMediums",
  "utmCampaigns",
  "countries",
  "browsers",
  "os",
  "devices",
  "languages",
  "events"
])
export type Dimension = typeof Dimension.Type

export const Stats = Schema.Struct({
  totals: Totals,
  // the same span right before this one, for change captions
  previous: Totals,
  series: Schema.Array(Point),
  breakdowns: Schema.Record(Dimension, Schema.Array(Row))
})
export interface Stats extends Schema.Schema.Type<typeof Stats> {}

export const EventRow = Schema.Struct({
  id: Schema.Number,
  ts: Schema.Number,
  name: Schema.String,
  path: Schema.String,
  visitor: Schema.String,
  sessionId: Schema.String,
  userId: Schema.NullOr(Schema.String),
  // the person's `email` trait, when they have one
  email: Schema.NullOr(Schema.String),
  country: Schema.NullOr(Schema.String),
  browser: Schema.NullOr(Schema.String),
  os: Schema.NullOr(Schema.String),
  device: Schema.NullOr(Schema.String),
  props: Schema.NullOr(Props),
  // from the visit the event belongs to
  referrer: Schema.NullOr(Schema.String),
  utmSource: Schema.NullOr(Schema.String),
  utmMedium: Schema.NullOr(Schema.String),
  utmCampaign: Schema.NullOr(Schema.String),
  entryPath: Schema.NullOr(Schema.String)
})
export interface EventRow extends Schema.Schema.Type<typeof EventRow> {}

export const EventFilters = Schema.Struct({
  range: Range,
  name: Schema.optional(Schema.String),
  country: Schema.optional(Schema.String),
  browser: Schema.optional(Schema.String),
  os: Schema.optional(Schema.String),
  device: Schema.optional(Schema.String),
  // substring of the path
  path: Schema.optional(Schema.String),
  // a user id passed to identify() or track(..., { userId })
  person: Schema.optional(Schema.String),
  // "key=value" on the event's properties
  prop: Schema.optional(Schema.String),
  // substring of the visit's referrer or UTM source, such as reddit
  source: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Number)
})
export interface EventFilters extends Schema.Schema.Type<typeof EventFilters> {}

export const EventPage = Schema.Struct({
  rows: Schema.Array(EventRow),
  total: Schema.Number
})
export interface EventPage extends Schema.Schema.Type<typeof EventPage> {}

// One visit and what happened in it, for a person's journey.
export const JourneyVisit = Schema.Struct({
  sessionId: Schema.String,
  visitor: Schema.String,
  startTs: Schema.Number,
  endTs: Schema.Number,
  referrer: Schema.NullOr(Schema.String),
  utmSource: Schema.NullOr(Schema.String),
  utmMedium: Schema.NullOr(Schema.String),
  utmCampaign: Schema.NullOr(Schema.String),
  entryPath: Schema.NullOr(Schema.String),
  country: Schema.NullOr(Schema.String),
  device: Schema.NullOr(Schema.String),
  events: Schema.Array(Schema.Struct({
    ts: Schema.Number,
    name: Schema.String,
    path: Schema.String,
    userId: Schema.NullOr(Schema.String),
    props: Schema.NullOr(Props)
  }))
})
export interface JourneyVisit extends Schema.Schema.Type<typeof JourneyVisit> {}

export const Journey = Schema.Struct({
  // the identified user, when the start point has one
  userId: Schema.NullOr(Schema.String),
  // earliest first
  visits: Schema.Array(JourneyVisit),
  // all the visits found, when there were more than `visits` holds
  total: Schema.Number
})
export interface Journey extends Schema.Schema.Type<typeof Journey> {}

export const Facets = Schema.Struct({
  names: Schema.Array(Row),
  countries: Schema.Array(Schema.String),
  browsers: Schema.Array(Schema.String),
  os: Schema.Array(Schema.String),
  devices: Schema.Array(Schema.String)
})
export interface Facets extends Schema.Schema.Type<typeof Facets> {}

// An amount in a currency's major unit, such as 12.5 for $12.50.
export const Money = Schema.Struct({
  // ISO 4217, such as USD
  currency: Schema.String,
  amount: Schema.Number
})
export interface Money extends Schema.Schema.Type<typeof Money> {}

export const Person = Schema.Struct({
  userId: Schema.String,
  traits: Props,
  firstSeen: Schema.Number,
  lastSeen: Schema.Number,
  country: Schema.NullOr(Schema.String),
  browser: Schema.NullOr(Schema.String),
  os: Schema.NullOr(Schema.String),
  device: Schema.NullOr(Schema.String),
  events: Schema.Number,
  // What they paid in all time, net of refunds, per currency, biggest first.
  revenue: Schema.Array(Money)
})
export interface Person extends Schema.Schema.Type<typeof Person> {}

export const PeoplePage = Schema.Struct({
  rows: Schema.Array(Person),
  total: Schema.Number
})
export interface PeoplePage extends Schema.Schema.Type<typeof PeoplePage> {}

export const PaymentSource = Schema.Literals(["api", "stripe", "revenuecat"])
export type PaymentSource = typeof PaymentSource.Type

export const Payment = Schema.Struct({
  id: Schema.String,
  ts: Schema.Number,
  currency: Schema.String,
  // major units; `net` is what is left after refunds
  amount: Schema.Number,
  refunded: Schema.Number,
  net: Schema.Number,
  userId: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  source: PaymentSource
})
export interface Payment extends Schema.Schema.Type<typeof Payment> {}

export const PaymentPage = Schema.Struct({
  rows: Schema.Array(Payment),
  total: Schema.Number
})
export interface PaymentPage extends Schema.Schema.Type<typeof PaymentPage> {}

// What POST /api/payments/:site takes.
export const NewPayment = Schema.Struct({
  // Your id for the payment, such as an order or invoice id. Recording the
  // same id again replaces the payment, so retries and refunds are safe.
  // Left out, a random one is made.
  id: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
  // In the major unit: 49.99 for $49.99.
  amount: Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  currency: Schema.String.check(Schema.makeFilter((code: string) => isCurrency(code) || "Expected an ISO 4217 currency code, such as USD")),
  // How much of it was refunded, in the major unit.
  refunded: Schema.optional(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
  // Who paid: the id you pass to identify(), or their email when you don't
  // have it. An email links the payment to the person with that `email` trait.
  userId: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
  email: Schema.optional(Schema.String.check(Schema.isMaxLength(320))),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  // Unix milliseconds; now when left out.
  ts: Schema.optional(Schema.Number)
})
export interface NewPayment extends Schema.Schema.Type<typeof NewPayment> {}

export const Customer = Schema.Struct({
  // The user id, or the email for payments nobody identified yet.
  person: Schema.String,
  userId: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  currency: Schema.String,
  amount: Schema.Number,
  payments: Schema.Number
})
export interface Customer extends Schema.Schema.Type<typeof Customer> {}

export const RevenuePoint = Schema.Struct({ bucket: Schema.String, amount: Schema.Number })
export interface RevenuePoint extends Schema.Schema.Type<typeof RevenuePoint> {}

// Money a site took in a range, net of refunds.
export const Revenue = Schema.Struct({
  // per currency, biggest first
  totals: Schema.Array(Money),
  // the same span right before this one
  previous: Schema.Array(Money),
  refunded: Schema.Array(Money),
  payments: Schema.Number,
  // distinct people (or emails) who paid
  customers: Schema.Number,
  // The series is in the biggest currency; null when nothing was paid.
  currency: Schema.NullOr(Schema.String),
  series: Schema.Array(RevenuePoint),
  topCustomers: Schema.Array(Customer)
})
export interface Revenue extends Schema.Schema.Type<typeof Revenue> {}

// One site's numbers for the all-products view.
export const SiteSummary = Schema.Struct({
  id: Schema.String,
  domain: Schema.String,
  // visitors seen in the last 5 minutes
  live: Schema.Number,
  totals: Totals,
  previous: Totals,
  series: Schema.Array(Point),
  // the most-sent custom events, by visitors
  topEvents: Schema.Array(Row),
  revenue: Schema.Array(Money),
  previousRevenue: Schema.Array(Money)
})
export interface SiteSummary extends Schema.Schema.Type<typeof SiteSummary> {}

// A Stripe product and the site its charges go to.
export const StripeRoute = Schema.Struct({
  product: Schema.String,
  name: Schema.String,
  // the connected account that sells it, when its product list says so
  account: Schema.NullOr(Schema.String),
  // null: the checkout's domain or the charge's `site` metadata decides
  site: Schema.NullOr(Schema.String),
  // its charges in the last 30 days
  payments: Schema.Number,
  revenue: Schema.Array(Money)
})
export interface StripeRoute extends Schema.Schema.Type<typeof StripeRoute> {}

// One connected Stripe account and how its charges arrive.
export const StripeAccount = Schema.Struct({
  // Stripe's account id (acct_…), or key_… when the key can't read its account
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  livemode: Schema.Boolean,
  // Whether Stripe pushes new charges to /api/stripe/webhook. Without it a
  // sync every 15 minutes picks them up.
  webhook: Schema.Boolean,
  webhookError: Schema.NullOr(Schema.String),
  syncing: Schema.Boolean,
  // charges seen by the sync that runs or ran last
  synced: Schema.Number,
  lastSync: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String)
})
export interface StripeAccount extends Schema.Schema.Type<typeof StripeAccount> {}

// The server's Stripe connection: one restricted key per Stripe account (an
// organization's accounts each need their own), all feeding every site. Each
// charge goes to the site its `site` metadata names, else the site its
// product is routed to, else the site whose domain the checkout ran on, else
// the fallback site. With no fallback it waits, unrouted, for a route.
export const StripeStatus = Schema.Struct({
  connected: Schema.Boolean,
  accounts: Schema.Array(StripeAccount),
  routes: Schema.Array(StripeRoute),
  fallback: Schema.NullOr(Schema.String),
  // last 30 days of charges that no route sends anywhere
  unrouted: Schema.Struct({ payments: Schema.Number, revenue: Schema.Array(Money) })
})
export interface StripeStatus extends Schema.Schema.Type<typeof StripeStatus> {}

// A RevenueCat app (iOS, Android, web...) and the site its purchases go to.
export const RevenueCatRoute = Schema.Struct({
  // RevenueCat's app id, such as app1a2b3c4d
  app: Schema.String,
  // APP_STORE, PLAY_STORE, STRIPE...: the store of its latest event
  store: Schema.NullOr(Schema.String),
  // null: the purchase's `smolstat_site` attribute decides
  site: Schema.NullOr(Schema.String),
  // the project (with an API key) whose webhook it came through, if any
  project: Schema.NullOr(Schema.String),
  // its purchases in the last 30 days
  payments: Schema.Number,
  revenue: Schema.Array(Money)
})
export interface RevenueCatRoute extends Schema.Schema.Type<typeof RevenueCatRoute> {}

export const RevenueCatEvent = Schema.Struct({
  type: Schema.String,
  at: Schema.Number,
  app: Schema.NullOr(Schema.String),
  environment: Schema.NullOr(Schema.String),
  // what smolstat did with it, such as "Recorded $9.99" or "Skipped: sandbox"
  outcome: Schema.String
})
export interface RevenueCatEvent extends Schema.Schema.Type<typeof RevenueCatEvent> {}

// One of RevenueCat's overview numbers, such as MRR or active trials.
export const RevenueCatMetric = Schema.Struct({
  // RevenueCat's id, such as mrr, revenue, active_subscriptions, active_trials
  id: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  // ISO 8601: P0D for right now, P28D for the last 28 days
  period: Schema.NullOr(Schema.String),
  // an amount in the project's currency in major units when `money`, else a count
  value: Schema.Number,
  money: Schema.Boolean
})
export interface RevenueCatMetric extends Schema.Schema.Type<typeof RevenueCatMetric> {}

// A RevenueCat project read through its API key: its current totals across
// all its apps, whatever the webhook has seen, and the product its purchases go to.
export const RevenueCatProject = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  // the product its purchases go to; null leaves them to the per-app routes
  site: Schema.NullOr(Schema.String),
  // its own webhook URL, which tells smolstat the purchase came from this project
  url: Schema.String,
  // when its webhook last called; null until RevenueCat sends a first event
  seenAt: Schema.NullOr(Schema.Number),
  metrics: Schema.Array(RevenueCatMetric),
  currency: Schema.String,
  // when the metrics were computed
  updatedAt: Schema.NullOr(Schema.Number),
  // why the last read failed; the metrics are the last good ones
  error: Schema.NullOr(Schema.String)
})
export interface RevenueCatProject extends Schema.Schema.Type<typeof RevenueCatProject> {}

// The server's RevenueCat webhook. Every RevenueCat project posts with the same
// Authorization header; a project with an API key has its own URL. Each
// purchase goes to the site its `smolstat_site` subscriber attribute names,
// else the site its app is routed to, else its project's site, else the
// fallback site. With no fallback it waits, unrouted, for a route.
export const RevenueCatStatus = Schema.Struct({
  connected: Schema.Boolean,
  // where RevenueCat should post, and the Authorization header to send
  url: Schema.String,
  authorization: Schema.NullOr(Schema.String),
  lastEvent: Schema.NullOr(RevenueCatEvent),
  routes: Schema.Array(RevenueCatRoute),
  fallback: Schema.NullOr(Schema.String),
  // last 30 days of purchases that no route sends anywhere
  unrouted: Schema.Struct({ payments: Schema.Number, revenue: Schema.Array(Money) }),
  // projects with an API key, for their current totals
  projects: Schema.Array(RevenueCatProject)
})
export interface RevenueCatStatus extends Schema.Schema.Type<typeof RevenueCatStatus> {}

export class RevenueCatKeyFailed extends Schema.TaggedError<RevenueCatKeyFailed>()(
  "RevenueCatKeyFailed",
  { message: Schema.String },
  { httpApiStatus: 400 }
) {}

export class StripeConnectFailed extends Schema.TaggedError<StripeConnectFailed>()(
  "StripeConnectFailed",
  { message: Schema.String },
  { httpApiStatus: 400 }
) {}

// Who is on a site right now: visitors seen in the last few minutes, as the
// live view's stream sends them (see /api/live/:site).
export const LiveVisitor = Schema.Struct({
  // A short key for the visitor, stable while they stay
  id: Schema.String,
  country: Schema.NullOr(Schema.String),
  // the page of their latest event
  path: Schema.String,
  browser: Schema.NullOr(Schema.String),
  os: Schema.NullOr(Schema.String),
  device: Schema.NullOr(Schema.String),
  userId: Schema.NullOr(Schema.String),
  // their first and latest event in the window
  since: Schema.Number,
  seen: Schema.Number
})
export interface LiveVisitor extends Schema.Schema.Type<typeof LiveVisitor> {}

export const LiveSnapshot = Schema.Struct({
  // the server's clock, so "seen 20s ago" doesn't depend on the browser's
  now: Schema.Number,
  // how many visitors were active in the window
  visitors: Schema.Number,
  // visitors per country code, busiest first; "" is unknown
  countries: Schema.Array(Schema.Tuple([Schema.String, Schema.Number])),
  // the most recently active visitors
  people: Schema.Array(LiveVisitor),
  // events since the last snapshot, as [country, path], for the globe to flash
  pings: Schema.Array(Schema.Tuple([Schema.String, Schema.String]))
})
export interface LiveSnapshot extends Schema.Schema.Type<typeof LiveSnapshot> {}

export class SiteNotFound extends Schema.TaggedError<SiteNotFound>()(
  "SiteNotFound",
  { id: Schema.String },
  { httpApiStatus: 404 }
) {}

export class PersonNotFound extends Schema.TaggedError<PersonNotFound>()(
  "PersonNotFound",
  { userId: Schema.String },
  { httpApiStatus: 404 }
) {}

export class SiteExists extends Schema.TaggedError<SiteExists>()(
  "SiteExists",
  { id: Schema.String },
  { httpApiStatus: 409 }
) {}

export class SitesGroup extends HttpApiGroup.make("sites")
  .add(
    HttpApiEndpoint.get("list", "/sites", {
      success: Schema.Array(Site)
    }),
    HttpApiEndpoint.post("create", "/sites", {
      payload: Site,
      success: Site,
      error: SiteExists
    }),
    // The id stays: it is in every script tag and on every stored row.
    HttpApiEndpoint.patch("update", "/sites/:site", {
      params: { site: Schema.String },
      payload: Schema.Struct({ domain: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(253)) }),
      success: Site,
      error: SiteNotFound
    }),
    // Removes the site with all of its events, visits, people, payments and rollups.
    HttpApiEndpoint.delete("remove", "/sites/:site", {
      params: { site: Schema.String },
      error: SiteNotFound
    })
  )
  .prefix("/api")
{}

export class StatsGroup extends HttpApiGroup.make("stats")
  .add(
    HttpApiEndpoint.get("get", "/stats/:site", {
      params: { site: Schema.String },
      query: { range: Range },
      success: Stats,
      error: SiteNotFound
    }),
    // Every site's totals at once, for the all-sites view.
    HttpApiEndpoint.get("summary", "/summary", {
      query: { range: Range },
      success: Schema.Array(SiteSummary)
    })
  )
  .prefix("/api")
{}

export class RevenueGroup extends HttpApiGroup.make("revenue")
  .add(
    HttpApiEndpoint.get("get", "/revenue/:site", {
      params: { site: Schema.String },
      query: { range: Range },
      success: Revenue,
      error: SiteNotFound
    }),
    HttpApiEndpoint.get("payments", "/payments/:site", {
      params: { site: Schema.String },
      query: {
        range: Range,
        // a user id or an email
        person: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number)
      },
      success: PaymentPage,
      error: SiteNotFound
    }),
    // Records a payment. Takes the API token, so call it from your server.
    HttpApiEndpoint.post("record", "/payments/:site", {
      params: { site: Schema.String },
      payload: NewPayment,
      success: Payment,
      error: SiteNotFound
    })
  )
  .prefix("/api")
{}

export class ExploreGroup extends HttpApiGroup.make("explore")
  .add(
    HttpApiEndpoint.get("events", "/events/:site", {
      params: { site: Schema.String },
      query: EventFilters,
      success: EventPage,
      error: SiteNotFound
    }),
    HttpApiEndpoint.get("facets", "/events/:site/facets", {
      params: { site: Schema.String },
      query: { range: Range },
      success: Facets,
      error: SiteNotFound
    }),
    HttpApiEndpoint.get("people", "/people/:site", {
      params: { site: Schema.String },
      query: { q: Schema.optional(Schema.String), limit: Schema.optional(Schema.Number) },
      success: PeoplePage,
      error: SiteNotFound
    }),
    HttpApiEndpoint.get("person", "/people/:site/:user", {
      params: { site: Schema.String, user: Schema.String },
      success: Person,
      error: [SiteNotFound, PersonNotFound]
    })
  )
  .prefix("/api")
{}

// The dashboard has one account, the admin. "setup" means it doesn't exist yet.
export const AuthState = Schema.Literals(["setup", "signedOut", "signedIn"])
export type AuthState = typeof AuthState.Type

// The upper bound keeps hashing a guess cheap for the server.
export const Password = Schema.String.check(Schema.isMinLength(10), Schema.isMaxLength(200))

// A wrong password, or a wrong setup token.
export class InvalidCredentials extends Schema.TaggedError<InvalidCredentials>()(
  "InvalidCredentials",
  {},
  { httpApiStatus: 401 }
) {}

// The admin account exists already, so nobody can create it again.
export class SetupClosed extends Schema.TaggedError<SetupClosed>()(
  "SetupClosed",
  {},
  { httpApiStatus: 409 }
) {}

export class TooManyAttempts extends Schema.TaggedError<TooManyAttempts>()(
  "TooManyAttempts",
  { retryAfterSeconds: Schema.Number },
  { httpApiStatus: 429 }
) {}

export class AuthGroup extends HttpApiGroup.make("auth")
  .add(
    HttpApiEndpoint.get("state", "/auth", {
      success: Schema.Struct({ state: AuthState })
    }),
    // Creates the admin account. `token` is the setup token the server was
    // started with (SETUP_TOKEN) or printed to its log.
    HttpApiEndpoint.post("setup", "/auth/setup", {
      payload: Schema.Struct({ token: Schema.String.check(Schema.isMaxLength(200)), password: Password }),
      error: [InvalidCredentials, SetupClosed, TooManyAttempts]
    }),
    HttpApiEndpoint.post("login", "/auth/login", {
      payload: Schema.Struct({ password: Schema.String.check(Schema.isMaxLength(200)) }),
      error: [InvalidCredentials, TooManyAttempts]
    }),
    HttpApiEndpoint.post("logout", "/auth/logout", {}),
    // The bearer token for /mcp and scripts, for the signed-in admin to copy.
    HttpApiEndpoint.get("token", "/auth/token", {
      success: Schema.Struct({ token: Schema.String })
    })
  )
  .prefix("/api")
{}

export class StripeGroup extends HttpApiGroup.make("stripe")
  .add(
    HttpApiEndpoint.get("status", "/stripe", { success: StripeStatus }),
    // Checks a restricted key, adds the webhook when Stripe can reach this
    // server, and imports the last 90 days of charges in the background. A
    // key for an account already connected replaces that account's key.
    HttpApiEndpoint.post("connect", "/stripe/connect", {
      payload: Schema.Struct({ key: Schema.String.check(Schema.isMinLength(20), Schema.isMaxLength(300)) }),
      success: StripeStatus,
      error: StripeConnectFailed
    }),
    // Removes one account's webhook and forgets its key. Imported payments stay.
    HttpApiEndpoint.post("disconnect", "/stripe/disconnect", {
      payload: Schema.Struct({ account: Schema.String }),
      success: StripeStatus
    }),
    HttpApiEndpoint.put("routes", "/stripe/routes", {
      payload: Schema.Struct({
        routes: Schema.Array(Schema.Struct({ product: Schema.String, site: Schema.NullOr(Schema.String) })),
        fallback: Schema.NullOr(Schema.String)
      }),
      success: StripeStatus
    }),
    // Syncs every account.
    HttpApiEndpoint.post("sync", "/stripe/sync", { success: StripeStatus })
  )
  .prefix("/api")
{}

export class RevenueCatGroup extends HttpApiGroup.make("revenuecat")
  .add(
    HttpApiEndpoint.get("status", "/revenuecat", { success: RevenueCatStatus }),
    // Makes a new Authorization value, which replaces the old one.
    HttpApiEndpoint.post("connect", "/revenuecat/connect", { success: RevenueCatStatus }),
    // Forgets the Authorization value, so the webhook refuses calls. Recorded payments stay.
    HttpApiEndpoint.post("disconnect", "/revenuecat/disconnect", { success: RevenueCatStatus }),
    HttpApiEndpoint.put("routes", "/revenuecat/routes", {
      payload: Schema.Struct({
        routes: Schema.Array(Schema.Struct({ app: Schema.String, site: Schema.NullOr(Schema.String) })),
        fallback: Schema.NullOr(Schema.String)
      }),
      success: RevenueCatStatus
    }),
    // Reads a v2 secret key's project and its overview, then keeps the key to
    // show the project's current totals. A key for a project already added replaces it.
    HttpApiEndpoint.post("addKey", "/revenuecat/keys", {
      payload: Schema.Struct({ key: Schema.String.check(Schema.isMinLength(10), Schema.isMaxLength(300)) }),
      success: RevenueCatStatus,
      error: RevenueCatKeyFailed
    }),
    // Forgets a project's key.
    HttpApiEndpoint.post("removeProject", "/revenuecat/projects/remove", {
      payload: Schema.Struct({ project: Schema.String }),
      success: RevenueCatStatus
    }),
    // Sends a project's purchases to a product, or (null) leaves them to the per-app routes.
    HttpApiEndpoint.put("projectSite", "/revenuecat/projects/site", {
      payload: Schema.Struct({ project: Schema.String, site: Schema.NullOr(Schema.String) }),
      success: RevenueCatStatus
    })
  )
  .prefix("/api")
{}

export class Api extends HttpApi.make("smolstat").add(AuthGroup).add(SitesGroup).add(StatsGroup).add(ExploreGroup).add(RevenueGroup).add(StripeGroup).add(RevenueCatGroup) {}

// What the SDK posts to /api/event. Short keys keep the beacon small.
export const IncomingEvent = Schema.Struct({
  // site id
  s: SiteId,
  // event name: "pageview", "$identify", or your own
  n: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  // page URL, whose host must belong to the site's domain, or a path such as
  // "/settings" (an app's screen), read as a page on the site's domain
  u: Schema.String.check(Schema.isMaxLength(2048)),
  // referrer URL
  r: Schema.optional(Schema.String.check(Schema.isMaxLength(2048))),
  // custom properties, or traits for "$identify"
  p: Schema.optional(Props),
  // your own user id
  i: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
  // browser language, such as "en-US"
  l: Schema.optional(Schema.String.check(Schema.isMaxLength(35))),
  // Apps only. A random id the app keeps per install. It marks the event as
  // coming from an app: the visitor is a daily hash of it instead of IP and
  // user agent, which many phones share behind a carrier's NAT.
  v: Schema.optional(Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(64))),
  // Apps only: the OS, such as "iOS" or "Android", and the kind of device
  o: Schema.optional(Schema.String.check(Schema.isMaxLength(32))),
  d: Schema.optional(Schema.Literals(["Mobile", "Tablet", "Desktop"]))
})
export interface IncomingEvent extends Schema.Schema.Type<typeof IncomingEvent> {}
