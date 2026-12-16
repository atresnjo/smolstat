// The time window picker: a button that opens a list of ranges, each with a
// one-key shortcut, a "last N days" field and a custom range on a calendar.
// The shortcuts work on the page too, while no field has focus. It keeps
// what it shows; the caller owns the range and hears `Picked`.
import { UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Popover, RangeCalendar } from "@effect/ui-kit"
import { DateTime, Schema } from "effect"
import { customRange, dayKey, describe, maxDays, parseDay, Range } from "../shared/range.ts"
import { Icon } from "./ui.ts"

export const RangePickerEvents = UiSchema.TaggedEnum({
  Picked: { range: Range }
})

const Mode = Schema.Literals(["list", "custom"])

const Days = Schema.Struct({ start: Schema.DateTimeUtc, end: Schema.DateTimeUtc })

const RangePickerMessage = UiSchema.TaggedEnum({
  RequestedOpenPicker: {},
  RequestedClosePicker: {},
  PickedRange: { range: Range },
  UpdatedDays: { value: Schema.String },
  SubmittedDays: {},
  OpenedCustom: {},
  ClosedCustom: {},
  PickedCustomDays: { start: Schema.DateTimeUtc, end: Schema.DateTimeUtc },
  RequestedMonth: { month: Schema.DateTimeUtc },
  AppliedCustom: {}
})
type RangePickerMessage = typeof RangePickerMessage.Type

// The list, in groups. The key is the shortcut, shown in capitals.
const groups: ReadonlyArray<ReadonlyArray<readonly [Range, string]>> = [
  [["30m", "r"], ["1h", "h"], ["24h", "4"], ["today", "d"], ["yesterday", "e"]],
  [["7d", "w"], ["30d", "t"], ["3mo", "3"], ["6mo", "6"], ["12mo", "0"]],
  [["mtd", "m"], ["lastmonth", "p"]],
  [["ytd", "y"], ["lastyear", "u"]]
]
const customKey = "c"

const day = 86_400_000
const toUtc = (ts: number) => DateTime.makeUnsafe(ts)
const monthOf = (ts: number) => {
  const d = new Date(ts)
  return toUtc(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1))
}
const todayTs = () => Math.floor(Date.now() / day) * day

// The days of a custom range, for the calendar to start on.
const customDaysOf = (range: Range) => {
  const [from, to] = range.split("~")
  const start = from === undefined ? undefined : parseDay(from)
  const end = to === undefined ? undefined : parseDay(to)
  return start === undefined || end === undefined ? null : { start: toUtc(start), end: toUtc(end) }
}

const closed = { open: false, mode: "list" as const, days: "" }

type H = Html.H<RangePickerMessage>

const Kbd = (h: H, key: string) =>
  h.kbd.class("ml-auto font-mono text-[12.5px] text-ink-3 uppercase").children(key)

const Separator = (h: H, key: string) => h.div.key(key).class("my-1 h-px bg-line").attr("role", "separator")

const rowClass = (active: boolean) =>
  [
    "flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 text-left text-[14.5px] outline-none transition-colors hover:bg-frame focus-visible:bg-frame",
    active ? "font-medium text-ink" : "text-ink"
  ].join(" ")

const List = (h: H, range: Range, days: string) =>
  h.div.class("grid").children(
    ...groups.flatMap((group, index) => [
      index > 0 && Separator(h, `sep-${index}`),
      ...group.map(([value, key]) =>
        h.button
          .key(value)
          .attr("type", "button")
          .attr("aria-pressed", `${value === range}`)
          .class(rowClass(value === range))
          .on("click", RangePickerMessage.PickedRange({ range: value }))
          .children(
            h.span.class("flex w-3.5 justify-center text-mark").children(value === range && Icon(h, "check", "size-3.5")),
            describe(value).label,
            Kbd(h, key)
          )
      )
    ]),
    Separator(h, "sep-days"),
    h.form
      .class("flex h-11 items-center gap-3 px-2.5")
      .attr("aria-label", "Last days")
      .on("submit", RangePickerMessage.SubmittedDays())
      .children(
        h.span.class("w-3.5"),
        h.label.attr("for", "range-days").class("text-[14.5px] whitespace-nowrap").children("Last days"),
        h.input
          .attrs({
            id: "range-days",
            type: "number",
            min: "1",
            max: String(maxDays),
            inputmode: "numeric",
            placeholder: "X days",
            autocomplete: "off"
          })
          .class(
            "ml-auto h-8 w-24 min-w-0 rounded-lg border border-line bg-surface px-2.5 text-[14px] text-ink placeholder:text-ink-3 focus:border-mark focus:outline-none"
          )
          .value(days)
          .on("input", ({ value }) => RangePickerMessage.UpdatedDays({ value }))
      ),
    Separator(h, "sep-custom"),
    h.button
      .attr("type", "button")
      .class(rowClass(range.includes("~")))
      .on("click", RangePickerMessage.OpenedCustom())
      .children(
        h.span.class("flex w-3.5 justify-center text-mark").children(range.includes("~") && Icon(h, "check", "size-3.5")),
        "Custom range",
        Kbd(h, customKey)
      )
  )

