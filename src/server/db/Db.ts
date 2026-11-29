import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { sql } from "drizzle-orm"
import * as Drizzle from "drizzle-orm/effect-sqlite-bun"
import { migrate } from "drizzle-orm/sqlite-core/effect/session"
import { Config, Context, Effect, Layer } from "effect"
import { migrations } from "./migrations.gen.ts"

const makeDb = Effect.gen(function* () {
  const db = yield* Drizzle.makeWithDefaults()
  // SQLite's page cache: 512 KB in place of the default 2 MB. The operating
  // system caches the file as well, so the smaller one costs only the two
  // slowest event filters (property and path, which scan the range) about 15%.
  yield* db.run(sql`pragma cache_size = -512`)
  yield* migrate(migrations, db._.session)
  return db
})

export class Db extends Context.Service<Db, Effect.Success<typeof makeDb>>()(
  "smolstat/Db"
) {
  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const filename = yield* Config.String("DATABASE_PATH").pipe(
        Config.withDefault("./data/smolstat.db")
      )
      yield* Effect.sync(() => mkdirSync(dirname(filename), { recursive: true }))
      return Layer.effect(Db, makeDb).pipe(
        Layer.provide(SqliteClient.layer({ filename }))
      )
    })
  )
}
