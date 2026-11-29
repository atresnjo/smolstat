import { Component, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Input } from "@effect/ui-kit"
import { Layer, Match, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type EventFilters, type EventPage, type EventRow, type Facets, Range } from "../../shared/Api.ts"
import { Dropdown } from "../Dropdown.ts"
import { GetEvents, GetFacets } from "../queries.ts"
import { cls, countryName, flag, formatCount, fullTime, Icon, Panel, timeAgo } from "../ui.ts"

export const EventsMessage = UiSchema.TaggedEnum({
  SelectedEventName: { value: Schema.String },
  SelectedCountry: { value: Schema.String },
  SelectedDevice: { value: Schema.String },
  SelectedBrowser: { value: Schema.String },
  SelectedOs: { value: Schema.String },
  UpdatedPathFilter: { value: Schema.String },
  UpdatedPersonFilter: { value: Schema.String },
  UpdatedPropFilter: { value: Schema.String },
  ClickedClearFilters: {},
  ClickedLoadMore: {},
  ClickedEventBadge: { name: Schema.String },
  ClickedPersonLink: { userId: Schema.String },
  ClickedCountryLink: { code: Schema.String },
  ClickedRow: { id: Schema.Number }
})
type EventsMessage = typeof EventsMessage.Type

const pageSize = 50
const maxRows = 500

const EventsModel = Schema.Struct({
  name: Schema.String,
  country: Schema.String,
  device: Schema.String,
  browser: Schema.String,
  os: Schema.String,
  path: Schema.String,
  person: Schema.String,
  prop: Schema.String,
  limit: Schema.Number,
  expanded: Schema.NullOr(Schema.Number)
})
type Model = typeof EventsModel.Type

const EventsDef = Html.component({
  name: "Events",
  // initialName and initialPerson seed the filters when the view opens from
  // a click elsewhere; the app re-keys the view to apply new ones.
  props: Schema.Struct({
    site: Schema.String,
    range: Range,
    initialName: Schema.String,
    initialPerson: Schema.String
  }),
  model: EventsModel,
  message: EventsMessage,
  queries: {
    page: {
      query: GetEvents,
      debounce: "250 millis",
      args: ({ props, model }) => ({ site: props.site, filters: toFilters(props.range, model) })
    },
    facets: { query: GetFacets, args: ({ props }) => ({ site: props.site, range: props.range }) }
  }
})

type H = Html.H<EventsMessage>

// An empty field means no filter; undefined leaves it out of the query string.
const filterValue = (value: string) => {
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

const toFilters = (range: Range, model: Model): EventFilters => ({
  range,
  limit: model.limit,
  name: filterValue(model.name),
  country: filterValue(model.country),
  device: filterValue(model.device),
  browser: filterValue(model.browser),
  os: filterValue(model.os),
  path: filterValue(model.path),
  person: filterValue(model.person),
  prop: model.prop.includes("=") ? model.prop.trim() : undefined
})

const activeFilters = (model: Model) =>
  [model.name, model.country, model.device, model.browser, model.os, model.path, model.person, model.prop].filter(
    (value) => value.trim() !== ""
  ).length

// Toolbar

const FilterSelect = (
  h: H,
  key: string,
  label: string,
  value: string,
  options: ReadonlyArray<readonly [string, string]>,
  onPick: (value: string) => EventsMessage
) =>
  Dropdown(h, {
    key,
    props: { label, value, items: options.map(([value, label]) => ({ value, label })), variant: "filter" },
    onEmit: { Picked: ({ value }) => onPick(value) }
  })

const FilterInput = (
  h: H,
  icon: string,
  placeholder: string,
  value: string,
  onInput: (value: string) => EventsMessage
) =>
  h.label.class("relative flex items-center").children(
    h.span.class("pointer-events-none absolute left-2.5 flex text-ink-3").children(Icon(h, icon, "size-3.5")),
    Input(h, { props: { value }, onUpdate: ({ value }) => onInput(value) })
      .class(
        "h-9 w-44 rounded-lg border pr-3 pl-8 text-[14px] placeholder:text-ink-3 transition-colors focus:border-mark focus:outline-none",
        value.trim() === "" ? "border-line bg-surface" : "border-mark/50 bg-mark-soft"
      )
      .attrs({ placeholder, "aria-label": placeholder, autocomplete: "off", spellcheck: "false" })
  )

const Toolbar = (h: H, model: Model, facets: Facets | undefined) => {
  const values = (list: ReadonlyArray<string> | undefined) => (list ?? []).map((v) => [v, v] as const)
  const active = activeFilters(model)
  return h.div.class("flex flex-wrap items-center gap-2 border-b border-line p-3").children(
    FilterSelect(
      h,
      "name",
      "All events",
      model.name,
      (facets?.names ?? []).map((row) => [row.name, `${row.name} · ${formatCount(row.count)}`] as const),
      (value) => EventsMessage.SelectedEventName({ value })
    ),
    FilterSelect(
      h,
      "country",
      "All countries",
      model.country,
      (facets?.countries ?? []).map((code) => [code, `${flag(code)} ${countryName(code)}`] as const),
      (value) => EventsMessage.SelectedCountry({ value })
    ),
    FilterSelect(h, "device", "All devices", model.device, values(facets?.devices), (value) => EventsMessage.SelectedDevice({ value })),
    FilterSelect(h, "browser", "All browsers", model.browser, values(facets?.browsers), (value) => EventsMessage.SelectedBrowser({ value })),
    FilterSelect(h, "os", "All systems", model.os, values(facets?.os), (value) => EventsMessage.SelectedOs({ value })),
    FilterInput(h, "file", "Path contains", model.path, (value) => EventsMessage.UpdatedPathFilter({ value })),
    FilterInput(h, "user", "Person id", model.person, (value) => EventsMessage.UpdatedPersonFilter({ value })),
    FilterInput(h, "tag", "property=value", model.prop, (value) => EventsMessage.UpdatedPropFilter({ value })),
    active > 0 &&
      h.button
        .attr("type", "button")
        .class("ml-auto inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[14px] text-ink-2 hover:bg-frame hover:text-ink")
        .on("click", EventsMessage.ClickedClearFilters())
        .children(Icon(h, "x", "size-3.5"), `Clear ${active === 1 ? "filter" : `${active} filters`}`)
  )
}

// Table cells

const hue = (input: string) => [...input].reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) % 360, 7)

