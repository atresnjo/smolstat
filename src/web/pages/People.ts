import { Command, Component, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Input } from "@effect/ui-kit"
import { Match, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { PeoplePage, Person } from "../../shared/Api.ts"
import { GetPeople } from "../queries.ts"
import { DashboardRoute } from "../routes.ts"
import { cls, countryName, flag, formatCount, formatRevenue, fullTime, Icon, Panel, timeAgo } from "../ui.ts"
import { Avatar } from "./Events.ts"

export const PeopleMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  ClickedLoadMore: {},
  ClickedPerson: { userId: Schema.String }
})
type PeopleMessage = typeof PeopleMessage.Type

// Asks the app to open the events view for one person.
export const PeopleEvents = UiSchema.TaggedEnum({
  RequestedPerson: { userId: Schema.String }
})

const pageSize = 50

const PeopleRoute = DashboardRoute.subset(["People"])

const PeopleDef = Html.component({
  name: "People",
  // The search is in the route: the URL is its only copy.
  props: Schema.Struct({ route: PeopleRoute, site: Schema.String }),
  model: Schema.Struct({ limit: Schema.Number }),
  message: PeopleMessage,
  events: PeopleEvents,
  queries: {
    page: {
      query: GetPeople,
      debounce: "250 millis",
      args: ({ props, model }) => ({ site: props.site, q: (props.route.search.q ?? "").trim(), limit: model.limit })
    }
  }
})

type H = Html.H<PeopleMessage>

// The traits most apps send, shown as the person's name and subtitle.
const trait = (person: Person, key: string) => {
  const value = person.traits[key]
  return value === undefined || value === "" ? undefined : String(value)
}

const displayName = (person: Person) => {
  const name = trait(person, "name")
  const email = trait(person, "email")
  return {
    title: name ?? email ?? person.userId,
    subtitle: email !== undefined && email !== name ? email : person.userId
  }
}

