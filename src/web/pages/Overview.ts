import { Component, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Match, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type Dimension, type Point, Range, type Row, type Stats } from "../../shared/Api.ts"
import { GetStats } from "../queries.ts"
import {
  countryName,
  EmptyNote,
  flag,
  formatCount,
  formatDuration,
  languageName,
  MiniTabs,
  Panel,
  rangeInfo
} from "../ui.ts"

const PagesTab = Schema.Literals(["pages", "entryPages", "exitPages"])
const SourcesTab = Schema.Literals(["referrers", "utmSources", "utmMediums", "utmCampaigns"])
const PlacesTab = Schema.Literals(["countries", "languages"])
const TechTab = Schema.Literals(["browsers", "os", "devices"])

export const OverviewMessage = UiSchema.TaggedEnum({
  PickedPagesTab: { tab: PagesTab },
  PickedSourcesTab: { tab: SourcesTab },
  PickedPlacesTab: { tab: PlacesTab },
  PickedTechTab: { tab: TechTab },
  ClickedEvent: { name: Schema.String }
})
type OverviewMessage = typeof OverviewMessage.Type

// Asks the app to open the events view filtered to one event.
export const OverviewEvents = UiSchema.TaggedEnum({
  RequestedEvent: { name: Schema.String }
})

const OverviewDef = Html.component({
  name: "Overview",
  props: Schema.Struct({ site: Schema.String, domain: Schema.String, range: Range }),
  model: Schema.Struct({
    pagesTab: PagesTab,
    sourcesTab: SourcesTab,
    placesTab: PlacesTab,
    techTab: TechTab
  }),
  message: OverviewMessage,
  events: OverviewEvents,
  queries: {
    stats: { query: GetStats, args: ({ props }) => ({ site: props.site, range: props.range }) }
  }
})

type H = Html.H<OverviewMessage>

// Change since the previous period of the same length.

type Direction = "up" | "down" | "flat"

interface Change {
  readonly short: string
  readonly direction: Direction
}

const percentChange = (current: number, previous: number): Change => {
  if (previous === 0) return current === 0 ? { short: "0%", direction: "flat" } : { short: "New", direction: "up" }
  const pct = Math.round(((current - previous) / previous) * 100)
  if (pct >= 1000) return { short: `${Math.round(current / previous)}×`, direction: "up" }
  return pct === 0
    ? { short: "0%", direction: "flat" }
    : { short: `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`, direction: pct > 0 ? "up" : "down" }
}

const changeCaption = (current: number, previous: number, range: Range, kind: "pct" | "pts" | "secs" = "pct") => {
  const span = rangeInfo(range).label
  if (kind === "pts") {
    const diff = current - previous
    return diff === 0 ? "No change" : `${diff > 0 ? "+" : "−"}${Math.abs(diff)} pts vs previous ${span}`
  }
  if (kind === "secs") {
    const diff = current - previous
    return diff === 0 ? "No change" : `${diff > 0 ? "+" : "−"}${formatDuration(Math.abs(diff))} vs previous ${span}`
  }
  const change = percentChange(current, previous)
  return change.direction === "flat"
    ? "No change"
    : change.short === "New"
    ? `None in the previous ${span}`
    : `${change.short} vs previous ${span}`
}

const bucketLabel = (bucket: string, range: Range) =>
  range === "24h"
    ? new Date(`${bucket}:00Z`).toLocaleTimeString("en", { hour: "numeric" })
    : new Date(`${bucket}T00:00:00Z`).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" })

