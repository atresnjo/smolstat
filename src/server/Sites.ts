import { asc, eq } from "drizzle-orm"
import { Context, Effect, Layer, Ref } from "effect"
import { type Site, SiteExists, SiteNotFound } from "../shared/Api.ts"
import { Db } from "./db/Db.ts"
import { events, payments, profiles, rollups, sessions, sites } from "./db/schema.ts"

export class Sites extends Context.Service<Sites, {
  readonly list: Effect.Effect<ReadonlyArray<Site>>
  readonly create: (site: Site) => Effect.Effect<Site, SiteExists>
  readonly update: (id: string, domain: string) => Effect.Effect<Site, SiteNotFound>
  // Deletes the site and everything recorded for it, payments included.
  readonly remove: (id: string) => Effect.Effect<void, SiteNotFound>
  // Synchronous lookup for the ingest hot path.
  readonly lookup: (id: string) => Effect.Effect<Site | undefined>
}>()("smolstat/Sites") {
  static readonly layer = Layer.effect(
    Sites,
    Effect.gen(function* () {
      const db = yield* Db

      const load = db
        .select({ id: sites.id, domain: sites.domain })
        .from(sites)
        .orderBy(asc(sites.id))
        .pipe(Effect.orDie)

      const cache = yield* Ref.make<ReadonlyMap<string, Site>>(
        new Map((yield* load).map((site) => [site.id, site]))
      )

      const list = Ref.get(cache).pipe(Effect.map((map) => Array.from(map.values())))

      const create = Effect.fn("Sites.create")(function* (site: Site) {
        const existing = yield* Ref.get(cache)
        if (existing.has(site.id)) {
          return yield* new SiteExists({ id: site.id })
        }
        const domain = normalizeDomain(site.domain)
        yield* db
          .insert(sites)
          .values({ id: site.id, domain, createdAt: Date.now() })
          .pipe(Effect.orDie)
        const created = { id: site.id, domain }
        yield* Ref.update(cache, (map) => new Map(map).set(site.id, created))
        return created
      })

      const update = Effect.fn("Sites.update")(function* (id: string, domain: string) {
        if (!(yield* Ref.get(cache)).has(id)) {
          return yield* new SiteNotFound({ id })
        }
        const updated = { id, domain: normalizeDomain(domain) }
        yield* db.update(sites).set({ domain: updated.domain }).where(eq(sites.id, id)).pipe(Effect.orDie)
        yield* Ref.update(cache, (map) => new Map(map).set(id, updated))
        return updated
      })

      const remove = Effect.fn("Sites.remove")(function* (id: string) {
        if (!(yield* Ref.get(cache)).has(id)) {
          return yield* new SiteNotFound({ id })
        }
        // Out of the cache first, so ingest stops taking its events.
        yield* Ref.update(cache, (map) => {
          const next = new Map(map)
          next.delete(id)
          return next
        })
        yield* db.transaction((tx) =>
          Effect.gen(function* () {
            yield* tx.delete(events).where(eq(events.siteId, id))
            yield* tx.delete(sessions).where(eq(sessions.siteId, id))
            yield* tx.delete(rollups).where(eq(rollups.siteId, id))
            yield* tx.delete(profiles).where(eq(profiles.siteId, id))
            yield* tx.delete(payments).where(eq(payments.siteId, id))
            yield* tx.delete(sites).where(eq(sites.id, id))
          })
        ).pipe(Effect.orDie)
      })

      const lookup = (id: string) => Ref.get(cache).pipe(Effect.map((map) => map.get(id)))

      return Sites.of({ list, create, update, remove, lookup })
    })
  )
}

// Accepts "https://www.example.com/" as well as "example.com".
const normalizeDomain = (input: string) =>
  input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/^www\./, "")
