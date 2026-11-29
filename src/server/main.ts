import { BunHttpServer, BunRuntime } from "@effect/platform-bun"
import { Config, Layer } from "effect"
import { HttpRouter } from "effect/http"
import { Db } from "./db/Db.ts"
import { AppRoutes } from "./Http.ts"

const Server = BunHttpServer.layerConfig({
  port: Config.Port("PORT").pipe(Config.withDefault(3000)),
  hostname: Config.String("HOST").pipe(Config.withDefault("0.0.0.0"))
})

// No access log: an analytics endpoint takes every page view of every site,
// and a JSON line per hit costs memory and CPU for nothing.
const Main = HttpRouter.serve(AppRoutes, { disableLogger: true }).pipe(
  Layer.provide(Db.layer),
  Layer.provide(Server)
)

Layer.launch(Main).pipe(BunRuntime.runMain)
