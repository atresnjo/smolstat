import { Context, Effect, Layer, Schedule } from "effect"
import type { LiveSnapshot, LiveVisitor } from "../shared/Api.ts"

// Who is on each site right now, kept in memory for the live view. Ingest
// records every browser and app event here; nothing is read from the database.
//
// The hot path is one Map lookup and a few field writes per event. Snapshots
// are built only for sites someone is watching, at most once a tick, and the
// same JSON frame goes to every watcher of that site.

// A visitor counts as live for this long after their latest event.
export const liveWindow = 5 * 60_000
// How often watchers get a snapshot, when something changed.
const tick = "1 second"
// A snapshot goes out at least this often, so "seen 20s ago" stays current
// and proxies keep the stream open.
const heartbeat = 10_000
// What one snapshot carries at most.
const maxPeople = 50
const maxPings = 64

export interface Seen {
  readonly country: string | null
  readonly path: string
  readonly browser: string | null
  readonly os: string | null
  readonly device: string | null
  readonly userId: string | null
}

// Mutable on purpose: an event updates its visitor in place.
interface Presence {
  readonly id: string
  country: string | null
  path: string
  browser: string | null
  os: string | null
  device: string | null
  userId: string | null
  readonly since: number
  seen: number
}

interface SiteLive {
  readonly visitors: Map<string, Presence>
  readonly listeners: Set<(frame: string) => void>
  pings: Array<readonly [string, string]>
  dirty: boolean
  sentAt: number
}

export class Live extends Context.Service<Live, {
  // Notes an event from `visitor`, the hashed visitor id.
  readonly record: (siteId: string, visitor: string, seen: Seen, now: number) => void
  // Calls `send` with a JSON LiveSnapshot now and on every change, until the
  // returned function is called.
  readonly watch: (siteId: string, send: (frame: string) => void) => () => void
  // How many visitors were active in the last few minutes.
  readonly count: (siteId: string, now: number) => number
}>()("smolstat/Live") {
  static readonly layer = Layer.effect(
    Live,
    Effect.gen(function* () {
      const sites = new Map<string, SiteLive>()

      const siteOf = (siteId: string) => {
        let site = sites.get(siteId)
        if (site === undefined) {
          site = { visitors: new Map(), listeners: new Set(), pings: [], dirty: false, sentAt: 0 }
          sites.set(siteId, site)
        }
        return site
      }

      const record = (siteId: string, visitor: string, seen: Seen, now: number) => {
        const site = siteOf(siteId)
        const known = site.visitors.get(visitor)
        if (known === undefined) {
          site.visitors.set(visitor, { id: visitor.slice(0, 8), ...seen, since: now, seen: now })
        } else {
          known.country = seen.country
          known.path = seen.path
          known.browser = seen.browser
          known.os = seen.os
          known.device = seen.device
          known.userId = seen.userId ?? known.userId
          known.seen = now
        }
        if (site.listeners.size === 0) return
        site.dirty = true
        if (site.pings.length < maxPings) site.pings.push([seen.country ?? "", seen.path])
      }

      const prune = (site: SiteLive, now: number) => {
        let removed = false
        for (const [key, presence] of site.visitors) {
          if (now - presence.seen > liveWindow) {
            site.visitors.delete(key)
            removed = true
          }
        }
        return removed
      }

      const snapshot = (site: SiteLive, now: number, pings: LiveSnapshot["pings"]): LiveSnapshot => {
        const perCountry = new Map<string, number>()
        for (const presence of site.visitors.values()) {
          const code = presence.country ?? ""
          perCountry.set(code, (perCountry.get(code) ?? 0) + 1)
        }
        const people: Array<LiveVisitor> = [...site.visitors.values()]
          .sort((a, b) => b.seen - a.seen)
          .slice(0, maxPeople)
          .map((p) => ({ ...p }))
        return {
          now,
          visitors: site.visitors.size,
          countries: [...perCountry].sort((a, b) => b[1] - a[1]),
          people,
          pings
        }
      }

      const publish = (site: SiteLive, now: number) => {
        site.dirty = false
        site.sentAt = now
        const frame = JSON.stringify(snapshot(site, now, site.pings))
        site.pings = []
        for (const send of site.listeners) send(frame)
      }

      yield* Effect.sync(() => {
        const now = Date.now()
        for (const [siteId, site] of sites) {
          const removed = prune(site, now)
          if (site.listeners.size > 0) {
            if (site.dirty || removed || now - site.sentAt >= heartbeat) publish(site, now)
          } else if (site.visitors.size === 0) {
            sites.delete(siteId)
          }
        }
      }).pipe(Effect.repeat(Schedule.spaced(tick)), Effect.forkScoped)

      const watch = (siteId: string, send: (frame: string) => void) => {
        const site = siteOf(siteId)
        const now = Date.now()
        prune(site, now)
        site.listeners.add(send)
        // The new watcher starts from the full picture, without old pings.
        send(JSON.stringify(snapshot(site, now, [])))
        return () => {
          site.listeners.delete(send)
        }
      }

      const count = (siteId: string, now: number) => {
        const site = sites.get(siteId)
        if (site === undefined) return 0
        let n = 0
        for (const presence of site.visitors.values()) if (now - presence.seen <= liveWindow) n++
        return n
      }

      return Live.of({ record, watch, count })
    })
  )
}
