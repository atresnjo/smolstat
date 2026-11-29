import { existsSync } from "node:fs"
import { Config, Context, Effect, Layer } from "effect"
import { type CountryResponse, Reader } from "mmdb-lib"

// Country lookup from a local MaxMind-format database, by default DB-IP's
// free "IP to Country Lite" (CC BY 4.0, https://db-ip.com). The file is
// memory-mapped, so it costs page cache rather than heap.
export class GeoIp extends Context.Service<GeoIp, {
  readonly country: (ip: string) => string | undefined
}>()("smolstat/GeoIp") {
  static readonly layer = Layer.effect(
    GeoIp,
    Effect.gen(function* () {
      const path = yield* Config.String("GEOIP_PATH").pipe(
        Config.withDefault("./data/dbip-country-lite.mmdb")
      )
      if (!existsSync(path)) {
        yield* Effect.logWarning(
          `No GeoIP database at ${path}: countries come only from CDN headers. Run \`bun run geoip\` to download one.`
        )
        return GeoIp.of({ country: () => undefined })
      }
      const bytes = Bun.mmap(path, { shared: true })
      const reader = new Reader<CountryResponse>(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
      yield* Effect.logInfo(`GeoIP: ${reader.metadata.databaseType} from ${path}`)
      return GeoIp.of({
        country: (ip) => {
          try {
            return reader.get(ip)?.country?.iso_code
          } catch {
            return undefined
          }
        }
      })
    })
  )
}