const navButton =
  "grid size-8 cursor-pointer place-items-center rounded-lg text-ink-2 transition-colors hover:bg-frame hover:text-ink disabled:cursor-default disabled:opacity-40"

const Custom = (h: H, draft: typeof Days.Type | null, month: DateTime.Utc) => {
  const today = toUtc(todayTs())
  const span = draft === null
    ? "Pick the first and last day"
    : describe(customRange(draft.start.epochMilliseconds, draft.end.epochMilliseconds)).label
  return h.div.class("grid gap-2").children(
    RangeCalendar(h, {
      props: { value: draft, month, today, max: today, locale: "en-US", firstDayOfWeek: 1 },
      onEmit: {
        Picked: ({ start, end }) => RangePickerMessage.PickedCustomDays({ start, end }),
        RequestedMonth: ({ month }) => RangePickerMessage.RequestedMonth({ month })
      },
      view: (calendar) => {
        const [shown] = calendar.months
        return calendar.root(h.div.class("grid gap-2 px-1")).children(
          h.div.class("flex items-center gap-1").children(
            calendar.previous(h.button.attr("type", "button").class(navButton)).children(Icon(h, "chevron-left")),
            shown.heading(h.div.class("flex-1 text-center text-[14.5px] font-medium")).children(shown.title),
            calendar.next(h.button.attr("type", "button").class(navButton)).children(Icon(h, "chevron-right"))
          ),
          shown.grid(h.table.class("w-full border-collapse text-center")).children(
            h.thead(
              h.tr(
                ...calendar.weekdays.map((weekday, index) =>
                  calendar.weekday({ element: h.th, index }).class("pb-1 text-[12px] font-normal text-ink-3").children(weekday.short.slice(0, 2))
                )
              )
            ),
            h.tbody(
              ...shown.weeks.map((week) =>
                h.tr.key(dayKey(week[0]?.epochMilliseconds ?? 0)).children(
                  ...week.map((date) =>
                    shown.cell({ element: h.td, date }).class("p-0").children(
                      shown
                        .day({ element: h.button, date })
                        .attr("type", "button")
                        .class(
                          "my-px grid h-8 w-full cursor-pointer place-items-center text-[13.5px] tabular-nums outline-none transition-colors",
                          "hover:bg-frame focus-visible:ring-2 focus-visible:ring-mark/50",
                          "data-[outside-month]:text-ink-3/60 data-[today]:font-semibold",
                          "data-[disabled]:cursor-default data-[disabled]:text-ink-3/40 data-[disabled]:hover:bg-transparent",
                          "data-[in-range]:bg-mark-soft data-[in-range]:text-ink",
                          "data-[range-start]:rounded-l-lg data-[range-start]:bg-mark data-[range-start]:text-white",
                          "data-[range-end]:rounded-r-lg data-[range-end]:bg-mark data-[range-end]:text-white"
                        )
                        .children(String(DateTime.getPartUtc(date, "day")))
                    )
                  )
                )
              )
            )
          )
        )
      }
    }),
    h.div.class("flex items-center gap-2 border-t border-line px-1 pt-2").children(
      h.span.class("min-w-0 flex-1 truncate text-[13.5px] text-ink-2").children(span),
      h.button
        .attr("type", "button")
        .class(
          "inline-flex h-8 cursor-pointer items-center rounded-lg border border-ink bg-ink px-3 text-[13.5px] font-medium text-page transition-opacity hover:opacity-90 disabled:cursor-default disabled:opacity-50"
        )
        .disabled(draft === null)
        .on("click", RangePickerMessage.AppliedCustom())
        .children("Apply")
    )
  )
}

