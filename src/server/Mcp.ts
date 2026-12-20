import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import {
  Dimension,
  EventPage,
  Facets,
  Journey,
  PaymentPage,
  PeoplePage,
  Person,
  PersonNotFound,
  Range,
  Revenue,
  Row,
  Site,
  SiteNotFound,
  SiteSummary,
  Stats,
  StripeStatus
} from "../shared/Api.ts"
import { Analytics } from "./Analytics.ts"
import { Live } from "./Live.ts"
import { Payments } from "./Payments.ts"
import { Sites } from "./Sites.ts"
import { Stripe } from "./Stripe.ts"
import { siteSummaries } from "./Summary.ts"

const site = Schema.String.annotate({ description: "Site id, from list_sites" })
// Range carries its own description of the format.
const range = Range
const failure = Schema.Union([SiteNotFound, PersonNotFound])

const ListSites = Tool.make("list_sites", {
  description: "List the sites smolstat tracks. Use a site's id in every other tool.",
  success: Schema.Array(Site)
}).annotate(Tool.Readonly, true)

const GetSitesSummary = Tool.make("get_sites_summary", {
  description:
    "Every site at once: visitors, pageviews, visits, bounce rate, visit length, events and people for the range and the range before it, a visitor series, net revenue per currency for both ranges, and visitors live right now. Use it to compare sites or to see how much each one makes.",
  parameters: Schema.Struct({ range }),
  success: Schema.Array(SiteSummary)
}).annotate(Tool.Readonly, true)

