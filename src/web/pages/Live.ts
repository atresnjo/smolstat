import { Component, Mount, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type LiveSnapshot, type LiveVisitor } from "../../shared/Api.ts"
import { createGlobe } from "../Globe.ts"
import { WatchLive } from "../queries.ts"
import { countryName, EmptyNote, flag, formatCount, formatDuration, Icon, Panel } from "../ui.ts"

const CountryCount = Schema.Tuple([Schema.String, Schema.Number])
const Ping = Schema.Tuple([Schema.String, Schema.String])

// Hands the host element to the WebGL globe and feeds it each snapshot. The
// globe draws itself between snapshots, so a frame never goes through the
// view. It ends only where WebGL isn't available.
export const DrawGlobe = Mount.make(
  "DrawGlobe",
  {
    args: {
      countries: Schema.Array(CountryCount),
      pings: Schema.Array(Ping),
      // the snapshot's time, so a repeat of the same pings is a new batch
      at: Schema.Number
    }
  },
  (host: HTMLDivElement, _args, changes) =>
    Effect.acquireRelease(Effect.sync(() => createGlobe(host)), (globe) => Effect.sync(() => globe?.destroy())).pipe(
      Effect.flatMap((globe) =>
        globe === undefined
          ? Effect.succeed({ supported: false })
          : Stream.runForEach(changes, (data) => Effect.sync(() => globe.update(data))).pipe(Effect.as({ supported: true }))
      )
    )
)

export const LiveMessage = UiSchema.TaggedEnum({
  CompletedDrawGlobe: { supported: Schema.Boolean }
})
type LiveMessage = typeof LiveMessage.Type

const LiveDef = Html.component({
  name: "Live",
  props: Schema.Struct({ site: Schema.String, domain: Schema.String }),
  model: Schema.Struct({ webgl: Schema.Boolean }),
  message: LiveMessage,
  queries: {
    live: { query: WatchLive, args: ({ props }) => ({ site: props.site }) }
  }
})

type H = Html.H<LiveMessage>

const emptySnapshot: LiveSnapshot = { now: 0, visitors: 0, countries: [], people: [], pings: [] }

const ago = (ms: number) => (ms < 5_000 ? "now" : `${formatDuration(ms / 1000)} ago`)

const LiveBadge = (h: H, connected: boolean) =>
  h.span.class("inline-flex items-center gap-2 font-medium", connected ? "text-good" : "text-ink-3").children(
    h.span.class("relative flex size-2").children(
      connected && h.span.class("absolute inline-flex size-full animate-ping rounded-full bg-good opacity-60 motion-reduce:hidden"),
      h.span.class("relative inline-flex size-2 rounded-full", connected ? "bg-good" : "bg-ink-3")
    ),
    connected ? "Live" : "Connecting…"
  )

const GlobePanel = (h: H, snapshot: LiveSnapshot, connected: boolean, webgl: boolean, domain: string) =>
  Panel(h, {
    icon: "globe",
    title: "Right now",
    aside: LiveBadge(h, connected),
    bodyClass: "relative overflow-hidden p-0"
  }).children(
    h.div.class("pointer-events-none absolute top-5 left-5 z-10 grid gap-0.5").children(
      h.strong.class("text-[38px] leading-none font-semibold tracking-tight tabular-nums").children(formatCount(snapshot.visitors)),
      h.span.class("text-sm text-ink-2").children(`${snapshot.visitors === 1 ? "visitor" : "visitors"} on ${domain}`)
    ),
    h.div.class("relative mx-auto aspect-square w-full max-w-[640px]").children(
      // The sphere behind the dots; the globe's radius is 90% of half the box.
      h.div.class(
        "absolute inset-[5%] rounded-full border border-line bg-[radial-gradient(circle_at_35%_30%,var(--color-surface),var(--color-frame)_70%)] shadow-[inset_0_-24px_60px_-30px_rgb(0_0_0/0.18)]"
      ),
      webgl
        ? h.div
          .class("absolute inset-0")
          .attr("role", "img")
          .attr("aria-label", `A globe with the ${snapshot.countries.length} countries visitors are in right now`)
          .onMount(
            DrawGlobe({ countries: snapshot.countries, pings: snapshot.pings, at: snapshot.now }).pipe(
              Mount.map(({ supported }) => supported ? Component.noop : LiveMessage.CompletedDrawGlobe({ supported }))
            )
          )
        : h.p.class("absolute inset-0 grid place-items-center text-sm text-ink-3").children("This browser can't draw the globe.")
    ),
    h.p.class("pointer-events-none absolute right-5 bottom-4 text-xs text-ink-3").children("Drag to turn")
  )

