import { Query } from "@effect/ui"
import { Context, Effect, Layer, Option, Queue, Schema, Stream } from "effect"
import { HttpApiClient } from "effect/http-api"
import {
  Api,
  AuthState,
  EventFilters,
  EventPage,
  Facets,
  LiveSnapshot,
  PeoplePage,
  Range,
  Revenue,
  RevenueCatStatus,
  Site,
  SiteNotFound,
  SiteSummary,
  Stats,
  StripeStatus
} from "../shared/Api.ts"

export const SitesTag = Query.Tag("sites")
// Connecting Stripe, changing its routes and syncing invalidate these.
export const StripeTag = Query.Tag("stripe")
export const RevenueTag = Query.Tag("revenue")
export const RevenueCatTag = Query.Tag("revenuecat")
// Signing in, signing out and creating the account invalidate it.
export const AuthTag = Query.Tag("auth")

// The typed client generated from the shared Api definition. Queries and
// commands capture it, so components never name it.
export class ApiClient extends Context.Service<ApiClient, HttpApiClient.ForApi<typeof Api>>()(
  "smolstat/ApiClient"
) {
  static readonly layer = Layer.effect(
    ApiClient,
    HttpApiClient.make(Api, { baseUrl: location.origin })
  )
}

// Keeps a missing site as a typed failure; anything else is a defect.
const siteErrors = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E | SiteNotFound>) =>
  effect.pipe(
    Effect.catch((error) =>
      error instanceof SiteNotFound ? Effect.fail(error) : Effect.die(error)
    )
  )

// Whether the admin account exists and whether this browser is signed in.
export class GetAuth extends Query.Service<GetAuth>()("smolstat/GetAuth", {
  args: {},
  success: AuthState,
  error: Schema.Never,
  staleTime: "5 minutes",
  tags: [AuthTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return () => client.auth.state().pipe(Effect.map(({ state }) => state), Effect.orDie)
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

// The bearer token for /mcp and scripts.
export class GetToken extends Query.Service<GetToken>()("smolstat/GetToken", {
  args: {},
  success: Schema.String,
  error: Schema.Never,
  staleTime: "1 hour",
  tags: [AuthTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return () => client.auth.token().pipe(Effect.map(({ token }) => token), Effect.orDie)
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class ListSites extends Query.Service<ListSites>()("smolstat/ListSites", {
  args: {},
  success: Schema.Array(Site),
  error: Schema.Never,
  staleTime: "5 minutes",
  tags: [SitesTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return () => client.sites.list().pipe(Effect.orDie)
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class GetStats extends Query.Service<GetStats>()("smolstat/GetStats", {
  args: { site: Schema.String, range: Range },
  success: Stats,
  error: SiteNotFound,
  staleTime: "30 seconds",
  refetchInterval: "60 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ site, range }) => siteErrors(client.stats.get({ params: { site }, query: { range } }))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

// Every site at once, for the all-sites view.
export class GetSummary extends Query.Service<GetSummary>()("smolstat/GetSummary", {
  args: { range: Range },
  success: Schema.Array(SiteSummary),
  error: Schema.Never,
  staleTime: "30 seconds",
  refetchInterval: "60 seconds",
  tags: [SitesTag, RevenueTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ range }) => client.stats.summary({ query: { range } }).pipe(Effect.orDie)
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class GetRevenue extends Query.Service<GetRevenue>()("smolstat/GetRevenue", {
  args: { site: Schema.String, range: Range },
  success: Revenue,
  error: SiteNotFound,
  staleTime: "30 seconds",
  refetchInterval: "60 seconds",
  tags: [RevenueTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ site, range }) => siteErrors(client.revenue.get({ params: { site }, query: { range } }))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

// The Stripe connection. Polled while the all-sites view shows, so an
// import's progress comes in.
export class GetStripe extends Query.Service<GetStripe>()("smolstat/GetStripe", {
  args: {},
  success: StripeStatus,
  error: Schema.Never,
  staleTime: "3 seconds",
  refetchInterval: "5 seconds",
  tags: [StripeTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return () => client.stripe.status().pipe(Effect.orDie)
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

// The RevenueCat webhook. Polled while the all-sites view shows, so a test
// event sent from RevenueCat's dashboard shows up.
export class GetRevenueCat extends Query.Service<GetRevenueCat>()("smolstat/GetRevenueCat", {
  args: {},
  success: RevenueCatStatus,
  error: Schema.Never,
  staleTime: "3 seconds",
  refetchInterval: "5 seconds",
  tags: [RevenueCatTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return () => client.revenuecat.status().pipe(Effect.orDie)
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class GetEvents extends Query.Service<GetEvents>()("smolstat/GetEvents", {
  args: { site: Schema.String, filters: EventFilters },
  success: EventPage,
  error: SiteNotFound,
  staleTime: "15 seconds",
  refetchInterval: "30 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ site, filters }) => siteErrors(client.explore.events({ params: { site }, query: filters }))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class GetFacets extends Query.Service<GetFacets>()("smolstat/GetFacets", {
  args: { site: Schema.String, range: Range },
  success: Facets,
  error: SiteNotFound,
  staleTime: "1 minute"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ site, range }) => siteErrors(client.explore.facets({ params: { site }, query: { range } }))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class GetPeople extends Query.Service<GetPeople>()("smolstat/GetPeople", {
  args: { site: Schema.String, q: Schema.String, limit: Schema.Number },
  success: PeoplePage,
  error: SiteNotFound,
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ site, q, limit }) =>
        siteErrors(client.explore.people({ params: { site }, query: q === "" ? { limit } : { q, limit } }))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

const decodeSnapshot = Schema.decodeUnknownOption(Schema.fromJsonString(LiveSnapshot))

// Who is on a site right now, pushed by the server over server-sent events
// whenever it changes. Every view of one site shares the one connection, and
// it closes a few seconds after the last view goes. EventSource reconnects
// by itself after a dropped connection.
export class WatchLive extends Query.StreamService<WatchLive>()("smolstat/WatchLive", {
  args: { site: Schema.String },
  success: LiveSnapshot,
  idleTimeToLive: "5 seconds"
}) {
  static readonly layer = this.toLayer(({ site }) =>
    Stream.callback<LiveSnapshot>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const source = new EventSource(`/api/live/${encodeURIComponent(site)}`)
          source.addEventListener("message", (event) => {
            Option.map(decodeSnapshot(event.data), (snapshot) => Queue.offerUnsafe(queue, snapshot))
          })
          return source
        }),
        (source) => Effect.sync(() => source.close())
      ), { bufferSize: 4, strategy: "sliding" })
  )
}
