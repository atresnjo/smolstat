import { and, eq, max, sql } from "drizzle-orm"
import { Context, Effect, Layer, Schedule } from "effect"
import type { Dimension } from "../shared/Api.ts"
import { Db } from "./db/Db.ts"
import { rollups, sites } from "./db/schema.ts"

export const day = 86_400_000
export const dayKey = (ts: number) => new Date(ts).toISOString().slice(0, 10)
export const floorDay = (ts: number) => Math.floor(ts / day) * day

// Session columns per dimension, with the label for a missing value. Without
// a label, missing values are left out.
export const sessionColumns: ReadonlyArray<readonly [Dimension, string, string | undefined]> = [
  ["entryPages", "entry_path", undefined],
  ["exitPages", "exit_path", undefined],
  ["referrers", "referrer", "Direct / none"],
  ["utmSources", "utm_source", undefined],
  ["utmMediums", "utm_medium", undefined],
  ["utmCampaigns", "utm_campaign", undefined],
  ["countries", "country", "Unknown"],
  ["browsers", "browser", "Unknown"],
  ["os", "os", "Unknown"],
  ["devices", "device", "Unknown"],
  ["languages", "language", undefined]
]

export class Rollups extends Context.Service<Rollups, {
  // Start of the first day not rolled up yet; everything before it is.
  readonly rolledUntil: (siteId: string) => Effect.Effect<number>
}>()("smolstat/Rollups") {
  // Rolls up finished days at startup and every 10 minutes. Yesterday is
  // rolled again each time, for visits that ran past midnight.
  static readonly layer = Layer.effect(
    Rollups,
    Effect.gen(function* () {
      const db = yield* Db

      const rollDay = (siteId: string, dayStart: number) => {
        const d = dayKey(dayStart)
        const end = dayStart + day
        const inDay = sql`site_id = ${siteId} and start_ts >= ${dayStart} and start_ts < ${end}`
        const eventsInDay = sql`site_id = ${siteId} and ts >= ${dayStart} and ts < ${end}`
        return db.transaction((tx) =>
          Effect.gen(function* () {
            yield* tx.run(sql`delete from ${rollups} where site_id = ${siteId} and day = ${d}`)
            yield* tx.run(sql`
              insert into ${rollups} (site_id, day, dimension, value, visitors, count, pageviews, events, bounces, viewed, duration)
              select ${siteId}, ${d}, '_totals', '', count(distinct visitor), count(*), coalesce(sum(pageviews), 0), coalesce(sum(events), 0),
                     coalesce(sum(pageviews = 1 and events = 0), 0), coalesce(sum(pageviews > 0), 0), coalesce(sum(end_ts - start_ts), 0)
              from sessions where ${inDay}
              having count(*) > 0`)
            for (const [dimension, column, fallback] of sessionColumns) {
              const value = fallback === undefined ? sql.raw(column) : sql`coalesce(${sql.raw(column)}, ${fallback})`
              yield* tx.run(sql`
                insert into ${rollups} (site_id, day, dimension, value, visitors, count)
                select ${siteId}, ${d}, ${dimension}, ${value}, count(distinct visitor), count(*)
                from sessions where ${inDay} ${fallback === undefined ? sql`and ${sql.raw(column)} is not null` : sql``}
                group by 4`)
            }
            yield* tx.run(sql`
              insert into ${rollups} (site_id, day, dimension, value, visitors, count)
              select ${siteId}, ${d}, 'pages', path, count(distinct visitor), count(*)
              from events where ${eventsInDay} and name = 'pageview' group by path`)
            yield* tx.run(sql`
              insert into ${rollups} (site_id, day, dimension, value, visitors, count)
              select ${siteId}, ${d}, 'events', name, count(distinct visitor), count(*)
              from events where ${eventsInDay} and name != 'pageview' group by name`)
          })
        )
      }

      const pass = Effect.gen(function* () {
        const today = floorDay(Date.now())
        const all = yield* db.select({ id: sites.id }).from(sites)
        // Days rolled for the first time. The routine re-roll of yesterday
        // isn't news, so only these are logged.
        let fresh = 0
        for (const { id } of all) {
          // Finished days with visits and no rollup yet, plus yesterday.
          const missing = yield* db.all<{ day: string }>(sql`
            select distinct strftime('%Y-%m-%d', start_ts / 1000, 'unixepoch') as day from sessions
            where site_id = ${id} and start_ts < ${today}
            except select day from ${rollups} where site_id = ${id} and dimension = '_totals'`)
          const days = new Set([...missing.map((row) => row.day), dayKey(today - day)])
          for (const d of days) yield* rollDay(id, Date.parse(`${d}T00:00:00Z`))
          fresh += missing.length
        }
        return fresh
      }).pipe(
        Effect.tap((fresh) =>
          fresh > 0 ? Effect.logInfo(`Rolled up ${fresh} new ${fresh === 1 ? "day" : "days"}`) : Effect.void
        ),
        Effect.catchCause((cause) => Effect.logError("Rollup pass failed", cause))
      )

      yield* pass.pipe(Effect.repeat(Schedule.spaced("10 minutes")), Effect.forkScoped)

      const rolledUntil = (siteId: string) =>
        db
          .select({ last: max(rollups.day) })
          .from(rollups)
          .where(and(eq(rollups.siteId, siteId), eq(rollups.dimension, "_totals")))
          .pipe(
            Effect.map(([row]) => (row?.last ? Date.parse(`${row.last}T00:00:00Z`) + day : 0)),
            Effect.orElseSucceed(() => 0)
          )

      return Rollups.of({ rolledUntil })
    })
  )
}
