import { Effect } from "effect"
import type { Range, SiteSummary } from "../shared/Api.ts"
import { Analytics, window } from "./Analytics.ts"
import { Live } from "./Live.ts"
import { Payments } from "./Payments.ts"
import { Sites } from "./Sites.ts"

// Every site's totals, series, revenue and live visitors, for the all-sites
// view and the MCP tool. A site deleted midway is left out.
export const siteSummaries = Effect.fn("siteSummaries")(function* (range: Range) {
  const sites = yield* Sites
  const analytics = yield* Analytics
  const payments = yield* Payments
  const live = yield* Live
  const { since, until, previous } = window(range)
  const now = Date.now()
  const summaries = yield* Effect.forEach(yield* sites.list, (site) =>
    Effect.all([
      analytics.headline(site.id, range),
      payments.between(site.id, since, until),
      payments.between(site.id, previous.since, previous.until)
    ]).pipe(
      Effect.map(([headline, revenue, previousRevenue]): SiteSummary => ({
        id: site.id,
        domain: site.domain,
        live: live.count(site.id, now),
        ...headline,
        revenue,
        previousRevenue
      })),
      Effect.catchTag("SiteNotFound", () => Effect.succeed(undefined))
    ))
  return summaries.filter((summary) => summary !== undefined)
})
