import { Router } from "@effect/ui"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Gate } from "./Gate.ts"
import { DashboardRoute } from "./routes.ts"

const root = document.getElementById("app")
if (root === null) throw new Error("Missing #app element")

// The view, the site and every choice in it are in the URL (routes.ts).
const Main = BrowserHost.mount(Gate, Router.props(DashboardRoute), root).pipe(
  Layer.provide([BrowserRouter.layer({ routes: DashboardRoute }), FetchHttpClient.layer])
)

Layer.launch(Main).pipe(Effect.runFork)