const TraitChips = (h: H, person: Person) => {
  const entries = Object.entries(person.traits).filter(([key, value]) => key !== "name" && key !== "email" && value !== "")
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

const th = "sticky top-0 border-b border-line bg-surface px-4 py-2.5 text-left text-xs font-medium tracking-wide text-ink-3 uppercase"
const td = "px-4 py-3 align-middle"

const Table = (h: H, page: PeoplePage) =>
  h.div.class("overflow-x-auto").children(
    h.table.class("w-full min-w-[1000px] table-fixed border-separate border-spacing-0 text-[14px]").children(
      h.colgroup.children(
        h.col,
        h.col.class("w-[18rem]"),
        h.col.class("w-[11rem]"),
        h.col.class("w-[10rem]"),
        h.col.class("w-[7.5rem]"),
        h.col.class("w-[7.5rem]"),
        h.col.class("w-[4.5rem]"),
        h.col.class("w-[7.5rem]")
      ),
      h.thead.children(
        h.tr.children(
          h.th.class(th).children("Person"),
          h.th.class(th).children("Traits"),
          h.th.class(th).children("Location"),
          h.th.class(th).children("Device"),
          h.th.class(th).children("First seen"),
          h.th.class(th).children("Last seen"),
          h.th.class(th, "text-right").children("Events"),
          h.th.class(th, "text-right").children("Paid")
        )
      ),
      h.tbody.children(
        ...page.rows.map((person) => {
          const { title, subtitle } = displayName(person)
          return h.tr
            .key(person.userId)
            .class("cursor-pointer transition-colors [&>td]:border-b [&>td]:border-line/70 hover:bg-frame/70")
            .attr("title", `Show ${person.userId}'s events`)
            .on("click", PeopleMessage.ClickedPerson({ userId: person.userId }))
            .children(
              h.td.class(td).children(
                h.div.class("flex items-center gap-3").children(
                  Avatar(h, person.userId, title, "size-8 text-[12px]"),
                  h.div.class("min-w-0").children(
                    h.div.class("truncate font-medium").children(title),
                    h.div.class("truncate text-[13px] text-ink-3").children(subtitle)
                  )
                )
              ),
              h.td.class(td).children(TraitChips(h, person)),
              h.td.class(td, "truncate whitespace-nowrap").children(
                person.country === null ? h.span.class("text-ink-3").children("Unknown") : `${flag(person.country)}  ${countryName(person.country)}`
              ),
              h.td.class(td, "truncate whitespace-nowrap text-ink-2").children(
                [person.browser, person.os].filter((part) => part !== null).join(" · ") || "Server"
              ),
              h.td.class(td, "whitespace-nowrap text-ink-2").attr("title", fullTime(person.firstSeen)).children(timeAgo(person.firstSeen)),
              h.td.class(td, "whitespace-nowrap text-ink-2").attr("title", fullTime(person.lastSeen)).children(timeAgo(person.lastSeen)),
              h.td.class(td, "text-right font-medium tabular-nums").children(formatCount(person.events)),
              h.td
                .class(td, "truncate text-right font-medium tabular-nums", person.revenue.length === 0 && "text-ink-3")
                .attr("title", formatRevenue(person.revenue))
                .children(formatRevenue(person.revenue, true))
            )
        })
      )
    )
  )

const Search = (h: H, value: string) =>
  h.div.class("border-b border-line p-3").children(
    h.label.class("relative flex max-w-md items-center").children(
      h.span.class("pointer-events-none absolute left-3 flex text-ink-3").children(Icon(h, "search", "size-4")),
      Input(h, { props: { value }, onUpdate: ({ value }) => PeopleMessage.UpdatedSearch({ value }) })
        .class(cls.input, "h-9 w-full pl-9 text-[14px]")
        .attrs({ type: "search", placeholder: "Search by id, name, email or any trait", "aria-label": "Search people", autocomplete: "off" })
    )
  )

const Empty = (h: H, searching: boolean) =>
  h.div.class("grid place-items-center gap-2 px-6 py-16 text-center").children(
    h.span.class("grid size-10 place-items-center rounded-full bg-frame text-ink-3").children(Icon(h, "users", "size-4")),
    h.p.class("font-medium").children(searching ? "Nobody matches that search" : "No identified people yet"),
    h.p.class("max-w-sm text-sm text-ink-2").children(
      searching ? "Try part of an id or an email." : "Call smolstat.identify(user.id, { email, name }) after sign-in to see people here."
    )
  )

export const PeopleNoDeps = PeopleDef.make({
  init: () => ({ limit: pageSize }),
  update: ($, message) =>
    Match.valueTags(message, {
      // The new route comes back as props, through the App.
      UpdatedSearch: ({ value }) =>
        $.evolve({ limit: pageSize }).run(
          Command.asNoop(Router.patchSearch(DashboardRoute, $.props.route, { q: value || undefined }))
        ),
      ClickedLoadMore: () => $.evolve({ limit: (limit) => Math.min(limit + pageSize, 500) }),
      ClickedPerson: ({ userId }) => $.emit(PeopleEvents.RequestedPerson({ userId }))
    }),
  view: (h) => {
    const q = h.props.route.search.q ?? ""
    const page = AsyncResult.value(h.queries.page)
    const total = Option.match(page, { onNone: () => "", onSome: (p) => `${formatCount(p.total)} ${p.total === 1 ? "person" : "people"}` })
    return Panel(h, { icon: "users", title: "People", aside: total, bodyClass: "overflow-hidden p-0" }).children(
      Search(h, q),
      Option.match(page, {
        onNone: () => h.p.class("px-4 py-10 text-center text-ink-2").children("Loading people…"),
        onSome: (p) =>
          p.rows.length === 0
            ? Empty(h, q.trim() !== "")
            : h.div.children(
              Table(h, p),
              h.div.class("flex items-center justify-between border-t border-line px-4 py-3 text-sm text-ink-2").children(
                h.span.class("tabular-nums").children(`Showing ${formatCount(p.rows.length)} of ${formatCount(p.total)}`),
                p.rows.length < p.total &&
                  h.button.attr("type", "button").class(cls.button, "h-8 text-sm").on("click", PeopleMessage.ClickedLoadMore()).children("Load more")
              )
            )
      })
    )
  }
})

export const People = PeopleNoDeps.pipe(Component.provide(GetPeople.layer))
