// A time range, as it sits in the URL and the API, and the window it covers.
//
//   30m 1h 24h                      rolling, ending now
//   today yesterday                 calendar days
//   7d 30d 90d …                    the last N days, today included (1 to 3650)
//   3mo 6mo 12mo                    the last N months, today included
//   mtd lastmonth ytd lastyear      calendar months and years
//   2026-12-01~2026-12-14           custom, both days included
//
// Days, months and years are UTC, like the daily rollups.
import { Schema } from "effect"

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour

export const maxDays = 3650

export const presets = [
  "30m",
  "1h",
  "24h",
  "today",
  "yesterday",
  "7d",
  "30d",
  "3mo",
  "6mo",
  "12mo",
  "mtd",
  "lastmonth",
  "ytd",
  "lastyear"
] as const

const daysPattern = /^([1-9]\d{0,3})d$/
const monthsPattern = /^(3|6|12)mo$/
const customPattern = /^(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})$/

// Midnight UTC of a YYYY-MM-DD day, or undefined for a day that doesn't exist.
export const parseDay = (text: string) => {
  const ts = Date.parse(`${text}T00:00:00Z`)
  return Number.isNaN(ts) || new Date(ts).toISOString().slice(0, 10) !== text ? undefined : ts
}

export const dayKey = (ts: number) => new Date(ts).toISOString().slice(0, 10)

export const customRange = (from: number, to: number) => `${dayKey(Math.min(from, to))}~${dayKey(Math.max(from, to))}`

const customDays = (range: string) => {
  const match = customPattern.exec(range)
  if (match === null) return undefined
  const from = parseDay(match[1] ?? "")
  const to = parseDay(match[2] ?? "")
  return from === undefined || to === undefined || to < from || (to - from) / day >= maxDays ? undefined : { from, to }
}

const lastDays = (range: string) => {
  const match = daysPattern.exec(range)
  const n = match === null ? undefined : Number(match[1])
  return n === undefined || n > maxDays ? undefined : n
}

const presetSet = new Set<string>(presets)

export const isRange = (range: string) => presetSet.has(range) || lastDays(range) !== undefined || customDays(range) !== undefined

const rangeFormat =
  "30m, 1h, 24h, today, yesterday, Nd for the last N days with today included (7d, 30d, 90d…), 3mo, 6mo, 12mo, mtd (month to date), lastmonth, ytd (year to date), lastyear, or a custom YYYY-MM-DD~YYYY-MM-DD with a tilde and both days included. Days are UTC."

// The description goes on the string before the check: Effect drops one added
// after it, so MCP clients saw a bare string and had to guess the format.
export const Range = Schema.String.annotate({ description: `Time window: ${rangeFormat}` }).check(
  Schema.makeFilter((range: string) => isRange(range) || `Expected a range: ${rangeFormat}`)
)
export type Range = typeof Range.Type

export interface Step {
  readonly unit: "minute" | "hour" | "day"
  readonly ms: number
  // strftime format of a bucket, and the same key from a Date
  readonly format: string
  readonly key: (d: Date) => string
}

const steps = {
  minute: { unit: "minute", ms: minute, format: "%Y-%m-%dT%H:%M", key: (d) => d.toISOString().slice(0, 16) },
  hour: { unit: "hour", ms: hour, format: "%Y-%m-%dT%H:00", key: (d) => `${d.toISOString().slice(0, 13)}:00` },
  day: { unit: "day", ms: day, format: "%Y-%m-%d", key: (d) => d.toISOString().slice(0, 10) }
} satisfies Record<Step["unit"], Step>

// Buckets small enough to show a shape, few enough to draw.
const stepFor = (span: number) => (span <= 2 * hour ? steps.minute : span <= 2 * day ? steps.hour : steps.day)

export interface Window {
  // [since, until), in ms
  readonly since: number
  readonly until: number
  readonly step: Step
  // The span the change captions compare with.
  readonly previous: { readonly since: number; readonly until: number }
}

// Whole buckets ending with the current one, and the same span before.
const rolling = (span: number, now: number): Window => {
  const step = stepFor(span)
  const since = Math.floor((now - span) / step.ms) * step.ms + step.ms
  return { since, until: now + 1, step, previous: { since: since - span, until: since } }
}

// From `since` to now, compared with the same stretch of the period before.
const toDate = (since: number, before: number, now: number, period: number): Window => ({
  since,
  until: now + 1,
  step: stepFor(period),
  previous: { since: before, until: Math.min(before + (now + 1 - since), since) }
})

const whole = (since: number, until: number, before: number): Window => ({
  since,
  until,
  step: stepFor(until - since),
  previous: { since: before, until: since }
})