const VisitorsChart = (h: H, series: ReadonlyArray<Point>, range: Range) => {
  const max = Math.max(1, ...series.map((point) => point.visitors))
  const ticks = [0, Math.floor(series.length / 2), series.length - 1]
  return h.div.children(
    h.div
      .class("relative flex h-40 items-end gap-[3px] bg-[linear-gradient(var(--color-grid)_1px,transparent_1px)] bg-size-[100%_25%]")
      .attr("role", "img")
      .attr("aria-label", `Unique visitors per ${rangeInfo(range).unit}, peak ${max}`)
      .children(
        ...series.map((point, index) =>
          h.div
            .key(point.bucket)
            .class(
              "group relative flex h-full flex-1 items-end justify-center",
              "after:pointer-events-none after:absolute after:bottom-[calc(100%+8px)] after:z-10 after:hidden after:rounded-md after:bg-ink after:px-2.5 after:py-1 after:text-xs after:whitespace-nowrap after:text-page after:content-[attr(data-tip)] hover:after:block",
              index === 0 ? "after:left-0" : index === series.length - 1 ? "after:right-0" : "after:left-1/2 after:-translate-x-1/2"
            )
            .attr("data-tip", `${bucketLabel(point.bucket, range)} · ${point.visitors} visitors · ${point.pageviews} pageviews`)
            .children(
              h.div
                .class(
                  "min-h-[3px] w-full max-w-9 rounded-t-[4px] rounded-b-[2px] transition-[filter] group-hover:brightness-110",
                  point.visitors === 0 ? "bg-mark-empty" : "bg-mark"
                )
                .style({ height: `${(point.visitors / max) * 100}%` })
            )
        )
      ),
    h.div.class("flex justify-between pt-2 text-xs text-ink-3").children(
      ...ticks.map((index) => {
        const point = series[index]
        return h.span.key(String(index)).children(point ? bucketLabel(point.bucket, range) : "")
      })
    )
  )
}

const HeroCard = (h: H, stats: Stats, range: Range) => {
  const info = rangeInfo(range)
  const change = percentChange(stats.totals.visitors, stats.previous.visitors)
  const peak = stats.series.reduce<Point | undefined>(
    (best, point) => (best === undefined || point.visitors > best.visitors ? point : best),
    undefined
  )
  const topSource = stats.breakdowns.referrers.find((row) => row.name !== "Direct / none")
  const pace = change.direction === "up"
    ? change.short === "New"
      ? "first visitors in a while"
      : change.short.endsWith("×")
      ? `${change.short} the ${info.label} before`
      : `up ${change.short.slice(1)} on the ${info.label} before`
    : change.direction === "down"
    ? `down ${change.short.slice(1)} on the ${info.label} before`
    : `level with the ${info.label} before`
  const tone = {
    up: { pill: "bg-good-soft text-good", text: "text-good" },
    down: { pill: "bg-bad-soft text-bad", text: "text-bad" },
    flat: { pill: "bg-flat-soft text-ink-2", text: "text-ink-3" }
  }[change.direction]

  const FootStat = (label: string, value: string) =>
    h.div.class("grid min-w-0 gap-1 border-line sm:border-l sm:px-5 sm:first:border-l-0 sm:first:pl-0").children(
      h.span.class("text-sm text-ink-2").children(label),
      h.strong.class("truncate text-[19px] font-semibold tabular-nums").children(value)
    )

  return Panel(h, {
    icon: "users",
    title: "Visitors",
    aside: h.span.class("hidden font-medium sm:inline", tone.text).children(pace),
    bodyClass: "grid gap-5 px-5 pt-5 pb-5"
  }).children(
    h.div.class("grid gap-1").children(
      h.div.class("flex flex-wrap items-center gap-3").children(
        h.strong.class("text-[38px] leading-none font-semibold tracking-tight tabular-nums").children(formatCount(stats.totals.visitors)),
        h.span.class("inline-flex h-[26px] items-center rounded-full px-2.5 text-[13px] font-semibold tabular-nums", tone.pill).children(change.short)
      ),
      h.span.class("text-sm text-ink-2").children("unique visitors")
    ),
    VisitorsChart(h, stats.series, range),
    h.div.class("grid gap-3 border-t border-line pt-4 sm:grid-cols-3 sm:gap-0").children(
      FootStat(
        `Busiest ${info.unit}`,
        peak && peak.visitors > 0 ? `${bucketLabel(peak.bucket, range)} · ${formatCount(peak.visitors)}` : "–"
      ),
      FootStat("Identified people", formatCount(stats.totals.people)),
      FootStat("Top source", topSource?.name ?? "Direct")
    )
  )
}

