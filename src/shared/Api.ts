import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"

export const Range = Schema.Literals(["24h", "7d", "30d", "90d"])
export type Range = typeof Range.Type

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
  country: Schema.NullOr(Schema.String),
  browser: Schema.NullOr(Schema.String),
  os: Schema.NullOr(Schema.String),
  device: Schema.NullOr(Schema.String),
  props: Schema.NullOr(Props)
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
  limit: Schema.optional(Schema.Number)
})
export interface EventFilters extends Schema.Schema.Type<typeof EventFilters> {}

export const EventPage = Schema.Struct({
  rows: Schema.Array(EventRow),
  total: Schema.Number
})
export interface EventPage extends Schema.Schema.Type<typeof EventPage> {}

export const Facets = Schema.Struct({
  names: Schema.Array(Row),
  countries: Schema.Array(Schema.String),
  browsers: Schema.Array(Schema.String),
  os: Schema.Array(Schema.String),
  devices: Schema.Array(Schema.String)
})
export interface Facets extends Schema.Schema.Type<typeof Facets> {}

export const Person = Schema.Struct({
  userId: Schema.String,
  traits: Props,
  firstSeen: Schema.Number,
  lastSeen: Schema.Number,
  country: Schema.NullOr(Schema.String),
  browser: Schema.NullOr(Schema.String),
  os: Schema.NullOr(Schema.String),
  device: Schema.NullOr(Schema.String),
  events: Schema.Number
})
export interface Person extends Schema.Schema.Type<typeof Person> {}

export const PeoplePage = Schema.Struct({
  rows: Schema.Array(Person),
  total: Schema.Number
})
export interface PeoplePage extends Schema.Schema.Type<typeof PeoplePage> {}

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
    // Removes the site with all of its events, visits, people and rollups.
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

export class Api extends HttpApi.make("smolstat").add(AuthGroup).add(SitesGroup).add(StatsGroup).add(ExploreGroup) {}

// What the SDK posts to /api/event. Short keys keep the beacon small.
export const IncomingEvent = Schema.Struct({
  // site id
  s: SiteId,
  // event name: "pageview", "$identify", or your own
  n: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  // page URL; its host must belong to the site's domain
  u: Schema.String.check(Schema.isMaxLength(2048)),
  // referrer URL
  r: Schema.optional(Schema.String.check(Schema.isMaxLength(2048))),
  // custom properties, or traits for "$identify"
  p: Schema.optional(Props),
  // your own user id
  i: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
  // browser language, such as "en-US"
  l: Schema.optional(Schema.String.check(Schema.isMaxLength(35)))
})
export interface IncomingEvent extends Schema.Schema.Type<typeof IncomingEvent> {}