const CountryList = (h: H, snapshot: LiveSnapshot) => {
  if (snapshot.countries.length === 0) return EmptyNote(h, "Nobody yet")
  const max = Math.max(1, ...snapshot.countries.map(([, n]) => n))
  return h.ol.class("grid gap-[3px]").children(
    ...snapshot.countries.slice(0, 12).map(([code, visitors]) =>
      h.li.key(code || "unknown").class("relative flex justify-between gap-3 overflow-hidden rounded-[7px] px-2.5 py-[5px]").children(
        h.span.class("absolute inset-y-0 left-0 rounded-[7px] bg-mark-soft transition-[width] duration-500").style({ width: `${(visitors / max) * 100}%` }),
        h.span.class("relative min-w-0 truncate").children(code === "" ? "🌐  Unknown" : `${flag(code)}  ${countryName(code)}`),
        h.span.class("relative tabular-nums").children(formatCount(visitors))
      )
    )
  )
}

const VisitorRow = (h: H, visitor: LiveVisitor, now: number) => {
  const tech = [visitor.browser, visitor.os].filter((part) => part !== null).join(" · ")
  return h.li.key(visitor.id).class("flex items-center gap-3 px-4 py-2.5").children(
    h.span
      .class("grid size-9 shrink-0 place-items-center rounded-full bg-frame text-xl leading-none")
      .attr("title", visitor.country === null ? "Unknown country" : countryName(visitor.country))
      .children(visitor.country === null ? "🌐" : flag(visitor.country)),
    h.div.class("grid min-w-0 flex-1 gap-0.5").children(
      h.span.class("truncate font-mono text-[13px] text-ink").attr("title", visitor.path).children(visitor.path),
      h.span.class("flex min-w-0 items-center gap-1.5 text-xs text-ink-3").children(
        Icon(h, visitor.device === "Mobile" || visitor.device === "Tablet" ? "smartphone" : "monitor", "size-3.5"),
        h.span.class("truncate").children(
          visitor.userId === null
            ? [visitor.country === null ? "Unknown" : countryName(visitor.country), tech].filter((part) => part !== "").join(" · ")
            : visitor.userId
        )
      )
    ),
    h.div.class("grid shrink-0 justify-items-end gap-0.5 text-xs tabular-nums").children(
      h.span.class(now - visitor.seen < 5_000 ? "font-medium text-good" : "text-ink-2").children(ago(now - visitor.seen)),
      h.span.class("text-ink-3").children(
        visitor.seen - visitor.since < 1_000 ? "just arrived" : `for ${formatDuration((visitor.seen - visitor.since) / 1000)}`
      )
    )
  )
}

const VisitorList = (h: H, snapshot: LiveSnapshot, domain: string) =>
  snapshot.people.length === 0
    ? h.p.class("px-4 py-8 text-center text-ink-3").children(`Nobody is on ${domain} right now. Visitors show up here a second after a page loads.`)
    : h.ol.class("divide-y divide-line").children(...snapshot.people.map((visitor) => VisitorRow(h, visitor, snapshot.now)))

const LiveView = (h: H, snapshot: LiveSnapshot, connected: boolean, model: typeof LiveDef.model.Type, domain: string) =>
  h.div.class("grid items-start gap-[22px] lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]").children(
    GlobePanel(h, snapshot, connected, model.webgl, domain),
    h.div.class("grid min-w-0 gap-4").children(
      Panel(h, { icon: "compass", title: "Countries", aside: "Visitors", bodyClass: "p-2.5" }).children(CountryList(h, snapshot)),
      Panel(h, {
        icon: "users",
        title: "On the site",
        aside: snapshot.people.length < snapshot.visitors ? `Latest ${snapshot.people.length}` : "Last 5 minutes",
        bodyClass: "max-h-[540px] overflow-y-auto p-0"
      }).children(VisitorList(h, snapshot, domain))
    )
  )

export const LiveNoDeps = LiveDef.make({
  init: () => ({ webgl: true }),
  update: ($, message) =>
    LiveMessage.match(message, {
      CompletedDrawGlobe: ({ supported }) => $.evolve({ webgl: supported })
    }),
  view: (h, model) => {
    const snapshot = AsyncResult.value(h.queries.live)
    return LiveView(
      h,
      Option.getOrElse(snapshot, () => emptySnapshot),
      Option.isSome(snapshot) && !AsyncResult.isFailure(h.queries.live),
      model,
      h.props.domain
    )
  }
})

export const Live = LiveNoDeps.pipe(Component.provide(WatchLive.layer))
