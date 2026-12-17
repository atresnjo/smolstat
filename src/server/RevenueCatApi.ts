// RevenueCat's REST API v2, for a project's current numbers: MRR, revenue
// over the last 28 days, active subscriptions and trials. The webhook covers
// each purchase from the day it is connected; this covers the totals so far.
//
// A v2 secret key belongs to one project and needs two permissions:
// Project configuration → Projects: Read (to find the project), and
// Charts & metrics → Overview: Read. Charts & metrics allow 25 calls a minute
// per project, so the caller caches what this returns.
import { Data, Effect, Option, Schema } from "effect"

// REVENUECAT_API_URL points elsewhere only for tests.
export const revenueCatApiUrl = "https://api.revenuecat.com/v2"

export class RevenueCatApiError extends Data.TaggedError("RevenueCatApiError")<{ readonly message: string }> {}

const ErrorBody = Schema.Struct({ message: Schema.String })
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody)

const Project = Schema.Struct({ id: Schema.String, name: Schema.String })
const Projects = Schema.Struct({ items: Schema.Array(Project) })

const Metric = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  unit: Schema.optional(Schema.NullOr(Schema.String)),
  // ISO 8601: P0D for right now, P28D for the last 28 days
  period: Schema.optional(Schema.NullOr(Schema.String)),
  value: Schema.Number,
  last_updated_at: Schema.optional(Schema.NullOr(Schema.Number))
})
const Overview = Schema.Struct({ metrics: Schema.Array(Metric), currency: Schema.optional(Schema.NullOr(Schema.String)) })

export interface RevenueCatProjectInfo {
  readonly id: string
  readonly name: string
}

export interface OverviewMetric {
  readonly id: string
  readonly name: string
  readonly description: string | null
  readonly period: string | null
  readonly value: number
  // MRR and revenue are amounts in `currency`; the rest are counts. The
  // `unit` field can't tell: RevenueCat's own example puts "$" on a count.
  readonly money: boolean
}

export interface OverviewResult {
  readonly metrics: ReadonlyArray<OverviewMetric>
  readonly currency: string
  // when RevenueCat last computed them
  readonly updatedAt: number | null
}

const moneyIds = new Set(["mrr", "revenue"])

const call = <S extends Schema.Top>(base: string, key: string, path: string, schema: S): Effect.Effect<S["Type"], RevenueCatApiError, S["DecodingServices"]> =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(`${base}${path}`, {
        signal,
        headers: { authorization: `Bearer ${key}`, accept: "application/json" }
      })
      return { status: response.status, body: await response.json().catch(() => null) }
    },
    catch: () => new RevenueCatApiError({ message: "Couldn't reach RevenueCat" })
  }).pipe(
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.fail(new RevenueCatApiError({ message: "RevenueCat didn't answer in time" }))
    }),
    Effect.flatMap(({ status, body }) => {
      if (status >= 200 && status < 300) {
        return Schema.decodeUnknownEffect(schema)(body).pipe(
          Effect.mapError(() => new RevenueCatApiError({ message: "RevenueCat answered with something unexpected" }))
        )
      }
      const said = Option.getOrUndefined(decodeErrorBody(body))?.message
      const message = status === 401
        ? "RevenueCat didn't accept the key. Use a v2 secret key."
        : status === 403
        ? `The key lacks a permission${said === undefined ? "" : ` (${said})`}. Give it Projects: Read and Charts & metrics Overview: Read.`
        : status === 429
        ? "RevenueCat's rate limit: try again in a minute"
        : said ?? `RevenueCat answered ${status}`
      return Effect.fail(new RevenueCatApiError({ message }))
    })
  )

// The projects a key can read: its own.
export const listProjects = (base: string, key: string) =>
  call(base, key, "/projects?limit=100", Projects).pipe(Effect.map((list): ReadonlyArray<RevenueCatProjectInfo> => list.items))

export const overview = (base: string, key: string, project: string) =>
  call(base, key, `/projects/${encodeURIComponent(project)}/metrics/overview?currency=USD`, Overview).pipe(
    Effect.map((result): OverviewResult => ({
      metrics: result.metrics.map((metric) => ({
        id: metric.id,
        name: metric.name,
        description: metric.description ?? null,
        period: metric.period ?? null,
        value: metric.value,
        money: moneyIds.has(metric.id)
      })),
      currency: result.currency ?? "USD",
      updatedAt: result.metrics.reduce<number | null>(
        (latest, metric) => (metric.last_updated_at == null ? latest : Math.max(latest ?? 0, metric.last_updated_at)),
        null
      )
    }))
  )