const initials = (label: string) => {
  const words = label.replace(/^(user|usr|uid|u)[_-]/i, "").split(/[\s._@-]+/).filter((w) => /^[\p{L}\d]/u.test(w))
  return ((words[0]?.[0] ?? "?") + (/\s/.test(label) ? words[1]?.[0] ?? "" : "")).toUpperCase()
}

// A colored circle with initials; the color is stable per id.
export const Avatar = <M>(h: Html.H<M>, id: string, label = id, size = "size-6 text-[10px]") =>
  h.span
    .class("grid flex-none place-items-center rounded-full font-semibold text-white", size)
    .style({ background: `oklch(0.6 0.12 ${hue(id)})` })
    .children(initials(label))

const EventBadge = (h: H, name: string) =>
  h.button
    .attr("type", "button")
    .attr("title", `Only ${name}`)
    .class(
      "inline-flex max-w-48 cursor-pointer items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-[12.5px] transition-colors",
      name === "pageview" ? "bg-flat-soft text-ink-2 hover:text-ink" : "bg-mark-soft text-mark hover:brightness-95"
    )
    .on("click", EventsMessage.ClickedEventBadge({ name }))
    .children(Icon(h, name === "pageview" ? "eye" : "zap", "size-3"), h.span.class("truncate").children(name))

const PersonCell = (h: H, row: EventRow) =>
  row.userId === null
    ? h.span.class("flex items-center gap-2 text-ink-3").attr("title", `Anonymous visitor ${row.visitor}`).children(
      h.span.class("grid size-6 flex-none place-items-center rounded-full border border-dashed border-line").children(
        Icon(h, "user", "size-3")
      ),
      h.span.children("Anonymous"),
      h.span.class("font-mono text-[11px]").children(row.visitor.slice(0, 4))
    )
    : h.button
      .attr("type", "button")
      .attr("title", `Only ${row.userId}`)
      .class("flex max-w-full cursor-pointer items-center gap-2 rounded-md text-left hover:text-mark")
      .on("click", EventsMessage.ClickedPersonLink({ userId: row.userId }))
      .children(Avatar(h, row.userId), h.span.class("truncate").children(row.userId))

const CountryCell = (h: H, code: string | null) =>
  code === null
    ? h.span.class("text-ink-3").children("Unknown")
    : h.button
      .attr("type", "button")
      .attr("title", `Only ${countryName(code)}`)
      .class("flex max-w-full cursor-pointer items-center gap-2 whitespace-nowrap hover:text-mark")
      .on("click", EventsMessage.ClickedCountryLink({ code }))
      .children(h.span.class("text-base leading-none").children(flag(code)), h.span.class("truncate").children(countryName(code)))