const Summary = (h: H, stats: Stats, range: Range, domain: string) => {
  const { totals, breakdowns } = stats
  const phrase = rangeInfo(range).phrase
  const topEvent = breakdowns.events[0]
  const topSource = breakdowns.referrers.find((row) => row.name !== "Direct / none")
  const topCountry = breakdowns.countries.find((row) => row.name !== "Unknown")
  const strong = (text: string) => h.strong.class("font-semibold text-ink").children(text)
  const sentence = totals.pageviews === 0 && totals.events === 0
    ? [`Nothing came in from ${domain} in ${phrase}. The info button in the top bar has the script to add.`]
    : [
      `${domain} had `,
      strong(`${formatCount(totals.visitors)} visitors`),
      " across ",
      strong(`${formatCount(totals.visits)} visits`),
      ` in ${phrase}, staying ${formatDuration(totals.duration)} on average.`,
      topEvent !== undefined && " ",
      topEvent !== undefined && strong(topEvent.name),
      topEvent !== undefined && ` was the top event, sent ${formatCount(topEvent.count)} times.`,
      topSource !== undefined && " Most referred visitors came from ",
      topSource !== undefined && strong(topSource.name),
      topSource !== undefined && (topCountry === undefined ? "." : ", and most visitors were in "),
      topCountry !== undefined && strong(countryName(topCountry.name)),
      topCountry !== undefined && "."
    ]
  return Panel(h, { icon: "sparkles", title: "In short" }).children(
    h.p.class("text-[17px] leading-relaxed text-ink-2").children(...sentence)
  )
}

const StatTile = (h: H, icon: string, title: string, value: string, caption: string) =>
  Panel(h, { icon, title, bodyClass: "grid gap-1 px-5 py-4" }).children(
    h.strong.class("text-[30px] leading-tight font-semibold tracking-tight tabular-nums").children(value),
    h.span.class("text-sm text-ink-2").children(caption)
  )

const RowList = (h: H, rows: ReadonlyArray<Row>, label: (row: Row) => ReadonlyArray<string>, onPick?: (row: Row) => OverviewMessage) => {
  if (rows.length === 0) return EmptyNote(h, "Nothing yet")
  const max = Math.max(1, ...rows.map((row) => row.visitors))
  return h.ol.class("grid gap-[3px]").children(
    ...rows.map((row) => {
      const item = h.li
        .key(row.name)
        .class(
          "relative flex justify-between gap-3 overflow-hidden rounded-[7px] px-2.5 py-[5px]",
          onPick !== undefined && "cursor-pointer hover:bg-frame"
        )
        .attr("title", `${row.visitors.toLocaleString("en")} visitors · ${row.count.toLocaleString("en")} total`)
      return (onPick === undefined ? item : item.on("click", onPick(row))).children(
        h.span.class("absolute inset-y-0 left-0 rounded-[7px] bg-mark-soft").style({ width: `${(row.visitors / max) * 100}%` }),
        h.span.class("relative min-w-0 truncate").children(...label(row)),
        h.span.class("relative tabular-nums").children(formatCount(row.visitors))
      )
    })
  )
}

const plain = (row: Row) => [row.name]

const BreakdownPanel = <T extends string>(
  h: H,
  options: {
    readonly icon: string
    readonly title: string
    readonly tabs: ReadonlyArray<readonly [T, string]>
    readonly active: T
    readonly onTab: (tab: T) => OverviewMessage
    readonly rows: ReadonlyArray<Row>
    readonly label?: (row: Row) => ReadonlyArray<string>
    readonly frameClass?: string
  }
) =>
  Panel(h, {
    icon: options.icon,
    title: options.title,
    aside: options.tabs.length > 1
      ? MiniTabs(h, options.title, `${options.title} breakdown`, options.tabs, options.active, options.onTab)
      : "Visitors",
    frameClass: options.frameClass,
    bodyClass: "p-2.5"
  }).children(RowList(h, options.rows, options.label ?? plain))

const pagesTabs: ReadonlyArray<readonly [typeof PagesTab.Type, string]> = [["pages", "Top"], ["entryPages", "Entry"], ["exitPages", "Exit"]]
const sourcesTabs: ReadonlyArray<readonly [typeof SourcesTab.Type, string]> = [
  ["referrers", "Referrers"],
  ["utmSources", "Source"],
  ["utmMediums", "Medium"],
  ["utmCampaigns", "Campaign"]
]
const placesTabs: ReadonlyArray<readonly [typeof PlacesTab.Type, string]> = [["countries", "Countries"], ["languages", "Languages"]]
const techTabs: ReadonlyArray<readonly [typeof TechTab.Type, string]> = [["browsers", "Browsers"], ["os", "OS"], ["devices", "Devices"]]

