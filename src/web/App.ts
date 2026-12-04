import { Command, Component, UiSchema, type View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Dialog, Input, Tabs, ToggleGroup, Tooltip } from "@effect/ui-kit"
import { Effect, Layer, Match, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Range, Site, SiteId } from "../shared/Api.ts"
import { Dropdown } from "./Dropdown.ts"
import { Events } from "./pages/Events.ts"
import { Live } from "./pages/Live.ts"
import { Overview } from "./pages/Overview.ts"
import { People } from "./pages/People.ts"
import { ApiClient, AuthTag, GetToken, ListSites, SitesTag } from "./queries.ts"
import { cls, Icon, Logo, rangeInfo, ranges } from "./ui.ts"

export const Tab = Schema.Literals(["overview", "live", "events", "people"])
export type Tab = typeof Tab.Type

// Keeps the open view in the address bar, so a reload or a link lands on it.
const WriteTabHash = Command.make("WriteTabHash", { args: { tab: Tab } }, ({ tab }) =>
  Effect.sync(() => history.replaceState(null, "", tab === "overview" ? location.pathname : `#${tab}`)).pipe(
    Effect.as(Component.noop)
  ))

// The dialogs the top bar opens.
const DialogName = Schema.Literals(["setup", "addSite", "settings"])
type DialogName = typeof DialogName.Type

export const AppMessage = UiSchema.TaggedEnum({
  PickedSite: { id: Schema.String },
  RequestedOpenDialog: { dialog: DialogName },
  RequestedCloseDialog: { dialog: DialogName },
  RequestedOpenTip: { id: Schema.String },
  ClickedCopy: { id: Schema.String, text: Schema.String },
  Copied: { id: Schema.String },
  ForgotCopied: { id: Schema.String },
  RequestedCloseTip: { id: Schema.String },
  ClickedRange: { range: Range },
  ClickedTab: { tab: Tab },
  RequestedEventOverview: { name: Schema.String },
  RequestedPersonPeople: { userId: Schema.String },
  UpdatedDraftId: { value: Schema.String },
  UpdatedDraftDomain: { value: Schema.String },
  SubmittedSiteForm: {},
  SucceededCreateSite: { site: Site },
  FailedCreateSite: { reason: Schema.String },
  UpdatedEditDomain: { value: Schema.String },
  SubmittedEditForm: { id: Schema.String },
  SucceededUpdateSite: { site: Site },
  FailedUpdateSite: { reason: Schema.String },
  UpdatedDeleteConfirm: { value: Schema.String },
  ClickedDeleteSite: { id: Schema.String },
  SucceededDeleteSite: { id: Schema.String },
  FailedDeleteSite: { reason: Schema.String },
  ClickedSignOut: {},
  SignedOut: {}
})
type AppMessage = typeof AppMessage.Type

// Copies a setup snippet. A browser that refuses leaves the button as it was.
const CopyText = Command.make("CopyText", { args: { id: Schema.String, text: Schema.String } }, ({ id, text }) =>
  Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
    Effect.as<AppMessage | typeof Component.noop>(AppMessage.Copied({ id })),
    Effect.catch(() => Effect.succeed(Component.noop))
  ))

// The "Copied" note goes back to "Copy" after a moment.
const ForgetCopied = Command.make("ForgetCopied", { args: { id: Schema.String } }, ({ id }) =>
  Effect.sleep("1500 millis").pipe(Effect.as(AppMessage.ForgotCopied({ id }))))