const DeviceCell = (h: H, row: EventRow) => {
  if (row.browser === null && row.os === null) return h.span.class("text-ink-3").children("Server")
  const label = [row.browser, row.os].filter((part) => part !== null).join(" · ")
  return h.span.class("flex items-center gap-2 whitespace-nowrap text-ink-2").attr("title", label).children(
    Icon(h, row.device === "Desktop" ? "monitor" : "smartphone", "size-3.5"),
    h.span.class("truncate").children(label)
  )
}

const PropChips = (h: H, props: EventRow["props"]) => {
  const entries = Object.entries(props ?? {}).filter(([, value]) => value !== "")
  if (entries.length === 0) return h.span.class("text-ink-3").children("–")
  return h.div.class("flex min-w-0 gap-1 overflow-hidden").children(
    ...entries.slice(0, 2).map(([key, value], index) =>
      h.span
        .key(key)
        .class(index === 0 ? "shrink-0" : "min-w-0 shrink", "inline-flex max-w-full items-center rounded-md border border-line bg-frame px-1.5 py-px font-mono text-[12px]")
        .children(h.span.class("text-ink-3").children(`${key}:`), h.span.class("ml-1 truncate").children(String(value)))
    ),
    entries.length > 2 && h.span.class("px-1 text-[12px] text-ink-3").children(`+${entries.length - 2}`)
  )
}

const Detail = (h: H, row: EventRow) => {
  const Field = (label: string, value: string) =>
    h.div.class("grid gap-0.5").children(
      h.dt.class("text-xs text-ink-3").children(label),
      h.dd.class("font-mono text-[12.5px] break-all").children(value)
    )
  const props = Object.entries(row.props ?? {})
  return h.tr.key(`${row.id}-detail`).class("bg-frame/60").children(
    h.td.attr("colspan", "7").class("px-4 py-4").children(
      h.dl.class("grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4").children(
        Field("Time", fullTime(row.ts)),
        Field("Path", row.path),
        Field("Session", row.sessionId),
        Field("Visitor", row.visitor),
        ...props.map(([key, value]) => Field(key, String(value)))
      )
    )
  )
}

const th = "sticky top-0 z-[1] border-b border-line bg-surface px-4 py-2.5 text-left text-xs font-medium tracking-wide text-ink-3 uppercase"
const td = "px-4 py-2.5 align-middle"

const Table = (h: H, page: EventPage, model: Model) =>
  h.div.class("overflow-x-auto").children(
    h.table.class("w-full min-w-[920px] table-fixed border-separate border-spacing-0 text-[14px]").children(
      h.colgroup.children(
        h.col.class("w-[6.75rem]"),
        h.col.class("w-[10rem]"),
        h.col.class("w-[11rem]"),
        h.col,
        h.col.class("w-[10.5rem]"),
        h.col.class("w-[10.5rem]"),
        h.col.class("w-[13rem]")
      ),
      h.thead.children(
        h.tr.children(
          h.th.class(th).children("Time"),
          h.th.class(th).children("Event"),
          h.th.class(th).children("Person"),
          h.th.class(th).children("Page"),
          h.th.class(th).children("Location"),
          h.th.class(th).children("Device"),
          h.th.class(th).children("Properties")
        )
      ),
      h.tbody.children(
        ...page.rows.flatMap((row) => {
          const open = model.expanded === row.id
          return [
            h.tr
              .key(String(row.id))
              .class(
                "group cursor-pointer transition-colors [&>td]:border-b [&>td]:border-line/70 hover:bg-frame/70",
                open && "bg-frame/70"
              )
              .on("click", EventsMessage.ClickedRow({ id: row.id }))
              .children(
                h.td.class(td, "whitespace-nowrap text-ink-2 tabular-nums").attr("title", fullTime(row.ts)).children(timeAgo(row.ts)),
                h.td.class(td).children(EventBadge(h, row.name)),
                h.td.class(td).children(PersonCell(h, row)),
                h.td.class(td, "truncate font-mono text-[13px] text-ink-2").attr("title", row.path).children(row.path),
                h.td.class(td).children(CountryCell(h, row.country)),
                h.td.class(td).children(DeviceCell(h, row)),
                h.td.class(td).children(PropChips(h, row.props))
              ),
            open && Detail(h, row)
          ]
        })
      )
    )
  )