const GetRevenue = Tool.make("get_revenue", {
  description:
    "Money a site took in the range, net of refunds: totals per currency, the range before it, refunds, payment and customer counts, a series in the main currency, and the top 10 paying people. Amounts are in major units (12.5 is $12.50).",
  parameters: Schema.Struct({ site, range }),
  success: Revenue,
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const ListPayments = Tool.make("list_payments", {
  description: "Payments, newest first, with amount, refund, currency, who paid (user id and email), description and source (stripe, revenuecat or api).",
  parameters: Schema.Struct({
    site,
    range,
    person: Schema.optional(Schema.String.annotate({ description: "A user id or an email" })),
    limit: Schema.optional(Schema.Number.annotate({ description: "1 to 500, default 50" }))
  }),
  success: PaymentPage,
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const GetStripeStatus = Tool.make("get_stripe_status", {
  description:
    "The connected Stripe accounts (each with whether its webhook works and its last sync), and how charges are routed to sites: each product's site and last-30-day revenue, the fallback site, and what nothing routes yet.",
  success: StripeStatus
}).annotate(Tool.Readonly, true)

const GetOverview = Tool.make("get_overview", {
  description:
    "Visitors, pageviews, visits, bounce rate, average visit length, custom events and identified people for a range, the same totals for the range before it, a time series, and the top 10 of every breakdown.",
  parameters: Schema.Struct({ site, range }),
  success: Stats,
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const GetBreakdown = Tool.make("get_breakdown", {
  description:
    "Top values of one dimension with visitors and counts: pages, entryPages, exitPages, referrers, utmSources, utmMediums, utmCampaigns, countries (ISO codes), browsers, os, devices, languages, or events (custom event names). With event, only the visits where that event happened, so dimension referrers with event signup gives where sign-ups came from.",
  parameters: Schema.Struct({
    site,
    range,
    dimension: Dimension,
    event: Schema.optional(Schema.String.annotate({ description: "Only visits where this event happened, such as signup" })),
    country: Schema.optional(Schema.String.annotate({ description: "Only this country, an ISO 3166-1 alpha-2 code such as DE" })),
    limit: Schema.optional(Schema.Number.annotate({ description: "1 to 100, default 20" }))
  }),
  success: Schema.Array(Row),
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const QueryEvents = Tool.make("query_events", {
  description:
    "Raw events, newest first, with path, person, country, device and properties, and the referrer, UTM tags and landing page (entryPath) of the visit each happened in. Every filter is optional and exact, except path and source, which match a substring.",
  parameters: Schema.Struct({
    site,
    range,
    name: Schema.optional(Schema.String.annotate({ description: "Event name, such as pageview or signup" })),
    country: Schema.optional(Schema.String.annotate({ description: "ISO 3166-1 alpha-2 code, such as DE" })),
    browser: Schema.optional(Schema.String),
    os: Schema.optional(Schema.String),
    device: Schema.optional(Schema.String.annotate({ description: "Desktop, Mobile or Tablet" })),
    path: Schema.optional(Schema.String),
    person: Schema.optional(Schema.String.annotate({ description: "User id" })),
    prop: Schema.optional(Schema.String.annotate({ description: "Property filter as key=value, such as plan=pro" })),
    source: Schema.optional(Schema.String.annotate({ description: "Substring of the visit's referrer or UTM source, such as reddit" })),
    limit: Schema.optional(Schema.Number.annotate({ description: "1 to 500, default 50" }))
  }),
  success: EventPage,
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const ListEventNames = Tool.make("list_event_names", {
  description: "Event names seen in the range, with counts, and the countries, browsers, operating systems and devices present.",
  parameters: Schema.Struct({ site, range }),
  success: Facets,
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const GetEventProperties = Tool.make("get_event_properties", {
  description: "The property keys an event carries and the 10 most common values of each, from its latest 5000 occurrences.",
  parameters: Schema.Struct({ site, range, event: Schema.String }),
  success: Schema.Array(Schema.Struct({
    key: Schema.String,
    values: Schema.Array(Schema.Struct({ value: Schema.String, count: Schema.Number }))
  })),
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const GetFunnel = Tool.make("get_funnel", {
  description:
    "How many people did each step after the one before, in order, within the range. A step is an event name, or pageview:/path for a page. A visitor who signs in during the range is one person with that user, so steps before and after signing in connect.",
  parameters: Schema.Struct({
    site,
    range,
    steps: Schema.Array(Schema.String).annotate({ description: "Two or more steps, such as [\"pageview:/pricing\", \"signup\"]" })
  }),
  success: Schema.Array(Schema.Struct({ step: Schema.String, visitors: Schema.Number })),
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const FindPeople = Tool.make("find_people", {
  description: "Identified people, most recently seen first, with what each paid in all time. The search matches user ids and trait values such as an email.",
  parameters: Schema.Struct({
    site,
    search: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number.annotate({ description: "1 to 500, default 50" }))
  }),
  success: PeoplePage,
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const GetPerson = Tool.make("get_person", {
  description: "One person's traits, first and last seen, last country and device, event count and all-time revenue. Use query_events with person for their events and list_payments with person for their payments.",
  parameters: Schema.Struct({ site, userId: Schema.String }),
  success: Person,
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const GetJourney = Tool.make("get_journey", {
  description:
    "A person's visits, earliest first, each with its referrer, UTM tags, landing page, country, device and the events in it. Start from a userId, a sessionId, or an eventId from query_events. Visits from before they signed in count, from the same visitor id (the same for a day on the web).",
  parameters: Schema.Struct({
    site,
    userId: Schema.optional(Schema.String),
    sessionId: Schema.optional(Schema.String),
    eventId: Schema.optional(Schema.Number),
    limit: Schema.optional(Schema.Number.annotate({ description: "Visits, 1 to 50, default 20" }))
  }),
  success: Journey,
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

export const SmolstatToolkit = Toolkit.make(
  ListSites,
  GetSitesSummary,
  GetRevenue,
  ListPayments,
  GetStripeStatus,
  GetOverview,
  GetBreakdown,
  QueryEvents,
  ListEventNames,
  GetEventProperties,
  GetFunnel,
  FindPeople,
  GetPerson,
  GetJourney
)

const ToolHandlers = SmolstatToolkit.toLayer(
  Effect.gen(function* () {
    const sites = yield* Sites
    const analytics = yield* Analytics
    const payments = yield* Payments
    const stripe = yield* Stripe
    const services = yield* Effect.context<Analytics | Sites | Payments | Live>()
    return SmolstatToolkit.of({
      list_sites: () => sites.list,
      get_sites_summary: ({ range }) => siteSummaries(range).pipe(Effect.provide(services)),
      get_revenue: ({ site, range }) => payments.revenue(site, range),
      list_payments: ({ site, ...query }) => payments.list(site, query),
      get_stripe_status: () => stripe.status,
      get_overview: ({ site, range }) => analytics.stats(site, range),
      get_breakdown: ({ site, range, dimension, limit, event, country }) =>
        analytics.breakdown(site, range, dimension, limit ?? 20, { event, country }),
      query_events: ({ site, ...filters }) => analytics.events(site, filters),
      list_event_names: ({ site, range }) => analytics.facets(site, range),
      get_event_properties: ({ site, range, event }) => analytics.properties(site, range, event),
      get_funnel: ({ site, range, steps }) => analytics.funnel(site, range, steps),
      find_people: ({ site, search, limit }) => analytics.people(site, { q: search, limit }),
      get_person: ({ site, userId }) => analytics.person(site, userId),
      get_journey: ({ site, userId, sessionId, eventId, limit }) =>
        analytics.journey(
          site,
          userId !== undefined ? { userId } : sessionId !== undefined ? { sessionId } : { eventId: eventId ?? -1 },
          limit ?? 20
        )
    })
  })
)

// Streamable HTTP at /mcp. Auth is the same as the dashboard's, see Http.ts.
export const McpRoutes = McpServer.layerHttp({
  name: "smolstat",
  version: "1.0.0",
  instructions:
    "smolstat is a small self-hosted web analytics server that also records each site's revenue. Start with get_sites_summary for every site at once, or list_sites then get_overview for one. get_revenue and list_payments cover money; people carry what they paid. For where a sign-up came from, query_events rows carry their visit's referrer, get_breakdown takes an event, and get_journey shows one person's visits. Countries are ISO codes. Times are Unix milliseconds, UTC. Money is in major units per ISO currency.",
  path: "/mcp",
  protocols: [McpProtocol.v2025_06_18, McpProtocol.v2025_03_26, McpProtocol.v2025_11_25],
  registrations: McpServer.toolkit(SmolstatToolkit)
}).pipe(Layer.provide(ToolHandlers))
