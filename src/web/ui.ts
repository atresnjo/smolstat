// Stateless view pieces and formatting shared by the pages. They take the
// caller's `h`, so their handlers send the caller's messages.
import type { View } from "@effect/ui"
import { ToggleGroup } from "@effect/ui-kit"
import type { Html } from "@effect/ui/html"
import type { Money } from "../shared/Api.ts"
import { formatMoney } from "../shared/money.ts"
import { describe, type Range, type RangeLabel, resolve } from "../shared/range.ts"
import logo from "./favicon.svg"

type H<M> = Html.H<M>

// Formatting

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })
export const formatCount = (n: number) => (n < 10_000 ? n.toLocaleString("en") : compact.format(n))

export const formatDuration = (seconds: number) => {
  if (seconds < 1) return "0s"
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return m === 0 ? `${s}s` : m < 60 ? `${m}m ${s}s` : `${Math.floor(m / 60)}h ${m % 60}m`
}

const regions = new Intl.DisplayNames(["en"], { type: "region" })
const languages = new Intl.DisplayNames(["en"], { type: "language" })

export const countryName = (code: string) => {
  try {
    return regions.of(code) ?? code
  } catch {
    return code
  }
}

export const languageName = (tag: string) => {
  try {
    return languages.of(tag) ?? tag
  } catch {
    return tag
  }
}

// Two regional indicator letters render as the country's flag.
export const flag = (code: string) =>
  /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : "🏳️"

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" })

export const timeAgo = (ts: number, now = Date.now()) => {
  const seconds = Math.round((ts - now) / 1000)
  const abs = Math.abs(seconds)
  if (abs < 45) return "just now"
  if (abs < 3600) return relative.format(Math.round(seconds / 60), "minute")
  if (abs < 86400) return relative.format(Math.round(seconds / 3600), "hour")
  if (abs < 86400 * 30) return relative.format(Math.round(seconds / 86400), "day")
  return new Date(ts).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" })
}

export const fullTime = (ts: number) =>
  new Date(ts).toLocaleString("en", { dateStyle: "medium", timeStyle: "medium" })

// Revenue in its currencies, the most used first: "$1,240 + €90".
export const formatRevenue = (money: ReadonlyArray<Money>, compact = false) =>
  money.length === 0 ? "–" : money.map((m) => formatMoney(m.amount, m.currency, compact)).join(" + ")

// The amount in `currency`, 0 when there is none.
export const amountIn = (money: ReadonlyArray<Money>, currency: string) => money.find((m) => m.currency === currency)?.amount ?? 0

// Change since the previous period of the same length.

export type Direction = "up" | "down" | "flat"

export interface Change {
  readonly short: string
  readonly direction: Direction
}

export const percentChange = (current: number, previous: number): Change => {
  if (previous === 0) return current === 0 ? { short: "0%", direction: "flat" } : { short: "New", direction: "up" }
  const pct = Math.round(((current - previous) / previous) * 100)
  if (pct >= 1000) return { short: `${Math.round(current / previous)}×`, direction: "up" }
  return pct === 0
    ? { short: "0%", direction: "flat" }
    : { short: `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`, direction: pct > 0 ? "up" : "down" }
}

export const changeTone = {
  up: { pill: "bg-good-soft text-good", text: "text-good" },
  down: { pill: "bg-bad-soft text-bad", text: "text-bad" },
  flat: { pill: "bg-flat-soft text-ink-2", text: "text-ink-3" }
} as const

export interface RangeInfo extends RangeLabel {
  // the chart's bucket: minute, hour or day
  readonly unit: string
}

export const rangeInfo = (range: Range): RangeInfo => ({ ...describe(range), unit: resolve(range).step.unit })

// A chart bucket's name: "3 PM", "3:05 PM" or "Dec 16". Hours and minutes
// show in local time, days in UTC like the rollups.
export const bucketLabel = (bucket: string, unit: string) =>
  unit === "day"
    ? new Date(`${bucket}T00:00:00Z`).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" })
    : new Date(`${bucket}:00Z`).toLocaleTimeString("en", unit === "minute" ? { hour: "numeric", minute: "2-digit" } : { hour: "numeric" })

export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

// The gap between chart bars, smaller as they get more.
export const barGap = (count: number) => (count <= 48 ? "gap-[3px]" : count <= 120 ? "gap-px" : "gap-0")

