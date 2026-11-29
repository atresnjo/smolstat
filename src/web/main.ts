import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer, Option, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { Tab } from "./App.ts"
import { Gate } from "./Gate.ts"

const root = document.getElementById("app")
if (root === null) throw new Error("Missing #app element")

const initialTab = Schema.decodeUnknownOption(Tab)(location.hash.slice(1)).pipe(Option.getOrElse(() => "overview" as const))

const Main = BrowserHost.mount(Gate, { initialTab }, root).pipe(
  Layer.provide(FetchHttpClient.layer)
)

Layer.launch(Main).pipe(Effect.runFork)
