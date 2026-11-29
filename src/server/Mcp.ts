import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import {
  Dimension,
  EventPage,
  Facets,
  PeoplePage,
  Person,
  PersonNotFound,
  Range,
  Row,
  Site,
  SiteNotFound,
  Stats
} from "../shared/Api.ts"
import { Analytics } from "./Analytics.ts"
import { Sites } from "./Sites.ts"

const site = Schema.String.annotate({ description: "Site id, from list_sites" })
const range = Range.annotate({ description: "Time window ending now: 24h, 7d, 30d or 90d" })
const failure = Schema.Union([SiteNotFound, PersonNotFound])

const ListSites = Tool.make("list_sites", {
  description: "List the sites smolstat tracks. Use a site's id in every other tool.",
  success: Schema.Array(Site)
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
    "Top values of one dimension with visitors and counts: pages, entryPages, exitPages, referrers, utmSources, utmMediums, utmCampaigns, countries (ISO codes), browsers, os, devices, languages, or events (custom event names).",
  parameters: Schema.Struct({
    site,
    range,
    dimension: Dimension,
    limit: Schema.optional(Schema.Number.annotate({ description: "1 to 100, default 20" }))
  }),
  success: Schema.Array(Row),
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

const QueryEvents = Tool.make("query_events", {
  description:
    "Raw events, newest first, with path, person, country, device and properties. Every filter is optional and exact, except path, which matches a substring.",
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
    "How many people did each step after the one before, in order, within the range. A step is an event name, or pageview:/path for a page.",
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
  description: "Identified people, most recently seen first. The search matches user ids and trait values such as an email.",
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
  description: "One person's traits, first and last seen, last country and device, and event count. Use query_events with person for their events.",
  parameters: Schema.Struct({ site, userId: Schema.String }),
  success: Person,
  failure,
  failureMode: "return"
}).annotate(Tool.Readonly, true)

export const SmolstatToolkit = Toolkit.make(
  ListSites,
  GetOverview,
  GetBreakdown,
  QueryEvents,
  ListEventNames,
  GetEventProperties,
  GetFunnel,
  FindPeople,
  GetPerson
)

const ToolHandlers = SmolstatToolkit.toLayer(
  Effect.gen(function* () {
    const sites = yield* Sites
    const analytics = yield* Analytics
    return SmolstatToolkit.of({
      list_sites: () => sites.list,
      get_overview: ({ site, range }) => analytics.stats(site, range),
      get_breakdown: ({ site, range, dimension, limit }) => analytics.breakdown(site, range, dimension, limit ?? 20),
      query_events: ({ site, ...filters }) => analytics.events(site, filters),
      list_event_names: ({ site, range }) => analytics.facets(site, range),
      get_event_properties: ({ site, range, event }) => analytics.properties(site, range, event),
      get_funnel: ({ site, range, steps }) => analytics.funnel(site, range, steps),
      find_people: ({ site, search, limit }) => analytics.people(site, { q: search, limit }),
      get_person: ({ site, userId }) => analytics.person(site, userId)
    })
  })
)

// Streamable HTTP at /mcp. Auth is the same as the dashboard's, see Http.ts.
export const McpRoutes = McpServer.layerHttp({
  name: "smolstat",
  version: "1.0.0",
  instructions:
    "smolstat is a small self-hosted web analytics server. Start with list_sites, then get_overview. Countries are ISO codes. Times are Unix milliseconds, UTC.",
  path: "/mcp",
  protocols: [McpProtocol.v2025_06_18, McpProtocol.v2025_03_26, McpProtocol.v2025_11_25],
  registrations: McpServer.toolkit(SmolstatToolkit)
}).pipe(Layer.provide(ToolHandlers))