// Class lists used in more than one place.

export const cls = {
  input:
    "h-10 min-w-0 rounded-[10px] border border-line bg-surface px-3 text-ink placeholder:text-ink-3 transition-colors hover:border-ink-3/60 focus:border-mark focus:outline-none",
  button:
    "inline-flex h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-line bg-surface px-3.5 text-ink transition-colors hover:border-ink-3/60 disabled:cursor-default disabled:opacity-60",
  primary:
    "inline-flex h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-ink bg-ink px-4 font-medium text-page transition-opacity hover:opacity-90 disabled:opacity-60",
  danger:
    "inline-flex h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-bad/40 bg-surface px-3.5 font-medium text-bad transition-colors hover:border-bad disabled:cursor-default disabled:opacity-50 disabled:hover:border-bad/40",
  segmentedGroup: "inline-flex gap-0.5 rounded-xl border border-line bg-frame p-[3px]",
  segment: (active: boolean) =>
    [
      "inline-flex h-[34px] cursor-pointer items-center gap-1.5 rounded-[9px] border px-3 text-[14px] transition-colors",
      active ? "border-line bg-surface font-medium text-ink shadow-card" : "border-transparent text-ink-2 hover:text-ink"
    ].join(" "),
  miniTab: (active: boolean) =>
    [
      "cursor-pointer rounded-md px-2 py-0.5 text-[13px] transition-colors",
      active ? "bg-surface text-ink shadow-card ring-1 ring-line" : "text-ink-3 hover:text-ink-2"
    ].join(" ")
}

export const Icon = <M>(h: H<M>, name: string, size = "size-4") =>
  h.span.class("icon", `i-${name}`, size).attr("aria-hidden", "true")

// The dither mark, also the favicon.
export const Logo = <M>(h: H<M>, size: string) => h.img.attr("src", logo).attr("alt", "").class("block", size)

export interface PanelOptions<M> {
  readonly icon: string
  readonly title: string
  // Right side of the header: a caption or controls such as tabs.
  readonly aside?: View.Input<M>
  readonly frameClass?: string | undefined
  readonly bodyClass?: string
}

const PanelHead = <M>(h: H<M>, options: PanelOptions<M>) =>
  h.header.class("flex min-h-11 items-center gap-2.5 px-3 py-2 text-ink-3").children(
    Icon(h, options.icon),
    h.h2.class("text-[15px] font-normal text-ink-2").children(options.title),
    options.aside !== undefined &&
      h.div.class("ml-auto flex items-center gap-1 text-[13px] text-ink-3").children(options.aside)
  )

// The dashboard's card: a gray frame with a labelled header around a white
// body. The caller's children land in the body.
export const Panel = <M>(h: H<M>, options: PanelOptions<M>) =>
  h.div
    .class("min-w-0 rounded-xl border border-line bg-surface shadow-card", options.bodyClass ?? "p-5")
    .forward((body) =>
      h.section
        .class("grid min-w-0 grid-rows-[auto_1fr] rounded-2xl border border-line bg-frame px-[5px] pb-[5px]", options.frameClass)
        .children(PanelHead(h, options), body)
    )

// A small segmented switch, such as a panel's breakdown picker. `key`
// names it among the caller's switches.
export const MiniTabs = <M, T extends string>(
  h: H<M>,
  key: string,
  label: string,
  tabs: ReadonlyArray<readonly [T, string]>,
  active: T,
  onPick: (tab: T) => M
) =>
  ToggleGroup(h, {
    key,
    props: { value: [active], items: tabs.map(([tab]) => ({ value: tab })) },
    // Pressing the pressed one asks for none; the choice stays.
    onEmit: ({ value }) => {
      const picked = tabs.find(([tab]) => tab === value[0])
      return picked === undefined ? undefined : onPick(picked[0])
    },
    view: (toggleGroup) =>
      toggleGroup.root(h.div.class("flex items-center gap-0.5 rounded-lg bg-flat-soft/70 p-0.5").attr("aria-label", label)).children(
        ...tabs.map(([tab, text]) =>
          toggleGroup.item({ element: h.button.attr("type", "button").class(cls.miniTab(tab === active)), value: tab }).children(text)
        )
      )
  })

export const EmptyNote = <M>(h: H<M>, text: string) =>
  h.p.class("px-2 py-6 text-center text-ink-3").children(text)