export class CreateSite extends Command.Service<CreateSite>()("smolstat/CreateSite", {
  args: { site: Site },
  success: AppMessage,
  invalidates: () => [SitesTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ site }) =>
        client.sites.create({ payload: site }).pipe(
          Effect.match({
            onSuccess: (site) => AppMessage.SucceededCreateSite({ site }),
            onFailure: (error) =>
              AppMessage.FailedCreateSite({
                reason: error._tag === "SiteExists" ? `A site with the id "${site.id}" already exists` : "The site couldn't be saved"
              })
          })
        )
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class UpdateSite extends Command.Service<UpdateSite>()("smolstat/UpdateSite", {
  args: { id: Schema.String, domain: Schema.String },
  success: AppMessage,
  invalidates: () => [SitesTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ id, domain }) =>
        client.sites.update({ params: { site: id }, payload: { domain } }).pipe(
          Effect.match({
            onSuccess: (site) => AppMessage.SucceededUpdateSite({ site }),
            onFailure: (error) =>
              AppMessage.FailedUpdateSite({
                reason: error._tag === "SiteNotFound" ? "This site doesn't exist anymore" : "The site couldn't be saved"
              })
          })
        )
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class DeleteSite extends Command.Service<DeleteSite>()("smolstat/DeleteSite", {
  args: { id: Schema.String },
  success: AppMessage,
  invalidates: () => [SitesTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ id }) =>
        client.sites.remove({ params: { site: id } }).pipe(
          Effect.match({
            onSuccess: () => AppMessage.SucceededDeleteSite({ id }),
            onFailure: (error) =>
              error._tag === "SiteNotFound"
                ? AppMessage.SucceededDeleteSite({ id })
                : AppMessage.FailedDeleteSite({ reason: "The site couldn't be deleted" })
          })
        )
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

// Ends the session. The page goes back to the sign-in form, because the
// auth query above this component is invalidated.
export class SignOut extends Command.Service<SignOut>()("smolstat/SignOut", {
  args: {},
  success: AppMessage,
  invalidates: () => [AuthTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return () => client.auth.logout().pipe(Effect.ignore, Effect.as(AppMessage.SignedOut()))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

const isSiteId = Schema.is(SiteId)
const isTab = Schema.is(Tab)
const isRange = Schema.is(Range)

const AppDef = Html.component({
  name: "App",
  // The view to open first, read from the address bar by the entry module.
  props: Schema.Struct({ initialTab: Tab }),
  model: Schema.Struct({
    site: Schema.NullOr(Schema.String),
    range: Range,
    tab: Tab,
    // Filters a click elsewhere hands to the events view, and a counter that
    // re-keys it so the new filters apply.
    seedName: Schema.String,
    seedPerson: Schema.String,
    seed: Schema.Number,
    // The open dialog, and the icon button whose tooltip shows.
    dialog: Schema.NullOr(DialogName),
    tip: Schema.NullOr(Schema.String),
    // The snippet just copied, for its button's "Copied".
    copied: Schema.NullOr(Schema.String),
    draftId: Schema.String,
    draftDomain: Schema.String,
    formError: Schema.NullOr(Schema.String),
    // The site-settings form. A null domain shows the site's own.
    editDomain: Schema.NullOr(Schema.String),
    editError: Schema.NullOr(Schema.String),
    deleteConfirm: Schema.String,
    deleteError: Schema.NullOr(Schema.String)
  }),
  message: AppMessage,
  queries: {
    sites: { query: ListSites, args: () => ({}) },
    // Shown in the setup instructions, ready to paste into an MCP client.
    token: { query: GetToken, args: () => ({}) }
  }
})

type Model = typeof AppDef.model.Type
type H = Html.H<AppMessage>
// A button with a kit part applied, ready for another.
type Button = ReturnType<H["button"]["attr"]>

const tabs: ReadonlyArray<readonly [Tab, string, string]> = [
  ["overview", "Overview", "chart"],
  ["live", "Live", "globe"],
  ["events", "Events", "list"],
  ["people", "People", "users"]
]

const titles = { overview: "Overview", live: "Live", events: "Events", people: "People" } satisfies Record<Tab, string>

const subtitle = (tab: Tab, domain: string, range: Range) =>
  tab === "overview"
    ? `Visitors and events for ${domain} over ${rangeInfo(range).phrase}`
    : tab === "live"
    ? `Who is on ${domain} right now, as it happens`
    : tab === "events"
    ? `Every event from ${domain} over ${rangeInfo(range).phrase}, newest first`
    : `People you identified on ${domain}`

// Kit controls

interface IconButtonOptions {
  // Keys the tooltip; one shows at a time.
  readonly id: string
  readonly label: string
  readonly icon: string
  // Another kit part on the same button, such as a dialog's trigger.
  readonly part?: (button: Button) => Button
  readonly onClick?: AppMessage
  readonly className?: string | false
}

// A square icon button, named by a tooltip on hover and keyboard focus.
const IconButton = (h: H, model: Model, options: IconButtonOptions) =>
  Tooltip(h, {
    key: options.id,
    props: { open: model.tip === options.id, side: "bottom", sideOffset: 8, collisionPadding: 8 },
    onEmit: {
      RequestedOpen: () => AppMessage.RequestedOpenTip({ id: options.id }),
      RequestedClose: () => AppMessage.RequestedCloseTip({ id: options.id })
    },
    view: (tooltip) => {
      const trigger = tooltip.trigger(
        h.button
          .attr("type", "button")
          .attr("aria-label", options.label)
          .class(cls.button, "w-10 justify-center px-0 text-ink-2", options.className)
      )
      const button = options.part ? options.part(trigger) : trigger
      return h.span.class("contents").children(
        (options.onClick ? button.on("click", options.onClick) : button).children(Icon(h, options.icon)),
        tooltip.positioner(h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")).children(
          tooltip.popup(
            h.div.class("rounded-md bg-ink px-2.5 py-1 text-xs whitespace-nowrap text-page shadow-card")
          ).children(options.label)
        )
      )
    }
  })

interface TopBarDialogOptions {
  readonly name: DialogName
  readonly icon: string
  // The button's name; the title heads the dialog.
  readonly label: string
  readonly title: string
  readonly width: string
}

// A dialog over the dimmed page, opened by an icon button in the top bar.
// `body` runs only while it shows.
const TopBarDialog = (
  h: H,
  model: Model,
  options: TopBarDialogOptions,
  body: () => ReadonlyArray<View.Input<AppMessage>>
) =>
  Dialog(h, {
    key: options.name,
    props: { open: model.dialog === options.name },
    onEmit: {
      RequestedOpen: () => AppMessage.RequestedOpenDialog({ dialog: options.name }),
      RequestedClose: () => AppMessage.RequestedCloseDialog({ dialog: options.name }),
      Settled: () => undefined
    },
    view: (dialog) =>
      h.span.class("contents").children(
        IconButton(h, model, {
          id: options.name,
          label: options.label,
          icon: options.icon,
          part: (button) => dialog.trigger(button)
        }),
        dialog.portal(h.div)?.children(
          dialog.backdrop(
            h.div.class(
              "fixed inset-0 bg-black/40 transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
            )
          ),
          dialog.viewport(h.div.class("fixed inset-0 grid place-items-center overflow-y-auto p-4")).children(
            dialog.popup(
              h.div.class(
                "grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] rounded-2xl border border-line bg-frame px-[5px] pb-[5px] text-ink shadow-[0_24px_60px_-12px_rgb(0_0_0/0.3)] outline-none transition-[opacity,scale] duration-150 ease-out data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0",
                options.width
              )
            ).children(
              h.header.class("flex min-h-11 items-center gap-2.5 px-3 py-2 text-ink-3").children(
                Icon(h, options.icon),
                dialog.title(h.h2.class("text-[15px] font-normal text-ink-2")).children(options.title),
                dialog.close(
                  h.button
                    .attr("type", "button")
                    .attr("aria-label", "Close")
                    .class("ml-auto grid size-7 cursor-pointer place-items-center rounded-md text-ink-3 transition-colors hover:text-ink")
                ).children(Icon(h, "x"))
              ),
              h.div.class("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 rounded-xl border border-line bg-surface p-5 shadow-card").children(...body())
            )
          )
        )
      )
  })

const TextField = (
  h: H,
  options: {
    readonly label: string
    readonly name: string
    readonly value: string
    readonly placeholder?: string
    readonly readOnly?: boolean
    readonly onUpdate?: (value: string) => AppMessage
  }
) =>
{
  const onUpdate = options.onUpdate
  const input = onUpdate === undefined
    ? Input(h, { props: { value: options.value } })
    : Input(h, { props: { value: options.value }, onUpdate: ({ value }) => onUpdate(value) })
  return h.label.class("grid gap-1.5").children(
    h.span.class("text-[13px] text-ink-2").children(options.label),
    input
      .class(cls.input, options.readOnly === true && "text-ink-2")
      .attrs({ name: options.name, autocomplete: "off", spellcheck: "false" })
      .attrs(options.readOnly === true ? { readonly: "" } : { required: "" })
      .attrs(options.placeholder !== undefined ? { placeholder: options.placeholder } : {})
  )
}

// Dialogs

const SetupBody = (h: H, model: Model, siteId: string, token: string) => {
  const code = (text: string) => h.code.class("font-mono text-[13px]").children(text)
  // A code block with a copy button in its corner.
  const snippet = (id: string, label: string, text: string) => {
    const copied = model.copied === id
    return h.div.key(id).class("relative min-w-0").children(
      h.pre
        .class("overflow-x-auto rounded-[10px] border border-line bg-frame py-3 pr-24 pl-3.5 font-mono text-[13px] leading-relaxed")
        .children(h.code.children(text)),
      h.button
        .attr("type", "button")
        .attr("aria-label", copied ? `${label} copied` : `Copy ${label}`)
        .class(
          "absolute top-2 right-2 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-line bg-surface px-2 text-[12.5px] shadow-card transition-colors hover:border-ink-3/60",
          copied ? "text-mark" : "text-ink-2 hover:text-ink"
        )
        .on("click", AppMessage.ClickedCopy({ id, text }))
        .children(Icon(h, copied ? "check" : "copy", "size-3.5"), copied ? "Copied" : "Copy")
    )
  }
  return [
    h.p.children("Add the script tag, then call smolstat from your code:"),
    snippet(
      "script",
      "the script snippet",
      `<script defer src="${location.origin}/script.js" data-site="${siteId}"></script>\n\n` +
        `smolstat.identify(user.id, { email: user.email, plan: "pro" })\n` +
        `smolstat.track("signup", { plan: "pro" })`
    ),
    h.p.class("text-ink-2").children(
      "Add ",
      code("data-pageviews=\"false\""),
      " to send only custom events. From a server, use the SDK and pass ",
      code("url"),
      " and ",
      code("userId"),
      "."
    ),
    h.p.children("Ask an AI agent about this data by adding the MCP endpoint to its config:"),
    snippet(
      "mcp",
      "the MCP config",
      `{\n  "mcpServers": {\n    "smolstat": {\n      "url": "${location.origin}/mcp",\n` +
        `      "headers": { "Authorization": "Bearer ${token}" }\n    }\n  }\n}`
    ),
    h.p.class("text-ink-2").children(
      "The token is this server's API token. It reads everything the dashboard shows, so keep it out of code you publish. The API under ",
      code("/api"),
      " takes it the same way."
    )
  ]
}

// The add-site form. `cancel` is there when the form sits in the dialog.
const SiteForm = (h: H, model: Model, saving: boolean, cancel: boolean) =>
  h.form.class("grid gap-3").attr("aria-label", "Add a site").on("submit", AppMessage.SubmittedSiteForm()).children(
    TextField(h, {
      label: "Id",
      name: "id",
      placeholder: "acme",
      value: model.draftId,
      onUpdate: (value) => AppMessage.UpdatedDraftId({ value })
    }),
    TextField(h, {
      label: "Domain",
      name: "domain",
      placeholder: "acme.com",
      value: model.draftDomain,
      onUpdate: (value) => AppMessage.UpdatedDraftDomain({ value })
    }),
    model.formError !== null && h.p.class("text-sm text-bad").attr("role", "alert").children(model.formError),
    h.div.class("flex gap-2").children(
      h.button.attr("type", "submit").class(cls.primary).disabled(saving).children(saving ? "Adding…" : "Add site"),
      cancel &&
        h.button
          .attr("type", "button")
          .class(cls.button)
          .on("click", AppMessage.RequestedCloseDialog({ dialog: "addSite" }))
          .children("Cancel")
    )
  )

// Change the domain, or delete the site.
const SiteSettingsBody = (h: H, model: Model, site: Site, saving: boolean, deleting: boolean) => {
  const canDelete = model.deleteConfirm.trim() === site.id && !deleting
  return [
    h.form.class("grid gap-3").attr("aria-label", "Edit the site").on("submit", AppMessage.SubmittedEditForm({ id: site.id })).children(
      TextField(h, { label: "Id", name: "id", value: site.id, readOnly: true }),
      h.p.class("-mt-1 text-[13px] text-ink-3").children("The id is in your script tag, so it can't change."),
      TextField(h, {
        label: "Domain",
        name: "domain",
        value: model.editDomain ?? site.domain,
        onUpdate: (value) => AppMessage.UpdatedEditDomain({ value })
      }),
      model.editError !== null && h.p.class("text-sm text-bad").attr("role", "alert").children(model.editError),
      h.div.class("flex gap-2").children(
        h.button.attr("type", "submit").class(cls.primary).disabled(saving).children(saving ? "Saving…" : "Save"),
        h.button
          .attr("type", "button")
          .class(cls.button)
          .on("click", AppMessage.RequestedCloseDialog({ dialog: "settings" }))
          .children("Cancel")
      )
    ),
    h.div.class("mt-2 grid gap-3 border-t border-line pt-4").children(
      h.h3.class("text-[15px] font-medium text-bad").children("Delete site"),
      h.p.class("text-[14px] text-ink-2").children(
        "This removes ",
        h.span.class("font-medium text-ink").children(site.domain),
        " with all of its events, visits and people. It can't be undone. Type the id ",
        h.code.class("font-mono text-[13px] text-ink").children(site.id),
        " to confirm."
      ),
      Input(h, {
        props: { value: model.deleteConfirm },
        onUpdate: ({ value }) => AppMessage.UpdatedDeleteConfirm({ value })
      })
        .class(cls.input)
        .attrs({ name: "confirm", autocomplete: "off", spellcheck: "false", placeholder: site.id, "aria-label": "Site id to confirm" }),
      model.deleteError !== null && h.p.class("text-sm text-bad").attr("role", "alert").children(model.deleteError),
      h.div.children(
        h.button
          .attr("type", "button")
          .class(cls.danger)
          .disabled(!canDelete)
          .on("click", AppMessage.ClickedDeleteSite({ id: site.id }))
          .children(Icon(h, "trash"), deleting ? "Deleting…" : "Delete site")
      )
    )
  ]
}

// Top bar and page head

const Brand = (h: H) =>
  h.span.class("mr-2 flex items-center gap-2 text-[17px] font-bold tracking-tight").children(
    Logo(h, "size-8"),
    "smolstat"
  )

interface Busy {
  readonly saving: boolean
  readonly updating: boolean
  readonly deleting: boolean
}

// `views` is the tab list, drawn by the caller inside the tabs.
const TopBar = (
  h: H,
  model: Model,
  sites: ReadonlyArray<Site>,
  selected: Site,
  token: string,
  busy: Busy,
  views: View.Input<AppMessage>
) =>
  h.nav.class("flex flex-wrap items-center gap-3").children(
    Brand(h),
    views,
    h.div.class("ml-auto flex items-center gap-2").children(
      Dropdown(h, {
        key: "site",
        props: {
          label: "Site",
          value: selected.id,
          items: sites.map((site) => ({ value: site.id, label: site.domain })),
          variant: "field"
        },
        onEmit: { Picked: ({ value }) => AppMessage.PickedSite({ id: value }) }
      }),
      TopBarDialog(
        h,
        model,
        { name: "setup", icon: "info", label: "How to send events", title: "Send events", width: "w-[min(calc(100vw-2rem),720px)]" },
        () => SetupBody(h, model, selected.id, token)
      ),
      TopBarDialog(
        h,
        model,
        { name: "settings", icon: "settings", label: "Site settings", title: "Site settings", width: "w-[min(calc(100vw-2rem),440px)]" },
        () => SiteSettingsBody(h, model, selected, busy.updating, busy.deleting)
      ),
      TopBarDialog(
        h,
        model,
        { name: "addSite", icon: "plus", label: "Add site", title: "Add a site", width: "w-[min(calc(100vw-2rem),440px)]" },
        () => [SiteForm(h, model, busy.saving, true)]
      )
    ),
    SignOutButton(h, model)
  )

const SignOutButton = (h: H, model: Model, className?: string) =>
  IconButton(h, model, {
    id: "signOut",
    label: "Sign out",
    icon: "log-out",
    onClick: AppMessage.ClickedSignOut(),
    className: className ?? false
  })

const PageHead = (h: H, model: Model, selected: Site) =>
  h.header.class("flex flex-wrap items-end justify-between gap-4").children(
    h.div.children(
      h.h1.class("text-[30px] leading-tight font-semibold tracking-tight").children(titles[model.tab]),
      h.p.class("mt-1.5 text-[17px] text-ink-2").children(subtitle(model.tab, selected.domain, model.range))
    ),
    model.tab !== "people" && model.tab !== "live" &&
      ToggleGroup(h, {
        key: "range",
        props: { value: [model.range], items: ranges.map(([range]) => ({ value: range })) },
        // Pressing the pressed range asks for none; the range stays.
        onEmit: ({ value }) => {
          const range = value[0]
          return range !== undefined && isRange(range) ? AppMessage.ClickedRange({ range }) : undefined
        },
        view: (toggleGroup) =>
          toggleGroup.root(h.div.class(cls.segmentedGroup).attr("aria-label", "Time range")).children(
            ...ranges.map(([range, info]) =>
              toggleGroup
                .item({ element: h.button.attr("type", "button").class(cls.segment(model.range === range)), value: range })
                .children(Icon(h, info.icon, "size-4"), info.label)
            )
          )
      })
  )

// A server without sites has nothing else to show, so the form is the page.
const FirstSite = (h: H, model: Model, saving: boolean) =>
  h.section.class("grid max-w-md grid-rows-[auto_1fr] rounded-2xl border border-line bg-frame px-[5px] pb-[5px]").children(
    h.header.class("flex min-h-11 items-center gap-2.5 px-3 py-2 text-ink-3").children(
      Icon(h, "plus"),
      h.h2.class("text-[15px] font-normal text-ink-2").children("Add your first site")
    ),
    h.div.class("rounded-xl border border-line bg-surface p-5 shadow-card").children(SiteForm(h, model, saving, false))
  )

const Page = (h: H, model: Model, site: Site) => {
  switch (model.tab) {
    case "overview":
      return Overview(h, {
        key: site.id,
        props: { site: site.id, domain: site.domain, range: model.range },
        onEmit: { RequestedEvent: ({ name }) => AppMessage.RequestedEventOverview({ name }) }
      })
    case "live":
      return Live(h, { key: site.id, props: { site: site.id, domain: site.domain } })
    case "events":
      return Events(h, {
        key: `${site.id}:${model.seed}`,
        props: { site: site.id, range: model.range, initialName: model.seedName, initialPerson: model.seedPerson }
      })
    case "people":
      return People(h, {
        key: site.id,
        props: { site: site.id },
        onEmit: { RequestedPerson: ({ userId }) => AppMessage.RequestedPersonPeople({ userId }) }
      })
  }
}

const closedForms = {
  formError: null,
  editDomain: null,
  editError: null,
  deleteConfirm: "",
  deleteError: null
} as const

export const AppNoDeps = AppDef.make({
  init: ({ props }) => ({
    site: null,
    range: "7d",
    tab: props.initialTab,
    seedName: "",
    seedPerson: "",
    seed: 0,
    dialog: null,
    tip: null,
    copied: null,
    draftId: "",
    draftDomain: "",
    ...closedForms
  }),
  update: ($, message) =>
    Match.valueTags(message, {
      PickedSite: ({ id }) => $.evolve({ site: id, seedName: "", seedPerson: "", ...closedForms }),
      RequestedOpenDialog: ({ dialog }) => $.evolve({ dialog, tip: null, ...closedForms }),
      RequestedCloseDialog: ({ dialog }) =>
        $.model.dialog === dialog ? $.evolve({ dialog: null, ...closedForms }) : $.evolve({}),
      RequestedOpenTip: ({ id }) => $.evolve({ tip: id }),
      RequestedCloseTip: ({ id }) => ($.model.tip === id ? $.evolve({ tip: null }) : $.evolve({})),
      ClickedCopy: ({ id, text }) => $.run(CopyText.make({ id, text })),
      Copied: ({ id }) => $.evolve({ copied: id }).run(ForgetCopied.make({ id })),
      ForgotCopied: ({ id }) => ($.model.copied === id ? $.evolve({ copied: null }) : $.evolve({})),
      ClickedRange: ({ range }) => $.evolve({ range }),
      ClickedTab: ({ tab }) =>
        (tab === "events" && $.model.tab !== "events"
          ? $.evolve({ tab, seedName: "", seedPerson: "", seed: (n) => n + 1 })
          : $.evolve({ tab })).run(WriteTabHash.make({ tab })),
      RequestedEventOverview: ({ name }) =>
        $.evolve({ tab: "events", seedName: name, seedPerson: "", seed: (n) => n + 1 }).run(WriteTabHash.make({ tab: "events" })),
      RequestedPersonPeople: ({ userId }) =>
        $.evolve({ tab: "events", seedName: "", seedPerson: userId, seed: (n) => n + 1 }).run(WriteTabHash.make({ tab: "events" })),
      UpdatedDraftId: ({ value }) => $.evolve({ draftId: value.trim().toLowerCase() }),
      UpdatedDraftDomain: ({ value }) => $.evolve({ draftDomain: value }),
      SubmittedSiteForm: () =>
        !isSiteId($.model.draftId)
          ? $.evolve({ formError: "Use lowercase letters, digits and dashes for the id" })
          : $.model.draftDomain.trim() === ""
          ? $.evolve({ formError: "Enter the domain the site runs on" })
          : $.evolve({ formError: null }).run(CreateSite.make({ site: { id: $.model.draftId, domain: $.model.draftDomain } })),
      SucceededCreateSite: ({ site }) =>
        $.evolve({ site: site.id, tab: "overview", dialog: null, draftId: "", draftDomain: "", ...closedForms }),
      FailedCreateSite: ({ reason }) => $.evolve({ formError: reason }),
      UpdatedEditDomain: ({ value }) => $.evolve({ editDomain: value }),
      SubmittedEditForm: ({ id }) =>
        // Nothing typed means nothing changed, so the dialog just closes.
        $.model.editDomain === null
          ? $.evolve({ dialog: null, ...closedForms })
          : $.model.editDomain.trim() === ""
          ? $.evolve({ editError: "Enter the domain the site runs on" })
          : $.evolve({ editError: null }).run(UpdateSite.make({ id, domain: $.model.editDomain })),
      SucceededUpdateSite: () => $.evolve({ dialog: null, ...closedForms }),
      FailedUpdateSite: ({ reason }) => $.evolve({ editError: reason }),
      UpdatedDeleteConfirm: ({ value }) => $.evolve({ deleteConfirm: value }),
      ClickedDeleteSite: ({ id }) =>
        $.model.deleteConfirm.trim() === id
          ? $.evolve({ deleteError: null }).run(DeleteSite.make({ id }))
          : $.evolve({}),
      // The site list reloads; with no site picked the first one shows.
      SucceededDeleteSite: () => $.evolve({ site: null, dialog: null, ...closedForms }),
      FailedDeleteSite: ({ reason }) => $.evolve({ deleteError: reason }),
      ClickedSignOut: () => $.run(SignOut.make({})),
      SignedOut: () => $.evolve({})
    }),
  view: (h, model) => {
    const busy: Busy = {
      saving: h.isRunning(CreateSite),
      updating: h.isRunning(UpdateSite),
      deleting: h.isRunning(DeleteSite)
    }
    const shell = h.main.class("mx-auto grid max-w-[1280px] grid-cols-[minmax(0,1fr)] gap-[22px] px-4 pt-6 pb-16 sm:pt-8")
    return AsyncResult.match(h.queries.sites, {
      onInitial: () => shell.children(h.p.class("text-ink-2").children("Loading…")),
      onFailure: () => shell.children(h.p.class("text-bad").children("Couldn't reach the server.")),
      onSuccess: ({ value: sites }) => {
        const selected = sites.find((site) => site.id === model.site) ?? sites[0]
        if (selected === undefined) {
          return shell.children(
            h.nav.class("flex items-center gap-3").children(Brand(h), SignOutButton(h, model, "ml-auto")),
            FirstSite(h, model, busy.saving)
          )
        }
        const token = AsyncResult.match(h.queries.token, {
          onInitial: () => "…",
          onFailure: () => "<API token>",
          onSuccess: ({ value }) => value
        })
        // The views are tabs: the list sits in the top bar, the page is the panel.
        return Tabs(h, {
          key: "views",
          props: { value: model.tab, tabs: tabs.map(([tab]) => ({ value: tab })) },
          onEmit: { Selected: ({ value }) => (isTab(value) ? AppMessage.ClickedTab({ tab: value }) : undefined) },
          view: (viewTabs) =>
            viewTabs.root(shell).children(
              TopBar(
                h,
                model,
                sites,
                selected,
                token,
                busy,
                viewTabs.list(h.div.class(cls.segmentedGroup).attr("aria-label", "Views")).children(
                  ...tabs.map(([tab, label, icon]) =>
                    viewTabs
                      .tab({ element: h.button.attr("type", "button").class(cls.segment(model.tab === tab)), value: tab })
                      .children(Icon(h, icon, "size-4"), label)
                  )
                )
              ),
              PageHead(h, model, selected),
              viewTabs.panel({ element: h.div.class("grid min-w-0 gap-[22px] outline-none"), value: model.tab })?.children(
                Page(h, model, selected)
              )
            )
        })
      }
    })
  }
})

export const App = AppNoDeps.pipe(
  Component.provide(Layer.mergeAll(ListSites.layer, GetToken.layer, CreateSite.layer, UpdateSite.layer, DeleteSite.layer, SignOut.layer))
)