export const RangePicker = Html.component({
  name: "RangePicker",
  props: Schema.Struct({ range: Range }),
  model: Schema.Struct({
    open: Schema.Boolean,
    mode: Mode,
    // The "last N days" field, as typed.
    days: Schema.String,
    // The custom range on the calendar, before Apply, and the month it shows.
    draft: Schema.NullOr(Days),
    month: Schema.DateTimeUtc
  }),
  message: RangePickerMessage,
  events: RangePickerEvents,
  restore: false
}).make({
  init: () => ({ ...closed, draft: null, month: monthOf(Date.now()) }),
  update: {
    RequestedOpenPicker: ($) => $.evolve({ open: true, mode: "list" }),
    RequestedClosePicker: ($) => $.evolve(closed),
    PickedRange: ($, { range }) => $.evolve(closed).emit(RangePickerEvents.Picked({ range })),
    UpdatedDays: ($, { value }) => $.evolve({ days: value }),
    SubmittedDays: ($) => {
      const n = Number($.model.days)
      return Number.isInteger(n) && n >= 1 && n <= maxDays
        ? $.evolve(closed).emit(RangePickerEvents.Picked({ range: `${n}d` }))
        : $.evolve({})
    },
    OpenedCustom: ($) => {
      const draft = customDaysOf($.props.range)
      return $.evolve({
        open: true,
        mode: "custom",
        draft,
        month: monthOf(draft?.start.epochMilliseconds ?? Date.now())
      })
    },
    ClosedCustom: ($) => $.evolve({ mode: "list" }),
    PickedCustomDays: ($, draft) => $.evolve({ draft: { start: draft.start, end: draft.end } }),
    RequestedMonth: ($, { month }) => $.evolve({ month }),
    AppliedCustom: ($) => {
      const draft = $.model.draft
      return draft === null
        ? $.evolve({})
        : $.evolve(closed).emit(
          RangePickerEvents.Picked({ range: customRange(draft.start.epochMilliseconds, draft.end.epochMilliseconds) })
        )
    }
  },
  subscriptions: () => [
    HtmlSubscription.shortcuts([
      ...groups.flat().map(([range, key]) => ({ key, message: RangePickerMessage.PickedRange({ range }) })),
      { key: customKey, message: RangePickerMessage.OpenedCustom() }
    ])
  ],
  view: (h, model) => {
    const range = h.props.range
    return Popover(h, {
      props: {
        open: model.open,
        side: "bottom",
        align: "end",
        sideOffset: 6,
        collisionPadding: 12
      },
      onEmit: {
        RequestedOpen: () => RangePickerMessage.RequestedOpenPicker(),
        RequestedClose: () => RangePickerMessage.RequestedClosePicker(),
        Settled: () => undefined
      },
      view: (popover) =>
        h.span.class("contents").children(
          popover
            .trigger({ element: h.button })
            .attr("type", "button")
            .attr("aria-label", `Time window: ${describe(range).label}`)
            .class(
              "inline-flex h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-line bg-surface pr-2.5 pl-3 text-[14.5px] text-ink shadow-card transition-colors hover:border-ink-3/60 focus-visible:border-mark focus-visible:outline-none data-[popup-open]:border-mark"
            )
            .children(
              h.span.class("flex text-ink-2").children(Icon(h, "calendar")),
              describe(range).label,
              h.span.class("flex text-ink-3").children(Icon(h, "chevron-down", "size-3.5"))
            ),
          popover.portal(h.div)?.children(
            popover.positioner(h.div.class("m-0 overflow-visible border-0 bg-transparent p-0 outline-none")).children(
              popover
                .popup(
                  h.div.class(
                    "w-[284px] max-h-(--available-height) origin-(--transform-origin) overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1.5 text-ink shadow-[0_8px_28px_-6px_rgb(0_0_0/0.18),0_2px_6px_-2px_rgb(0_0_0/0.08)] outline-none transition-[opacity,scale] duration-150 ease-out data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0"
                  )
                )
                .children(
                  h.header.class("flex h-10 items-center gap-1 px-2.5").children(
                    model.mode === "custom" &&
                      h.button
                        .attr("type", "button")
                        .attr("aria-label", "Back to the list")
                        .class("-ml-1.5 grid size-7 cursor-pointer place-items-center rounded-md text-ink-3 transition-colors hover:text-ink")
                        .on("click", RangePickerMessage.ClosedCustom())
                        .children(Icon(h, "chevron-left")),
                    popover.title(h.h2.class("text-[15px] font-semibold")).children(
                      model.mode === "custom" ? "Custom range" : "Time window"
                    )
                  ),
                  Separator(h, "sep-head"),
                  model.mode === "custom" ? Custom(h, model.draft, model.month) : List(h, range, model.days)
                )
            )
          )
        )
    })
  }
})