const Footer = (h: H, page: EventPage) =>
  h.div.class("flex items-center justify-between gap-3 border-t border-line px-4 py-3 text-sm text-ink-2").children(
    h.span.class("tabular-nums").children(
      page.total === 0
        ? "No events"
        : `Showing ${formatCount(page.rows.length)} of ${formatCount(page.total)} ${page.total === 1 ? "event" : "events"}`
    ),
    page.rows.length < page.total && page.rows.length < maxRows &&
      h.button.attr("type", "button").class(cls.button, "h-8 text-sm").on("click", EventsMessage.ClickedLoadMore()).children(
        `Load ${Math.min(pageSize, page.total - page.rows.length)} more`
      )
  )

const Empty = (h: H, filtered: boolean) =>
  h.div.class("grid place-items-center gap-2 px-6 py-16 text-center").children(
    h.span.class("grid size-10 place-items-center rounded-full bg-frame text-ink-3").children(Icon(h, filtered ? "filter" : "zap", "size-4")),
    h.p.class("font-medium").children(filtered ? "No events match these filters" : "No events yet"),
    h.p.class("text-sm text-ink-2").children(
      filtered ? "Widen the time range or clear a filter." : "Events show up here a second after the SDK sends them."
    )
  )

export const EventsNoDeps = EventsDef.make({
  init: ({ props }) => ({
    name: props.initialName,
    country: "",
    device: "",
    browser: "",
    os: "",
    path: "",
    person: props.initialPerson,
    prop: "",
    limit: pageSize,
    expanded: null
  }),
  update: ($, message) =>
    Match.valueTags(message, {
      SelectedEventName: ({ value }) => $.evolve({ name: value, limit: pageSize }),
      SelectedCountry: ({ value }) => $.evolve({ country: value, limit: pageSize }),
      SelectedDevice: ({ value }) => $.evolve({ device: value, limit: pageSize }),
      SelectedBrowser: ({ value }) => $.evolve({ browser: value, limit: pageSize }),
      SelectedOs: ({ value }) => $.evolve({ os: value, limit: pageSize }),
      UpdatedPathFilter: ({ value }) => $.evolve({ path: value, limit: pageSize }),
      UpdatedPersonFilter: ({ value }) => $.evolve({ person: value, limit: pageSize }),
      UpdatedPropFilter: ({ value }) => $.evolve({ prop: value, limit: pageSize }),
      ClickedClearFilters: () =>
        $.evolve({ name: "", country: "", device: "", browser: "", os: "", path: "", person: "", prop: "", limit: pageSize }),
      ClickedLoadMore: () => $.evolve({ limit: (limit) => Math.min(limit + pageSize, maxRows) }),
      ClickedEventBadge: ({ name }) => $.evolve({ name, limit: pageSize }),
      ClickedPersonLink: ({ userId }) => $.evolve({ person: userId, limit: pageSize }),
      ClickedCountryLink: ({ code }) => $.evolve({ country: code, limit: pageSize }),
      ClickedRow: ({ id }) => $.evolve({ expanded: (expanded) => (expanded === id ? null : id) })
    }),
  view: (h, model) => {
    const facets = Option.getOrUndefined(AsyncResult.value(h.queries.facets))
    const page = Option.orElse(AsyncResult.value(h.queries.page), () => h.previous.page)
    const total = Option.match(page, { onNone: () => "", onSome: (p) => `${formatCount(p.total)} ${p.total === 1 ? "event" : "events"}` })
    return Panel(h, { icon: "list", title: "Events", aside: total, bodyClass: "overflow-hidden p-0" }).children(
      Toolbar(h, model, facets),
      AsyncResult.isFailure(h.queries.page)
        ? h.p.class("px-4 py-10 text-center text-bad").children("Couldn't load events.")
        : Option.match(page, {
          onNone: () => h.p.class("px-4 py-10 text-center text-ink-2").children("Loading events…"),
          onSome: (p) =>
            p.rows.length === 0
              ? Empty(h, activeFilters(model) > 0)
              : h.div.class(AsyncResult.isInitial(h.queries.page) && "opacity-70 transition-opacity").children(
                Table(h, p, model),
                Footer(h, p)
              )
        })
    )
  }
})

export const Events = EventsNoDeps.pipe(Component.provide(Layer.mergeAll(GetEvents.layer, GetFacets.layer)))