// The window a range covers at `now`. A range that doesn't parse is 7 days.
export const resolve = (range: Range, now = Date.now()): Window => {
  const today = Math.floor(now / day) * day
  const date = new Date(today)
  const y = date.getUTCFullYear()
  const m = date.getUTCMonth()
  const d = date.getUTCDate()
  switch (range) {
    case "30m":
      return rolling(30 * minute, now)
    case "1h":
      return rolling(hour, now)
    case "24h":
      return rolling(day, now)
    case "today":
      return toDate(today, today - day, now, day)
    case "yesterday":
      return whole(today - day, today, today - 2 * day)
    case "mtd":
      return toDate(Date.UTC(y, m, 1), Date.UTC(y, m - 1, 1), now, 31 * day)
    case "lastmonth":
      return whole(Date.UTC(y, m - 1, 1), Date.UTC(y, m, 1), Date.UTC(y, m - 2, 1))
    case "ytd":
      return toDate(Date.UTC(y, 0, 1), Date.UTC(y - 1, 0, 1), now, 365 * day)
    case "lastyear":
      return whole(Date.UTC(y - 1, 0, 1), Date.UTC(y, 0, 1), Date.UTC(y - 2, 0, 1))
  }
  const months = monthsPattern.exec(range)
  if (months !== null) {
    const n = Number(months[1])
    const since = Date.UTC(y, m - n, d + 1)
    return { since, until: now + 1, step: steps.day, previous: { since: Date.UTC(y, m - 2 * n, d + 1), until: since } }
  }
  const custom = customDays(range)
  if (custom !== undefined) {
    const end = custom.to + day
    const until = Math.max(custom.from, Math.min(end, now + 1))
    return { since: custom.from, until, step: stepFor(end - custom.from), previous: { since: 2 * custom.from - end, until: custom.from } }
  }
  return rolling((lastDays(range) ?? 7) * day, now)
}

// Every bucket of a window, oldest first.
export const bucketsOf = (window: Window) => {
  const keys: Array<string> = []
  for (let ts = window.since; ts < window.until; ts += window.step.ms) keys.push(window.step.key(new Date(ts)))
  return keys
}

export interface RangeLabel {
  // "Last 7 days", on the picker
  readonly label: string
  // "over the last 7 days", after "Visitors for acme.com"
  readonly over: string
  // "the previous 7 days", what the change captions compare with
  readonly previous: string
}

const shortDate = (ts: number, year: boolean) =>
  new Date(ts).toLocaleDateString("en", { month: "short", day: "numeric", year: year ? "numeric" : undefined, timeZone: "UTC" })

const labels = {
  "30m": { label: "Last 30 min", over: "over the last 30 minutes", previous: "the 30 minutes before" },
  "1h": { label: "Last hour", over: "over the last hour", previous: "the hour before" },
  "24h": { label: "Last 24 hours", over: "over the last 24 hours", previous: "the 24 hours before" },
  today: { label: "Today", over: "today", previous: "yesterday" },
  yesterday: { label: "Yesterday", over: "yesterday", previous: "the day before" },
  "7d": { label: "Last 7 days", over: "over the last 7 days", previous: "the 7 days before" },
  "30d": { label: "Last 30 days", over: "over the last 30 days", previous: "the 30 days before" },
  "3mo": { label: "Last 3 months", over: "over the last 3 months", previous: "the 3 months before" },
  "6mo": { label: "Last 6 months", over: "over the last 6 months", previous: "the 6 months before" },
  "12mo": { label: "Last 12 months", over: "over the last 12 months", previous: "the 12 months before" },
  mtd: { label: "Month to date", over: "this month so far", previous: "the same days last month" },
  lastmonth: { label: "Last month", over: "last month", previous: "the month before" },
  ytd: { label: "Year to date", over: "this year so far", previous: "the same days last year" },
  lastyear: { label: "Last year", over: "last year", previous: "the year before" }
} satisfies Record<(typeof presets)[number], RangeLabel>

const presetLabels = new Map<string, RangeLabel>(Object.entries(labels))

export const describe = (range: Range): RangeLabel => {
  const preset = presetLabels.get(range)
  if (preset !== undefined) return preset
  const custom = customDays(range)
  if (custom !== undefined) {
    const days = (custom.to - custom.from) / day + 1
    const thisYear = new Date().getUTCFullYear()
    const year = new Date(custom.to).getUTCFullYear() !== thisYear || new Date(custom.from).getUTCFullYear() !== thisYear
    const label = days === 1 ? shortDate(custom.from, year) : `${shortDate(custom.from, year)} – ${shortDate(custom.to, year)}`
    return {
      label,
      over: days === 1 ? `on ${label}` : `from ${shortDate(custom.from, year)} to ${shortDate(custom.to, year)}`,
      previous: days === 1 ? "the day before" : `the ${days} days before`
    }
  }
  const n = lastDays(range) ?? 7
  return n === 1
    ? { label: "Last day", over: "over the last day", previous: "the day before" }
    : { label: `Last ${n} days`, over: `over the last ${n} days`, previous: `the ${n} days before` }
}
