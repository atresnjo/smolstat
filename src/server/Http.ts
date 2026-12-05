import { Context, Duration, Effect, Layer, Option, Queue, Schema, Stream } from "effect"
import { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Api, IncomingEvent } from "../shared/Api.ts"
import { Analytics } from "./Analytics.ts"
import { viewPaths } from "../shared/views.ts"
import { assets } from "./assets.gen.ts"
import { Auth, sessionDays } from "./Auth.ts"
import { GeoIp } from "./GeoIp.ts"
import { Ingest, type RequestInfo } from "./Ingest.ts"
import { Live } from "./Live.ts"
import { Rollups } from "./Rollups.ts"
import { Sites } from "./Sites.ts"

const requestInfo = (request: HttpServerRequest.HttpServerRequest): RequestInfo => ({
  // Behind a proxy such as Traefik the client is the first forwarded address.
  ip: request.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    request.headers["x-real-ip"] ||
    Option.getOrElse(request.remoteAddress, () => ""),
  userAgent: request.headers["user-agent"] ?? "",
  // Set by Cloudflare or Vercel when they sit in front.
  country: request.headers["cf-ipcountry"] ?? request.headers["x-vercel-ip-country"]
})

const sessionCookie = "smolstat_session"

// The session goes into a cookie scripts can't read and other sites can't
// send: the dashboard's own requests carry it, a link or form elsewhere doesn't.
const startSession = (request: HttpServerRequest.HttpServerRequest, session: string) =>
  HttpEffect.appendPreResponseHandler((_request, response) =>
    HttpServerResponse.setCookie(response, sessionCookie, session, {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      // Plain http only happens on localhost; behind a proxy the header tells.
      secure: request.headers["x-forwarded-proto"] === "https" || request.url.startsWith("https://"),
      maxAge: Duration.days(sessionDays)
    }).pipe(Effect.orDie)
  )

const endSession = HttpEffect.appendPreResponseHandler((_request, response) =>
  HttpServerResponse.expireCookie(response, sessionCookie, { path: "/", httpOnly: true, sameSite: "strict" }).pipe(Effect.orDie)
)

const AuthHandlers = HttpApiBuilder.group(
  Api,
  "auth",
  Effect.fn(function* (handlers) {
    const auth = yield* Auth
    return handlers.handleAll({
      state: Effect.fnUntraced(function* ({ request }) {
        if (!(yield* auth.hasAccount)) return { state: "setup" as const }
        const signedIn = yield* auth.sessionValid(request.cookies[sessionCookie])
        return { state: signedIn ? "signedIn" as const : "signedOut" as const }
      }),
      setup: ({ payload, request }) =>
        auth.setup(payload.token, payload.password, requestInfo(request).ip).pipe(
          Effect.flatMap((session) => startSession(request, session))
        ),
      login: ({ payload, request }) =>
        auth.login(payload.password, requestInfo(request).ip).pipe(
          Effect.flatMap((session) => startSession(request, session))
        ),
      logout: () => endSession,
      // Only reached signed in (see Guard), and then the account exists.
      token: () =>
        auth.apiToken.pipe(Effect.flatMap(Effect.fromOption), Effect.map((token) => ({ token })), Effect.orDie)
    })
  })
)

const SitesHandlers = HttpApiBuilder.group(
  Api,
  "sites",
  Effect.fn(function* (handlers) {
    const sites = yield* Sites
    return handlers.handleAll({
      list: () => sites.list,
      create: ({ payload }) => sites.create(payload),
      update: ({ params, payload }) => sites.update(params.site, payload.domain),
      remove: ({ params }) => sites.remove(params.site)
    })
  })
)

const StatsHandlers = HttpApiBuilder.group(
  Api,
  "stats",
  Effect.fn(function* (handlers) {
    const analytics = yield* Analytics
    return handlers.handleAll({
      get: ({ params, query }) => analytics.stats(params.site, query.range)
    })
  })
)

const ExploreHandlers = HttpApiBuilder.group(
  Api,
  "explore",
  Effect.fn(function* (handlers) {
    const analytics = yield* Analytics
    return handlers.handleAll({
      events: ({ params, query }) => analytics.events(params.site, query),
      facets: ({ params, query }) => analytics.facets(params.site, query.range),
      people: ({ params, query }) => analytics.people(params.site, query),
      person: ({ params }) => analytics.person(params.site, params.user)
    })
  })
)

const ApiRoutes = HttpApiBuilder.layer(Api).pipe(
  Layer.provide([AuthHandlers, SitesHandlers, StatsHandlers, ExploreHandlers])
)

// Any site may send events, so the ingest endpoint allows every origin.
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type"
}

const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(IncomingEvent))