const StatsView = (h: H, stats: Stats, model: typeof OverviewDef.model.Type, props: typeof OverviewDef.props.Type) => {
  const { totals, previous, breakdowns } = stats
  const list = (dimension: Dimension) => breakdowns[dimension]
  return h.div.class("grid gap-[22px]").children(
    HeroCard(h, stats, props.range),
    Summary(h, stats, props.range, props.domain),
    h.div.class("grid grid-cols-2 gap-4 lg:grid-cols-4").children(
      StatTile(h, "eye", "Pageviews", formatCount(totals.pageviews), changeCaption(totals.pageviews, previous.pageviews, props.range)),
      StatTile(h, "clock", "Visit length", formatDuration(totals.duration), changeCaption(totals.duration, previous.duration, props.range, "secs")),
      StatTile(h, "log-out", "Bounce rate", `${totals.bounceRate}%`, changeCaption(totals.bounceRate, previous.bounceRate, props.range, "pts")),
      StatTile(h, "zap", "Custom events", formatCount(totals.events), changeCaption(totals.events, previous.events, props.range))
    ),
    h.div.class("grid gap-4 lg:grid-cols-2").children(
      Panel(h, { icon: "zap", title: "Events", aside: "Visitors", bodyClass: "p-2.5" }).children(
        RowList(h, list("events"), plain, (row) => OverviewMessage.ClickedEvent({ name: row.name }))
      ),
      BreakdownPanel(h, {
        icon: "file",
        title: "Pages",
        tabs: pagesTabs,
        active: model.pagesTab,
        onTab: (tab) => OverviewMessage.PickedPagesTab({ tab }),
        rows: list(model.pagesTab)
      }),
      BreakdownPanel(h, {
        icon: "link",
        title: "Sources",
        tabs: sourcesTabs,
        active: model.sourcesTab,
        onTab: (tab) => OverviewMessage.PickedSourcesTab({ tab }),
        rows: list(model.sourcesTab)
      }),
      BreakdownPanel(h, {
        icon: "globe",
        title: "Locations",
        tabs: placesTabs,
        active: model.placesTab,
        onTab: (tab) => OverviewMessage.PickedPlacesTab({ tab }),
        rows: list(model.placesTab),
        label: (row) =>
          model.placesTab === "countries"
            ? row.name === "Unknown" ? ["🌐  Unknown"] : [`${flag(row.name)}  ${countryName(row.name)}`]
            : [languageName(row.name)]
      }),
      BreakdownPanel(h, {
        icon: "monitor",
        title: "Devices",
        tabs: techTabs,
        active: model.techTab,
        onTab: (tab) => OverviewMessage.PickedTechTab({ tab }),
        rows: list(model.techTab),
        // The fifth panel: it takes the whole last row.
        frameClass: "lg:col-span-2"
      })
    )
  )
}

export const OverviewNoDeps = OverviewDef.make({
  init: () => ({ pagesTab: "pages", sourcesTab: "referrers", placesTab: "countries", techTab: "browsers" }),
  update: ($, message) =>
    Match.valueTags(message, {
      PickedPagesTab: ({ tab }) => $.evolve({ pagesTab: tab }),
      PickedSourcesTab: ({ tab }) => $.evolve({ sourcesTab: tab }),
      PickedPlacesTab: ({ tab }) => $.evolve({ placesTab: tab }),
      PickedTechTab: ({ tab }) => $.evolve({ techTab: tab }),
      ClickedEvent: ({ name }) => $.emit(OverviewEvents.RequestedEvent({ name }))
    }),
  view: (h, model) =>
    AsyncResult.match(h.queries.stats, {
      onInitial: () =>
        Option.match(h.previous.stats, {
          onNone: () => h.p.class("text-ink-2").children("Loading stats…"),
          onSome: (stats) => StatsView(h, stats, model, h.props)
        }),
      onFailure: () => h.p.class("text-bad").children("Couldn't load stats for this site."),
      onSuccess: ({ value }) => StatsView(h, value, model, h.props)
    })
})

export const Overview = OverviewNoDeps.pipe(Component.provide(GetStats.layer))
