// The dashboard's views and what each keeps in the address bar, so a reload,
// the back button or a shared link shows the same thing. The URL is the only
// copy: views read it from their route and write it with Router.patchSearch.
//
//   /?site=shop&range=30d&pages=entryPages     overview, its panels' tabs
//   /sites?range=30d                            every site at once, and Stripe
//   /live?site=shop                             who is on the site now
//   /events?site=shop&name=signup&country=DE    events, filtered
//   /people?site=shop&q=anna                    identified people, searched
//
// A value that doesn't decode, such as ?range=1y, falls back to its default
// and the Router takes it out of the URL. Defaults aren't printed. A new
// view's path also goes in src/shared/views.ts, for the server.
import { Route } from "@effect/ui"
import { Effect, Schema } from "effect"
import { Range } from "../shared/Api.ts"

// The breakdown each overview panel shows.
export const PagesTab = Schema.Literals(["pages", "entryPages", "exitPages"])
export const SourcesTab = Schema.Literals(["referrers", "utmSources", "utmMediums", "utmCampaigns"])
export const PlacesTab = Schema.Literals(["countries", "languages"])
export const TechTab = Schema.Literals(["browsers", "os", "devices"])

const defaulted = <S extends Schema.Top>(schema: S, value: S["Type"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)))

// Every view carries the site and the range, so moving between views keeps
// them, also through the views that don't use the range. No site is the first.
const shared = {
  site: Schema.optional(Schema.String),
  range: defaulted(Range, "7d")
}

export const DashboardRoute = Route.union({
  Overview: Route.make("/", {
    search: {
      ...shared,
      pages: defaulted(PagesTab, "pages"),
      sources: defaulted(SourcesTab, "referrers"),
      places: defaulted(PlacesTab, "countries"),
      tech: defaulted(TechTab, "browsers")
    }
  }),
  Sites: Route.make("/sites", { search: shared }),
  Live: Route.make("/live", { search: shared }),
  // A filter left out shows everything; prop is "key=value".
  Events: Route.make("/events", {
    search: {
      ...shared,
      name: Schema.optional(Schema.String),
      country: Schema.optional(Schema.String),
      device: Schema.optional(Schema.String),
      browser: Schema.optional(Schema.String),
      os: Schema.optional(Schema.String),
      path: Schema.optional(Schema.String),
      person: Schema.optional(Schema.String),
      prop: Schema.optional(Schema.String)
    }
  }),
  People: Route.make("/people", { search: { ...shared, q: Schema.optional(Schema.String) } }),
  NotFound: Route.make("/*")
})
export type DashboardRoute = typeof DashboardRoute.Type

// The views, in the order the top bar lists them.
export const View = Schema.Literals(["Sites", "Overview", "Live", "Events", "People"])
export type View = typeof View.Type