const IngestRoutes = HttpRouter.use(Effect.fnUntraced(function* (router) {
  const ingest = yield* Ingest

  yield* router.add("OPTIONS", "/api/event", HttpServerResponse.empty({ status: 204, headers: cors }))

  yield* router.add("POST", "/api/event", (request) =>
    request.text.pipe(
      Effect.flatMap(decodeEvent),
      Effect.flatMap((event) => ingest.track(event, requestInfo(request))),
      Effect.as(HttpServerResponse.empty({ status: 202, headers: cors })),
      Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 400, headers: cors })))
    ))
})).pipe(Layer.provide(Ingest.layer))

// Server-sent events for the live view: a JSON LiveSnapshot per message,
// whenever who is on the site changes. Behind the Guard like the rest of /api.
const LiveRoutes = HttpRouter.use(Effect.fnUntraced(function* (router) {
  const live = yield* Live
  const sites = yield* Sites
  const encoder = new TextEncoder()

  yield* router.add("GET", "/api/live/:site", (request) =>
    Effect.gen(function* () {
      const siteId = decodeURIComponent(new URL(request.url, "http://local").pathname.slice("/api/live/".length))
      if ((yield* sites.lookup(siteId)) === undefined) return HttpServerResponse.text("Site not found", { status: 404 })
      const frames = Stream.callback<Uint8Array>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => live.watch(siteId, (frame) => Queue.offerUnsafe(queue, encoder.encode(`data: ${frame}\n\n`)))),
          (stop) => Effect.sync(stop)
        ), { bufferSize: 16, strategy: "sliding" })
      return HttpServerResponse.stream(frames, {
        contentType: "text/event-stream",
        headers: { "cache-control": "no-store", "x-accel-buffering": "no" }
      })
    }))
}))

const AssetRoutes = HttpRouter.use(Effect.fnUntraced(function* (router) {
  for (const { path, ...asset } of assets) {
    const cacheControl = path === "/" || path === "/script.js"
      ? "public, max-age=300"
      : "public, max-age=31536000, immutable"
    const response = HttpServerResponse.text(asset.body, {
      contentType: asset.type,
      headers: path === "/script.js"
        ? { "cache-control": cacheControl, "access-control-allow-origin": "*" }
        : { "cache-control": cacheControl }
    })
    // The dashboard is one page: every view's path answers with it.
    for (const at of path === "/" ? viewPaths : [path]) yield* router.add("GET", at, response)
  }
  yield* router.add("GET", "/health", HttpServerResponse.text("ok"))
}))

// The MCP server is loaded by the first request to /mcp. Its protocol schemas
// and toolkit take 3 to 6 MB, a fifth of what the process needs at rest, and
// many installs never connect an agent. Once loaded it stays.
const McpRoutes = HttpRouter.use(Effect.fnUntraced(function* (router) {
  const scope = yield* Effect.scope
  const services = yield* Effect.context<Analytics | Sites>()
  // The MCP layer gets a router of its own, which lives as long as this one
  // and handles everything under /mcp.
  const handler = yield* Effect.cached(
    Effect.promise(() => import("./Mcp.ts")).pipe(
      Effect.flatMap((mcp) =>
        Layer.buildWithScope(Layer.provideMerge(mcp.McpRoutes, Layer.fresh(HttpRouter.layer)), scope)
      ),
      Effect.map((context) => Context.get(context, HttpRouter.HttpRouter).asHttpEffect()),
      Effect.provide(services)
    )
  )
  yield* router.add("*", "/mcp", Effect.flatten(handler))
}))

// What answers without signing in: what every visitor's browser needs, the
// dashboard's own files (they hold no data), and the calls that sign in.
const publicPaths = new Set([
  "/api/event",
  "/health",
  "/api/auth",
  "/api/auth/setup",
  "/api/auth/login",
  "/api/auth/logout",
  ...assets.map((asset) => asset.path),
  ...viewPaths
])

// Everything else, the API and /mcp, takes the admin's session cookie or the
// API token as "Authorization: Bearer <token>".
const Guard = HttpRouter.middleware(
  Effect.gen(function* () {
    const auth = yield* Auth
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        if (publicPaths.has(new URL(request.url, "http://local").pathname)) {
          return yield* httpEffect
        }
        const given = request.headers["authorization"] ?? ""
        const allowed = given.startsWith("Bearer ")
          ? yield* auth.tokenValid(given.slice(7))
          : yield* auth.sessionValid(request.cookies[sessionCookie])
        return allowed
          ? yield* httpEffect
          : HttpServerResponse.text("Authentication required", { status: 401 })
      })
  }),
  { global: true }
)

// Shared by the API, the MCP tools and ingest, so each is built once.
const Services = Layer.mergeAll(Analytics.layer, GeoIp.layer, Auth.layer, Live.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(Sites.layer, Rollups.layer))
)

export const AppRoutes = Layer.mergeAll(ApiRoutes, McpRoutes, IngestRoutes, LiveRoutes, AssetRoutes, Guard).pipe(
  Layer.provide(Services)
)
