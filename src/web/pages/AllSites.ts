// Every product (site or app) at once: a card per product with its visitors,
// trend, top events, revenue and who is on it now, and the server's Stripe
// accounts and RevenueCat connection, which feed every product's revenue and
// decide which product each payment belongs to.
import { Command, Component, UiSchema, type View as UiView } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Dialog, Input } from "@effect/ui-kit"
import { Effect, Layer, Match, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { Money, Range, RevenueCatMetric, RevenueCatProject, RevenueCatStatus, SiteSummary, StripeAccount, StripeStatus } from "../../shared/Api.ts"
import { formatMoney } from "../../shared/money.ts"
import { Dropdown } from "../Dropdown.ts"
import { ApiClient, GetRevenueCat, GetStripe, GetSummary, RevenueCatTag, RevenueTag, StripeTag } from "../queries.ts"
import { DashboardRoute } from "../routes.ts"
import {
  amountIn,
  changeTone,
  cls,
  EmptyNote,
  formatCount,
  formatRevenue,
  fullTime,
  Icon,
  Panel,
  percentChange,
  barGap,
  capitalize,
  rangeInfo,
  timeAgo
} from "../ui.ts"

const SitesRoute = DashboardRoute.subset(["Sites"])

export const AllSitesMessage = UiSchema.TaggedEnum({
  ClickedSite: { id: Schema.String },
  RequestedOpenConnect: {},
  RequestedCloseConnect: {},
  UpdatedKey: { value: Schema.String },
  SubmittedKey: {},
  SucceededConnect: {},
  FailedConnect: { reason: Schema.String },
  // Every route, with the one just picked changed.
  PickedRoutes: { routes: Schema.Array(Schema.Struct({ product: Schema.String, site: Schema.NullOr(Schema.String) })), fallback: Schema.NullOr(Schema.String) },
  ClickedSync: {},
  ClickedDisconnect: { account: Schema.String },
  ClickedConnectRevenueCat: {},
  PickedRevenueCatRoutes: {
    routes: Schema.Array(Schema.Struct({ app: Schema.String, site: Schema.NullOr(Schema.String) })),
    fallback: Schema.NullOr(Schema.String)
  },
  ClickedDisconnectRevenueCat: {},
  ToggledRevenueCatKey: {},
  UpdatedRevenueCatKey: { value: Schema.String },
  SubmittedRevenueCatKey: {},
  SucceededRevenueCatKey: {},
  FailedRevenueCatKey: { reason: Schema.String },
  ClickedRemoveProject: { project: Schema.String },
  PickedProjectSite: { project: Schema.String, site: Schema.NullOr(Schema.String) },
  ToggledWebhook: {},
  ClickedCopy: { id: Schema.String, text: Schema.String },
  Copied: { id: Schema.String },
  ForgotCopied: { id: Schema.String },
  // A command finished; the queries it invalidated bring the news.
  Finished: {}
})
type AllSitesMessage = typeof AllSitesMessage.Type

// Asks the app to open a product's overview.
export const AllSitesEvents = UiSchema.TaggedEnum({
  RequestedSite: { id: Schema.String }
})

const StripeRouteArg = Schema.Struct({ product: Schema.String, site: Schema.NullOr(Schema.String) })

export class ConnectStripe extends Command.Service<ConnectStripe>()("smolstat/ConnectStripe", {
  args: { key: Schema.String },
  success: AllSitesMessage,
  invalidates: () => [StripeTag, RevenueTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ key }) =>
        client.stripe.connect({ payload: { key } }).pipe(
          Effect.match({
            onSuccess: () => AllSitesMessage.SucceededConnect(),
            onFailure: (error) =>
              AllSitesMessage.FailedConnect({
                reason: error._tag === "StripeConnectFailed" ? error.message : "The key couldn't be checked. Try again."
              })
          })
        )
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class SaveStripeRoutes extends Command.Service<SaveStripeRoutes>()("smolstat/SaveStripeRoutes", {
  args: { routes: Schema.Array(StripeRouteArg), fallback: Schema.NullOr(Schema.String) },
  success: AllSitesMessage,
  invalidates: () => [StripeTag, RevenueTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ routes, fallback }) =>
        client.stripe.routes({ payload: { routes, fallback } }).pipe(Effect.ignore, Effect.as(AllSitesMessage.Finished()))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class SyncStripe extends Command.Service<SyncStripe>()("smolstat/SyncStripe", {
  args: {},
  success: AllSitesMessage,
  invalidates: () => [StripeTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return () => client.stripe.sync().pipe(Effect.ignore, Effect.as(AllSitesMessage.Finished()))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class DisconnectStripe extends Command.Service<DisconnectStripe>()("smolstat/DisconnectStripe", {
  args: { account: Schema.String },
  success: AllSitesMessage,
  invalidates: () => [StripeTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ account }) => client.stripe.disconnect({ payload: { account } }).pipe(Effect.ignore, Effect.as(AllSitesMessage.Finished()))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class ConnectRevenueCat extends Command.Service<ConnectRevenueCat>()("smolstat/ConnectRevenueCat", {
  args: {},
  success: AllSitesMessage,
  invalidates: () => [RevenueCatTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return () => client.revenuecat.connect().pipe(Effect.ignore, Effect.as(AllSitesMessage.Finished()))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class SaveRevenueCatRoutes extends Command.Service<SaveRevenueCatRoutes>()("smolstat/SaveRevenueCatRoutes", {
  args: {
    routes: Schema.Array(Schema.Struct({ app: Schema.String, site: Schema.NullOr(Schema.String) })),
    fallback: Schema.NullOr(Schema.String)
  },
  success: AllSitesMessage,
  invalidates: () => [RevenueCatTag, RevenueTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ routes, fallback }) =>
        client.revenuecat.routes({ payload: { routes, fallback } }).pipe(Effect.ignore, Effect.as(AllSitesMessage.Finished()))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class DisconnectRevenueCat extends Command.Service<DisconnectRevenueCat>()("smolstat/DisconnectRevenueCat", {
  args: {},
  success: AllSitesMessage,
  invalidates: () => [RevenueCatTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return () => client.revenuecat.disconnect().pipe(Effect.ignore, Effect.as(AllSitesMessage.Finished()))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class AddRevenueCatKey extends Command.Service<AddRevenueCatKey>()("smolstat/AddRevenueCatKey", {
  args: { key: Schema.String },
  success: AllSitesMessage,
  invalidates: () => [RevenueCatTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ key }) =>
        client.revenuecat.addKey({ payload: { key } }).pipe(
          Effect.match({
            onSuccess: () => AllSitesMessage.SucceededRevenueCatKey(),
            onFailure: (error) =>
              AllSitesMessage.FailedRevenueCatKey({
                reason: error._tag === "RevenueCatKeyFailed" ? error.message : "The key couldn't be checked. Try again."
              })
          })
        )
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class RemoveRevenueCatProject extends Command.Service<RemoveRevenueCatProject>()("smolstat/RemoveRevenueCatProject", {
  args: { project: Schema.String },
  success: AllSitesMessage,
  invalidates: () => [RevenueCatTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ project }) =>
        client.revenuecat.removeProject({ payload: { project } }).pipe(Effect.ignore, Effect.as(AllSitesMessage.Finished()))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class SaveProjectSite extends Command.Service<SaveProjectSite>()("smolstat/SaveProjectSite", {
  args: { project: Schema.String, site: Schema.NullOr(Schema.String) },
  success: AllSitesMessage,
  invalidates: () => [RevenueCatTag, RevenueTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return ({ project, site }) =>
        client.revenuecat.projectSite({ payload: { project, site } }).pipe(Effect.ignore, Effect.as(AllSitesMessage.Finished()))
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

// Copies a setup value. A browser that refuses leaves the button as it was.
const CopyText = Command.make("CopyText", { args: { id: Schema.String, text: Schema.String } }, ({ id, text }) =>
  Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
    Effect.as<AllSitesMessage | typeof Component.noop>(AllSitesMessage.Copied({ id })),
    Effect.catch(() => Effect.succeed(Component.noop))
  ))

// The "Copied" note goes back to "Copy" after a moment.
const ForgetCopied = Command.make("ForgetCopied", { args: { id: Schema.String } }, ({ id }) =>
  Effect.sleep("1500 millis").pipe(Effect.as(AllSitesMessage.ForgotCopied({ id }))))

const AllSitesDef = Html.component({
  name: "AllSites",
  props: Schema.Struct({ route: SitesRoute }),
  model: Schema.Struct({
    connectOpen: Schema.Boolean,
    key: Schema.String,
    connectError: Schema.NullOr(Schema.String),
    // The account whose Disconnect was clicked once: it takes a second click.
    confirmDisconnect: Schema.NullOr(Schema.String),
    confirmDisconnectRevenueCat: Schema.Boolean,
    // The RevenueCat API key form, for a project's current totals.
    revenueCatKeyOpen: Schema.Boolean,
    revenueCatKey: Schema.String,
    revenueCatKeyError: Schema.NullOr(Schema.String),
    // The project whose Remove was clicked once: it takes a second click.
    confirmRemoveProject: Schema.NullOr(Schema.String),
    // The RevenueCat webhook values, shown again after the first event hid them.
    webhookOpen: Schema.Boolean,
    // The value just copied, for its button's "Copied".
    copied: Schema.NullOr(Schema.String)
  }),
  message: AllSitesMessage,
  events: AllSitesEvents,
  queries: {
    summary: { query: GetSummary, args: ({ props }) => ({ range: props.route.search.range }) },
    stripe: { query: GetStripe, args: () => ({}) },
    revenueCat: { query: GetRevenueCat, args: () => ({}) }
  }
})

type H = Html.H<AllSitesMessage>
type Model = typeof AllSitesDef.model.Type

// Dropdown values that aren't site ids, which can't hold a colon.
const auto = ":auto"
const unrouted = ":none"

// Totals across products. Revenue adds up per currency.
const sumMoney = (lists: ReadonlyArray<ReadonlyArray<Money>>): Array<Money> => {
  const byCurrency = new Map<string, { amount: number; seen: number }>()
  for (const list of lists) {
    for (const money of list) {
      const before = byCurrency.get(money.currency)
      byCurrency.set(money.currency, { amount: (before?.amount ?? 0) + money.amount, seen: (before?.seen ?? 0) + 1 })
    }
  }
  return [...byCurrency].sort((a, b) => b[1].seen - a[1].seen).map(([currency, { amount }]) => ({ currency, amount }))
}

const ChangePill = (h: H, current: number, previous: number) => {
  const change = percentChange(current, previous)
  return h.span
    .class("inline-flex h-[22px] items-center rounded-full px-2 text-[12px] font-semibold tabular-nums", changeTone[change.direction].pill)
    .children(change.short)
}

const LiveDot = (h: H, live: number) =>
  live > 0 &&
  h.span.class("inline-flex items-center gap-1.5 text-[13px] font-medium text-good").children(
    h.span.class("relative flex size-2").children(
      h.span.class("absolute inline-flex size-full animate-ping rounded-full bg-good opacity-60 motion-reduce:hidden"),
      h.span.class("relative inline-flex size-2 rounded-full bg-good")
    ),
    `${formatCount(live)} live`
  )

const Sparkline = (h: H, summary: SiteSummary) => {
  const max = Math.max(1, ...summary.series.map((point) => point.visitors))
  return h.div.class("flex h-12 items-end", summary.series.length <= 48 ? "gap-[2px]" : barGap(summary.series.length)).attr("aria-hidden", "true").children(
    ...summary.series.map((point) =>
      h.div
        .key(point.bucket)
        .class("min-h-[2px] flex-1 rounded-t-[3px] rounded-b-[1px]", point.visitors === 0 ? "bg-mark-empty" : "bg-mark")
        .style({ height: `${(point.visitors / max) * 100}%` })
    )
  )
}

// The custom events sent most, each with how often, under the card's stats.
const TopEvents = (h: H, summary: SiteSummary) => {
  const rows = [...summary.topEvents].sort((a, b) => b.count - a.count)
  const max = Math.max(1, ...rows.map((row) => row.count))
  return h.div.class("grid content-start gap-1.5 border-t border-line pt-3").children(
    h.div.class("flex items-baseline justify-between gap-3 text-[12.5px] text-ink-3").children(
      h.span.children("Events"),
      summary.totals.events > 0 && h.span.class("tabular-nums").children(`${formatCount(summary.totals.events)} total`)
    ),
    rows.length === 0
      ? h.p.class("py-1 text-[13.5px] text-ink-3").children("No events yet")
      : h.ol.class("-mx-1.5 grid gap-[3px] text-[13.5px]").children(
        ...rows.map((row) =>
          h.li
            .key(row.name)
            .class("relative flex justify-between gap-3 overflow-hidden rounded-[6px] px-1.5 py-[3px]")
            .attr("title", `${row.count.toLocaleString("en")} times by ${row.visitors.toLocaleString("en")} visitors`)
            .children(
              h.span.class("absolute inset-y-0 left-0 rounded-[6px] bg-mark-soft").style({ width: `${(row.count / max) * 100}%` }),
              h.span.class("relative min-w-0 truncate").children(row.name),
              h.span.class("relative font-medium tabular-nums").children(formatCount(row.count))
            )
        )
      )
  )
}

const SiteCard = (h: H, summary: SiteSummary) => {
  const { totals, previous } = summary
  const main = summary.revenue[0] ?? summary.previousRevenue[0]
  const CardStat = (label: string, value: string, extra?: ReturnType<typeof ChangePill>) =>
    h.div.class("grid min-w-0 gap-0.5").children(
      h.span.class("text-[12.5px] text-ink-3").children(label),
      h.span.class("flex items-center gap-1.5 truncate text-[15px] font-semibold tabular-nums").children(value, extra)
    )
  return h.button
    .key(summary.id)
    .attr("type", "button")
    .attr("aria-label", `Open ${summary.domain}`)
    .class(
      "grid min-w-0 cursor-pointer grid-rows-[auto_1fr] rounded-2xl border border-line bg-frame px-[5px] pb-[5px] text-left transition-colors hover:border-ink-3/50"
    )
    .on("click", AllSitesMessage.ClickedSite({ id: summary.id }))
    .children(
      h.header.class("flex min-h-11 items-center gap-2 px-3 py-2").children(
        h.span.class("truncate text-[15px] font-medium text-ink").children(summary.domain),
        h.span.class("ml-auto flex-none").children(LiveDot(h, summary.live))
      ),
      // The events list takes the spare height, so the rows above line up across cards.
      h.div.class("grid grid-rows-[auto_auto_auto_1fr] gap-3 rounded-xl border border-line bg-surface p-4 shadow-card").children(
        h.div.class("flex items-end justify-between gap-3").children(
          h.div.class("grid gap-0.5").children(
            h.div.class("flex items-center gap-2").children(
              h.strong.class("text-[28px] leading-none font-semibold tracking-tight tabular-nums").children(formatCount(totals.visitors)),
              ChangePill(h, totals.visitors, previous.visitors)
            ),
            h.span.class("text-[13px] text-ink-2").children("visitors")
          )
        ),
        Sparkline(h, summary),
        h.div.class("grid grid-cols-3 gap-3 border-t border-line pt-3").children(
          CardStat("Pageviews", formatCount(totals.pageviews)),
          CardStat("Bounce", `${totals.bounceRate}%`),
          CardStat(
            "Revenue",
            main === undefined ? "–" : formatMoney(amountIn(summary.revenue, main.currency), main.currency, true),
            main === undefined ? undefined : ChangePill(h, amountIn(summary.revenue, main.currency), amountIn(summary.previousRevenue, main.currency))
          )
        ),
        TopEvents(h, summary)
      )
    )
}

const Totals = (h: H, summaries: ReadonlyArray<SiteSummary>, range: Range) => {
  const sum = (pick: (s: SiteSummary) => number) => summaries.reduce((n, s) => n + pick(s), 0)
  const revenue = sumMoney(summaries.map((s) => s.revenue))
  const previousRevenue = sumMoney(summaries.map((s) => s.previousRevenue))
  const main = revenue[0]
  const Stat = (label: string, value: string, pill?: ReturnType<typeof ChangePill> | false) =>
    h.div.class("grid min-w-0 gap-1 border-line sm:border-l sm:px-5 sm:first:border-l-0 sm:first:pl-0").children(
      h.span.class("text-sm text-ink-2").children(label),
      h.span.class("flex items-center gap-2").children(
        h.strong.class("truncate text-[24px] leading-tight font-semibold tracking-tight tabular-nums").children(value),
        pill
      )
    )
  return Panel(h, {
    icon: "grid",
    title: `${summaries.length} ${summaries.length === 1 ? "product" : "products"}`,
    aside: capitalize(rangeInfo(range).over),
    bodyClass: "grid gap-4 px-5 py-4 sm:grid-cols-4 sm:gap-0"
  }).children(
    Stat("Visitors", formatCount(sum((s) => s.totals.visitors)), ChangePill(h, sum((s) => s.totals.visitors), sum((s) => s.previous.visitors))),
    Stat("Pageviews", formatCount(sum((s) => s.totals.pageviews)), ChangePill(h, sum((s) => s.totals.pageviews), sum((s) => s.previous.pageviews))),
    Stat(
      "Revenue",
      formatRevenue(revenue, true),
      main !== undefined && ChangePill(h, main.amount, amountIn(previousRevenue, main.currency))
    ),
    Stat("Live now", formatCount(sum((s) => s.live)))
  )
}

// Stripe

const StripeMark = (h: H, size = "size-5 text-[12px]") =>
  h.span.class("grid flex-none place-items-center rounded-[5px] bg-[#635bff] font-bold text-white", size).attr("aria-hidden", "true").children("S")

const permissions = ["Charges: Read", "Invoices: Read", "Checkout Sessions: Read", "Products: Read", "Webhook Endpoints: Write"]

const ConnectSteps = (h: H, model: Model, connecting: boolean) => {
  const Step = (n: string, done: boolean, title: string, ...body: ReadonlyArray<UiView.Input<AllSitesMessage>>) =>
    h.div.class("grid grid-cols-[28px_minmax(0,1fr)] items-start gap-3").children(
      h.span
        .class("grid size-[26px] place-items-center rounded-full text-[13px] font-semibold", done ? "bg-good-soft text-good" : "bg-flat-soft text-ink-2")
        .children(done ? Icon(h, "check", "size-3.5") : n),
      h.div.class("grid min-w-0 gap-1.5").children(h.div.class("font-medium").children(title), ...body)
    )
  const typed = model.key.trim() !== ""
  return h.form
    .class("grid gap-4")
    .attr("aria-label", "Connect Stripe")
    .on("submit", AllSitesMessage.SubmittedKey())
    .children(
      Step(
        "1",
        typed,
        "Create a restricted key in Stripe",
        h.p.class("text-[14px] text-ink-2").children("Name it smolstat and give it these permissions, the rest None:"),
        h.div.class("flex flex-wrap gap-1.5").children(
          ...permissions.map((p) => h.span.key(p).class("rounded-md border border-line bg-frame px-1.5 py-px font-mono text-[12px] text-ink-2").children(p))
        ),
        h.div.class("flex flex-wrap gap-2 pt-1").children(
          h.a
            .attr("href", "https://dashboard.stripe.com/apikeys")
            .attr("target", "_blank")
            .attr("rel", "noreferrer")
            .class(cls.button, "h-9 text-[14px]")
            .children(StripeMark(h, "size-4 text-[10px]"), "Open API keys", Icon(h, "external-link", "size-3.5")),
          h.a
            .attr("href", "https://dashboard.stripe.com/test/apikeys")
            .attr("target", "_blank")
            .attr("rel", "noreferrer")
            .class(cls.button, "h-9 text-[14px] text-ink-2")
            .children("Test mode", Icon(h, "external-link", "size-3.5"))
        ),
        h.p.class("text-[13px] text-ink-3").children(
          "In a Stripe organization, switch to the account first: each account needs its own key. Add the others the same way."
        )
      ),
      Step(
        "2",
        false,
        "Paste it here",
        Input(h, { props: { value: model.key }, onUpdate: ({ value }) => AllSitesMessage.UpdatedKey({ value }) })
          .class(cls.input, "font-mono text-[13.5px]")
          .attrs({ name: "key", autocomplete: "off", spellcheck: "false", placeholder: "rk_live_…", "aria-label": "Stripe restricted key" }),
        model.connectError !== null && h.p.class("text-sm text-bad").attr("role", "alert").children(model.connectError)
      ),
      h.ul.class("grid gap-2 border-t border-line pt-4 text-[14px] text-ink-2").children(
        ...[
          "Adds a webhook, so new payments show up in seconds (when Stripe can reach this server over https)",
          "Imports the last 90 days of charges, then checks for new ones every 15 minutes",
          "Sends each charge to a product by its site metadata, its Stripe product, or the checkout's domain",
          "Links each payment to a person: userId metadata or client_reference_id, else their email"
        ].map((text) =>
          h.li.key(text).class("flex gap-2.5").children(h.span.class("flex pt-0.5 text-good").children(Icon(h, "check", "size-3.5")), text)
        )
      ),
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.button.attr("type", "submit").class(cls.primary).disabled(connecting || !typed).children(connecting ? "Connecting…" : "Connect"),
        h.button.attr("type", "button").class(cls.button).on("click", AllSitesMessage.RequestedCloseConnect()).children("Cancel"),
        h.span.class("ml-auto text-[12.5px] text-ink-3").children("The key stays on this server.")
      )
    )
}

// The connect button and the dialog it opens.
const ConnectDialog = (h: H, model: Model, connecting: boolean, label: string, triggerClass: string = cls.primary) =>
  Dialog(h, {
    key: "connect",
    props: { open: model.connectOpen },
    onEmit: {
      RequestedOpen: () => AllSitesMessage.RequestedOpenConnect(),
      RequestedClose: () => AllSitesMessage.RequestedCloseConnect(),
      Settled: () => undefined
    },
    view: (dialog) =>
      h.span.class("contents").children(
        dialog.trigger(h.button.attr("type", "button").class(triggerClass)).children(StripeMark(h, "size-4 text-[10px]"), label),
        dialog.portal(h.div)?.children(
          dialog.backdrop(
            h.div.class(
              "fixed inset-0 bg-black/40 transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
            )
          ),
          dialog.viewport(h.div.class("fixed inset-0 grid place-items-center overflow-y-auto p-4")).children(
            dialog.popup(
              h.div.class(
                "grid w-[min(calc(100vw-2rem),540px)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] rounded-2xl border border-line bg-frame px-[5px] pb-[5px] text-ink shadow-[0_24px_60px_-12px_rgb(0_0_0/0.3)] outline-none transition-[opacity,scale] duration-150 ease-out data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0"
              )
            ).children(
              h.header.class("flex min-h-11 items-center gap-2.5 px-3 py-2 text-ink-3").children(
                StripeMark(h),
                dialog.title(h.h2.class("text-[15px] font-normal text-ink-2")).children("Connect Stripe"),
                dialog.close(
                  h.button
                    .attr("type", "button")
                    .attr("aria-label", "Close")
                    .class("ml-auto grid size-7 cursor-pointer place-items-center rounded-md text-ink-3 transition-colors hover:text-ink")
                ).children(Icon(h, "x"))
              ),
              h.div.class("rounded-xl border border-line bg-surface p-5 shadow-card").children(ConnectSteps(h, model, connecting))
            )
          )
        )
      )
  })

// The providers not connected yet, each with its button.
const NotConnected = (h: H, model: Model, show: { readonly stripe: boolean; readonly revenueCat: boolean }, busy: { readonly connecting: boolean; readonly connectingRevenueCat: boolean }) =>
  Panel(h, { icon: "wallet", title: "Revenue", bodyClass: "flex flex-wrap items-center gap-4 px-5 py-4" }).children(
    h.div.class("grid min-w-0 flex-1 gap-1").children(
      h.p.class("font-medium").children("See what each app makes, and who pays"),
      h.p.class("text-[14px] text-ink-2").children(
        "One read-only key per Stripe account, and RevenueCat's webhook for in-app purchases, cover every product. Other providers can post to ",
        h.code.class("font-mono text-[13px]").children("/api/payments/:site"),
        " or call ",
        h.code.class("font-mono text-[13px]").children("smolstat.payment()"),
        "."
      )
    ),
    h.div.class("flex flex-wrap items-center gap-2").children(
      show.stripe && ConnectDialog(h, model, busy.connecting, "Connect Stripe"),
      show.revenueCat &&
        h.button
          .attr("type", "button")
          .class(show.stripe ? cls.button : cls.primary)
          .disabled(busy.connectingRevenueCat)
          .on("click", AllSitesMessage.ClickedConnectRevenueCat())
          .children(RevenueCatMark(h), busy.connectingRevenueCat ? "Connecting…" : "Connect RevenueCat")
    )
  )

const siteItems = (summaries: ReadonlyArray<SiteSummary>) => summaries.map((s) => ({ value: s.id, label: s.domain }))

interface RouteRow {
  readonly key: string
  readonly name: string
  readonly detail: string
  readonly site: string | null
  readonly payments: number
  readonly revenue: ReadonlyArray<Money>
}

interface RoutesOptions {
  // keeps the dropdowns of two tables apart
  readonly id: string
  readonly from: string
  readonly noun: readonly [one: string, many: string]
  readonly autoLabel: string
  readonly rows: ReadonlyArray<RouteRow>
  readonly fallback: string | null
  readonly unrouted: { readonly payments: number; readonly revenue: ReadonlyArray<Money> }
  // Every route, with the one just picked changed.
  readonly pick: (routes: ReadonlyArray<{ readonly key: string; readonly site: string | null }>, fallback: string | null) => AllSitesMessage
}

// Which site each product or app sends its payments to, and where the rest go.
const RoutesTable = (h: H, options: RoutesOptions, summaries: ReadonlyArray<SiteSummary>) => {
  const th = "border-b border-line px-4 py-2.5 text-left text-xs font-medium tracking-wide text-ink-3 uppercase"
  const td = "border-b border-line/70 px-4 py-2.5 align-middle"
  const sites = siteItems(summaries)
  const count = (n: number) => `${formatCount(n)} ${n === 1 ? options.noun[0] : options.noun[1]}`
  const current = options.rows.map((row) => ({ key: row.key, site: row.site }))
  const pickRoute = (key: string, value: string) =>
    options.pick(current.map((route) => (route.key === key ? { key, site: value === auto ? null : value } : route)), options.fallback)
  return h.div.class("overflow-x-auto").children(
    h.table.class("w-full min-w-[640px] border-separate border-spacing-0 text-[14px]").children(
      h.thead.children(
        h.tr.children(
          h.th.class(th).children(options.from),
          h.th.class(th, "w-[16rem]").children("Go to product"),
          h.th.class(th, "w-[10rem] text-right").children("Last 30 days")
        )
      ),
      h.tbody.children(
        ...options.rows.map((row) =>
          h.tr.key(row.key).children(
            h.td.class(td).children(
              h.div.class("truncate font-medium").children(row.name),
              h.div.class("truncate font-mono text-[12px] text-ink-3").children(row.detail)
            ),
            h.td.class(td).children(
              Dropdown(h, {
                key: `${options.id}:route:${row.key}`,
                props: {
                  label: `Product for ${row.name}`,
                  value: row.site ?? auto,
                  items: [{ value: auto, label: options.autoLabel }, ...sites],
                  variant: "field"
                },
                onEmit: { Picked: ({ value }) => pickRoute(row.key, value) }
              })
            ),
            h.td.class(td, "text-right tabular-nums").children(
              h.div.class("font-medium").children(formatRevenue(row.revenue)),
              h.div.class("text-[12.5px] text-ink-3").children(count(row.payments))
            )
          )
        ),
        h.tr.key(":rest").class(options.unrouted.payments > 0 ? "bg-bad-soft/40" : "").children(
          h.td.class(td, "border-b-0").children(
            h.div.class("font-medium").children("Everything else"),
            h.div.class("text-[12.5px]", options.unrouted.payments > 0 ? "text-bad" : "text-ink-3").children(
              options.unrouted.payments > 0
                ? `${count(options.unrouted.payments)} not on any product yet`
                : `${capitalize(options.noun[1])} nothing above sends anywhere`
            )
          ),
          h.td.class(td, "border-b-0").children(
            Dropdown(h, {
              key: `${options.id}:route:fallback`,
              props: {
                label: "Product for everything else",
                value: options.fallback ?? unrouted,
                items: [{ value: unrouted, label: "Keep unrouted" }, ...sites],
                variant: "field"
              },
              onEmit: { Picked: ({ value }) => options.pick(current, value === unrouted ? null : value) }
            })
          ),
          h.td.class(td, "border-b-0 text-right font-medium tabular-nums").children(formatRevenue(options.unrouted.revenue))
        )
      )
    )
  )
}

const stripeRoutes = (stripe: StripeStatus): RoutesOptions => {
  // With several accounts, each product says which one sells it.
  const showAccount = stripe.accounts.length > 1
  return {
    id: "stripe",
    from: "Charges from",
    noun: ["charge", "charges"],
    autoLabel: "Auto: metadata or domain",
    rows: stripe.routes.map((route) => ({
      key: route.product,
      detail: showAccount && route.account !== null ? `${route.account} · ${route.product}` : route.product,
      ...route
    })),
    fallback: stripe.fallback,
    unrouted: stripe.unrouted,
    pick: (routes, fallback) => AllSitesMessage.PickedRoutes({ routes: routes.map(({ key, site }) => ({ product: key, site })), fallback })
  }
}

const accountName = (account: StripeAccount) => account.name ?? account.id

const AccountRow = (h: H, model: Model, account: StripeAccount) => {
  const state = account.syncing
    ? `Importing… ${formatCount(account.synced)} charges`
    : account.lastSync === null
    ? "Not synced yet"
    : `Synced ${timeAgo(account.lastSync)}`
  const confirming = model.confirmDisconnect === account.id
  return h.li.key(account.id).class("grid gap-1.5 border-b border-line px-4 py-3").children(
    h.div.class("flex flex-wrap items-center gap-x-3 gap-y-1").children(
      h.div.class("grid min-w-0 gap-0.5").children(
        h.span.class("truncate font-medium").children(accountName(account)),
        account.name !== null && h.span.class("truncate font-mono text-[12px] text-ink-3").children(account.id)
      ),
      h.span.class("inline-flex items-center gap-1.5 text-[13px] font-medium", account.error === null ? "text-good" : "text-bad").children(
        h.span.class("size-2 rounded-full", account.error === null ? "bg-good" : "bg-bad"),
        account.livemode ? "Live" : "Test mode"
      ),
      h.span.class("text-[13px] text-ink-3").children(state, account.webhook ? " · webhook on" : ""),
      h.button
        .attr("type", "button")
        .attr("aria-label", confirming ? `Click again to disconnect ${accountName(account)}` : `Disconnect ${accountName(account)}`)
        .class(confirming ? cls.danger : cls.button, "ml-auto h-8 text-[13.5px]")
        .on("click", AllSitesMessage.ClickedDisconnect({ account: account.id }))
        .children(confirming ? "Click again to disconnect" : "Disconnect")
    ),
    (account.error !== null || account.webhookError !== null) &&
      h.p
        .class("flex items-start gap-2 text-[13px]", account.error !== null ? "text-bad" : "text-ink-2")
        .children(
          h.span.class("flex pt-0.5").children(Icon(h, "info", "size-3.5")),
          account.error !== null ? `The last sync failed: ${account.error}` : account.webhookError
        )
  )
}

const Connected = (h: H, model: Model, stripe: StripeStatus, summaries: ReadonlyArray<SiteSummary>, busy: { connecting: boolean; syncing: boolean }) => {
  const syncing = stripe.accounts.some((account) => account.syncing)
  const count = stripe.accounts.length
  return h.section.class("grid min-w-0 grid-rows-[auto_1fr] rounded-2xl border border-line bg-frame px-[5px] pb-[5px]").children(
    h.header.class("flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-ink-3").children(
      StripeMark(h),
      h.h2.class("text-[15px] font-normal text-ink-2").children(
        count === 1 ? `Stripe · ${accountName(stripe.accounts[0]!)}` : `Stripe · ${count} accounts`
      ),
      h.div.class("ml-auto flex items-center gap-2").children(
        h.button
          .attr("type", "button")
          .class(cls.button, "h-8 text-[13.5px]")
          .disabled(busy.syncing || syncing)
          .on("click", AllSitesMessage.ClickedSync())
          .children(Icon(h, "refresh", "size-3.5"), "Sync now"),
        ConnectDialog(h, model, busy.connecting, "Add account", `${cls.button} h-8 text-[13.5px]`)
      )
    ),
    h.div.class("grid min-w-0 rounded-xl border border-line bg-surface shadow-card").children(
      h.ul.attr("aria-label", "Stripe accounts").children(...stripe.accounts.map((account) => AccountRow(h, model, account))),
      stripe.routes.length === 0 && stripe.unrouted.payments === 0
        ? h.div.class("grid gap-1 px-4 py-6 text-center").children(
          h.p.class("font-medium").children(syncing ? "Importing your charges…" : "No charges in the last 90 days"),
          h.p.class("text-[14px] text-ink-2").children(
            "Charges go to the product named by their site metadata, or the one whose domain the checkout ran on. Stripe products show here to route by hand."
          )
        )
        : RoutesTable(h, stripeRoutes(stripe), summaries)
    )
  )
}

// RevenueCat

const RevenueCatMark = (h: H, size = "size-5 text-[9px]") =>
  h.span.class("grid flex-none place-items-center rounded-[5px] bg-[#f2545b] font-bold text-white", size).attr("aria-hidden", "true").children("RC")

const storeNames = new Map([
  ["APP_STORE", "App Store"],
  ["MAC_APP_STORE", "Mac App Store"],
  ["PLAY_STORE", "Google Play"],
  ["AMAZON", "Amazon Appstore"],
  ["STRIPE", "Stripe"],
  ["RC_BILLING", "Web Billing"],
  ["PADDLE", "Paddle"],
  ["ROKU", "Roku"],
  ["PROMOTIONAL", "Promotional"],
  ["TEST_STORE", "Test Store"]
])
const storeName = (store: string | null) =>
  store === null ? "App" : storeNames.get(store) ?? capitalize(store.toLowerCase().replaceAll("_", " "))

const revenueCatRoutes = (revenueCat: RevenueCatStatus): RoutesOptions => ({
  id: "revenuecat",
  from: "Purchases from",
  noun: ["purchase", "purchases"],
  autoLabel: "Auto: smolstat_site attribute",
  rows: revenueCat.routes.map((route) => ({ key: route.app, name: storeName(route.store), detail: route.app, ...route })),
  fallback: revenueCat.fallback,
  unrouted: revenueCat.unrouted,
  pick: (routes, fallback) => AllSitesMessage.PickedRevenueCatRoutes({ routes: routes.map(({ key, site }) => ({ app: key, site })), fallback })
})

// A value to paste elsewhere, with a copy button.
const CopyField = (h: H, model: Model, id: string, label: string, text: string) => {
  const copied = model.copied === id
  return h.div.key(id).class("grid min-w-0 gap-1").children(
    h.span.class("text-[12.5px] text-ink-3").children(label),
    h.div.class("flex min-w-0 items-center gap-2").children(
      h.code.class("min-w-0 flex-1 truncate rounded-[10px] border border-line bg-frame px-3 py-2 font-mono text-[13px]").attr("title", text).children(text),
      h.button
        .attr("type", "button")
        .attr("aria-label", copied ? `${label} copied` : `Copy ${label}`)
        .class(cls.button, "h-9 flex-none text-[13.5px]", copied ? "text-mark" : "text-ink-2")
        .on("click", AllSitesMessage.ClickedCopy({ id, text }))
        .children(Icon(h, copied ? "check" : "copy", "size-3.5"), copied ? "Copied" : "Copy")
    )
  )
}

const periodNames = new Map([["P0D", "now"], ["P28D", "last 28 days"]])

const MetricTile = (h: H, metric: RevenueCatMetric, currency: string) =>
  h.div.key(metric.id).class("grid min-w-0 gap-0.5 rounded-xl border border-line bg-frame px-3 py-2.5").attr("title", metric.description ?? metric.name).children(
    h.span.class("truncate text-[12.5px] text-ink-3").children(
      metric.name,
      metric.period !== null && periodNames.has(metric.period) && h.span.class("text-ink-3/80").children(` · ${periodNames.get(metric.period)}`)
    ),
    h.span.class("truncate text-[20px] font-semibold tabular-nums").children(
      metric.money ? formatMoney(metric.value, currency) : formatCount(metric.value)
    )
  )

const webhookNote = "Purchases count in USD, before the store's cut."

// A project's webhook values: its own URL, so its purchases are known to be its.
const ProjectWebhook = (h: H, model: Model, project: RevenueCatProject, authorization: string) =>
  h.div.class("grid gap-2.5").children(
    h.p.class("text-[14px] text-ink-2").children(
      `In RevenueCat, open ${project.name} → Integrations → Webhooks, add a configuration with these two values, and send a test event. ${webhookNote}`
    ),
    h.div.class("grid gap-3 sm:grid-cols-2").children(
      CopyField(h, model, `revenuecat:url:${project.id}`, "Webhook URL", project.url),
      CopyField(h, model, `revenuecat:authorization:${project.id}`, "Authorization header", authorization)
    )
  )

// A project: the product its purchases go to, its webhook until it is set up,
// and its current totals.
const ProjectTotals = (h: H, model: Model, project: RevenueCatProject, authorization: string, summaries: ReadonlyArray<SiteSummary>) => {
  const confirming = model.confirmRemoveProject === project.id
  const waiting = project.seenAt === null
  return h.div.key(project.id).class("grid gap-3 border-b border-line px-4 py-3.5 last:border-b-0").children(
    h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
      h.div.class("grid min-w-0 gap-0.5").children(
        h.span.class("truncate font-medium").children(project.name),
        h.span.class("inline-flex items-center gap-1.5 text-[13px]", waiting ? "text-ink-3" : "text-good").children(
          h.span.class("size-1.5 rounded-full", waiting ? "bg-ink-3" : "bg-good"),
          waiting
            ? "Webhook not set up yet"
            : h.span.attr("title", fullTime(project.seenAt!)).children(`Webhook connected · last event ${timeAgo(project.seenAt!)}`)
        )
      ),
      h.div.class("ml-auto flex items-center gap-2").children(
        h.span.class("text-[13.5px] text-ink-3").children("Purchases go to"),
        h.div.class("w-56").children(
          Dropdown(h, {
            key: `revenuecat:project:${project.id}`,
            props: {
              label: `Product for ${project.name}`,
              value: project.site ?? auto,
              items: [{ value: auto, label: "Pick a product" }, ...siteItems(summaries)],
              variant: "field"
            },
            onEmit: { Picked: ({ value }) => AllSitesMessage.PickedProjectSite({ project: project.id, site: value === auto ? null : value }) }
          })
        ),
        h.button
          .attr("type", "button")
          .attr("aria-label", confirming ? `Click again to remove ${project.name}'s key` : `Remove ${project.name}'s key`)
          .class(confirming ? cls.danger : cls.button, "h-9 text-[13.5px]")
          .on("click", AllSitesMessage.ClickedRemoveProject({ project: project.id }))
          .children(confirming ? "Click again to remove" : "Remove key")
      )
    ),
    (waiting || model.webhookOpen) && ProjectWebhook(h, model, project, authorization),
    project.metrics.length > 0 &&
      h.div.class("grid gap-1.5").children(
        h.div.class("grid grid-cols-2 gap-2 sm:grid-cols-4").children(
          // MRR and revenue first, the counts after, each in RevenueCat's order
          ...[...project.metrics].sort((a, b) => Number(b.money) - Number(a.money)).map((metric) => MetricTile(h, metric, project.currency))
        ),
        project.updatedAt !== null &&
          h.p.class("text-[12.5px] text-ink-3").attr("title", fullTime(project.updatedAt)).children(`From RevenueCat, updated ${timeAgo(project.updatedAt)}`)
      ),
    project.metrics.length === 0 && project.error === null && h.p.class("text-[13px] text-ink-3").children("Reading the totals…"),
    project.error !== null &&
      h.p.class("flex items-start gap-2 text-[13px] text-bad").children(h.span.class("flex pt-0.5").children(Icon(h, "info", "size-3.5")), project.error)
  )
}

const RevenueCatKeyForm = (h: H, model: Model, adding: boolean) =>
  h.form
    .class("grid gap-2.5 border-b border-line px-4 py-3.5")
    .attr("aria-label", "Add a RevenueCat API key")
    .on("submit", AllSitesMessage.SubmittedRevenueCatKey())
    .children(
      h.p.class("text-[14px] text-ink-2").children(
        "In RevenueCat, open Project settings → API keys and create a V2 secret key with Project configuration: Projects Read and Charts & metrics: Overview Read, the rest No access. One key per project."
      ),
      h.div.class("flex flex-wrap items-center gap-2").children(
        Input(h, { props: { value: model.revenueCatKey }, onUpdate: ({ value }) => AllSitesMessage.UpdatedRevenueCatKey({ value }) })
          .class(cls.input, "min-w-0 flex-1 font-mono text-[13.5px]")
          .attrs({ name: "revenuecat-key", autocomplete: "off", spellcheck: "false", placeholder: "sk_…", "aria-label": "RevenueCat secret key" }),
        h.button
          .attr("type", "submit")
          .class(cls.primary)
          .disabled(adding || model.revenueCatKey.trim() === "")
          .children(adding ? "Checking…" : "Add key"),
        h.button.attr("type", "button").class(cls.button).on("click", AllSitesMessage.ToggledRevenueCatKey()).children("Cancel")
      ),
      model.revenueCatKeyError !== null && h.p.class("text-sm text-bad").attr("role", "alert").children(model.revenueCatKeyError),
      h.p.class("text-[12.5px] text-ink-3").children("The key stays on this server and can only read.")
    )

// A project's current MRR, revenue and subscribers, from RevenueCat's API:
// totals across its apps, including what came before the webhook.
const RevenueCatTotals = (h: H, model: Model, revenueCat: RevenueCatStatus, summaries: ReadonlyArray<SiteSummary>, adding: boolean) =>
  revenueCat.projects.length === 0 && !model.revenueCatKeyOpen
    ? h.div.class("flex flex-wrap items-center gap-3 border-b border-line px-4 py-3.5").children(
      h.p.class("min-w-0 flex-1 text-[14px] text-ink-2").children(
        "Add a project's API key to send all its purchases to a product, and to see its current MRR, revenue and subscribers."
      ),
      h.button.attr("type", "button").class(cls.button, "h-9 text-[14px]").on("click", AllSitesMessage.ToggledRevenueCatKey()).children("Add API key")
    )
    : h.div.class("contents").children(
      ...revenueCat.projects.map((project) => ProjectTotals(h, model, project, revenueCat.authorization ?? "", summaries)),
      model.revenueCatKeyOpen && RevenueCatKeyForm(h, model, adding)
    )

const RevenueCatConnected = (h: H, model: Model, revenueCat: RevenueCatStatus, summaries: ReadonlyArray<SiteSummary>, adding: boolean) => {
  const last = revenueCat.lastEvent
  const hasProjects = revenueCat.projects.length > 0
  // The shared URL is for projects without an API key: shown until its first
  // event, or, once projects have their own URLs, only on request.
  const sharedOpen = model.webhookOpen || (!hasProjects && last === null)
  const canToggle = last !== null || hasProjects
  // Apps whose purchases follow their project's product need no row.
  const following = new Set(revenueCat.projects.filter((project) => project.site !== null).map((project) => project.id))
  const routes = revenueCat.routes.filter((route) => route.site !== null || route.project === null || !following.has(route.project))
  return h.section.class("grid min-w-0 grid-rows-[auto_1fr] rounded-2xl border border-line bg-frame px-[5px] pb-[5px]").children(
    h.header.class("flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-ink-3").children(
      RevenueCatMark(h),
      h.h2.class("text-[15px] font-normal text-ink-2").children("RevenueCat"),
      last === null
        ? h.span.class("inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-2").children(
          h.span.class("size-2 rounded-full bg-ink-3"),
          "Waiting for the first event"
        )
        : h.span.class("inline-flex items-center gap-1.5 text-[13px] font-medium text-good").children(h.span.class("size-2 rounded-full bg-good"), "Connected"),
      last !== null &&
        h.span.class("min-w-0 truncate text-[13px]").attr("title", fullTime(last.at)).children(`${last.type} ${timeAgo(last.at)} · ${last.outcome}`),
      h.div.class("ml-auto flex items-center gap-2").children(
        canToggle &&
          h.button
            .attr("type", "button")
            .attr("aria-expanded", model.webhookOpen ? "true" : "false")
            .class(cls.button, "h-8 text-[13.5px]")
            .on("click", AllSitesMessage.ToggledWebhook())
            .children(model.webhookOpen ? "Hide webhook" : "Webhook"),
        hasProjects &&
          !model.revenueCatKeyOpen &&
          h.button
            .attr("type", "button")
            .class(cls.button, "h-8 text-[13.5px]")
            .on("click", AllSitesMessage.ToggledRevenueCatKey())
            .children("Add API key"),
        h.button
          .attr("type", "button")
          .class(model.confirmDisconnectRevenueCat ? cls.danger : cls.button, "h-8 text-[13.5px]")
          .on("click", AllSitesMessage.ClickedDisconnectRevenueCat())
          .children(model.confirmDisconnectRevenueCat ? "Click again to disconnect" : "Disconnect")
      )
    ),
    h.div.class("grid min-w-0 rounded-xl border border-line bg-surface shadow-card").children(
      RevenueCatTotals(h, model, revenueCat, summaries, adding),
      sharedOpen &&
        h.div.class("grid gap-3 border-b border-line px-4 py-3.5").children(
          h.p.class("text-[14px] text-ink-2").children(
            hasProjects
              ? `For a project without an API key, add a webhook with these two values instead. ${webhookNote}`
              : `In each RevenueCat project, open Integrations → Webhooks, add a configuration with these two values, and send a test event. ${webhookNote}`
          ),
          h.div.class("grid gap-3 sm:grid-cols-2").children(
            CopyField(h, model, "revenuecat:url", "Webhook URL", revenueCat.url),
            CopyField(h, model, "revenuecat:authorization", "Authorization header", revenueCat.authorization ?? "")
          )
        ),
      routes.length > 0 || revenueCat.unrouted.payments > 0
        ? RoutesTable(h, revenueCatRoutes({ ...revenueCat, routes }), summaries)
        : !hasProjects &&
          h.div.class("grid gap-1 px-4 py-6 text-center").children(
            h.p.class("font-medium").children("No purchases yet"),
            h.p.class("text-[14px] text-ink-2").children(
              "Each app shows here with its first event, to send to a product. Or set the subscriber attribute smolstat_site to the product's id in the app."
            )
          )
    )
  )
}

// The revenue connections: a panel to connect what isn't, then each one that is.
const providers = (
  h: H,
  model: Model,
  summaries: ReadonlyArray<SiteSummary>,
  stripe: StripeStatus | undefined,
  revenueCat: RevenueCatStatus | undefined,
  busy: { readonly connecting: boolean; readonly syncing: boolean; readonly connectingRevenueCat: boolean; readonly addingRevenueCatKey: boolean }
) => {
  const show = { stripe: stripe?.connected === false, revenueCat: revenueCat?.connected === false }
  return [
    (show.stripe || show.revenueCat) && NotConnected(h, model, show, busy),
    stripe?.connected === true && Connected(h, model, stripe, summaries, busy),
    revenueCat?.connected === true && RevenueCatConnected(h, model, revenueCat, summaries, busy.addingRevenueCatKey)
  ]
}

export const AllSitesNoDeps = AllSitesDef.make({
  init: () => ({
    connectOpen: false,
    key: "",
    connectError: null,
    confirmDisconnect: null,
    confirmDisconnectRevenueCat: false,
    revenueCatKeyOpen: false,
    revenueCatKey: "",
    revenueCatKeyError: null,
    confirmRemoveProject: null,
    webhookOpen: false,
    copied: null
  }),
  update: ($, message) =>
    Match.valueTags(message, {
      ClickedSite: ({ id }) => $.emit(AllSitesEvents.RequestedSite({ id })),
      RequestedOpenConnect: () => $.evolve({ connectOpen: true, connectError: null }),
      RequestedCloseConnect: () => $.evolve({ connectOpen: false, key: "", connectError: null }),
      UpdatedKey: ({ value }) => $.evolve({ key: value, connectError: null }),
      SubmittedKey: () =>
        $.model.key.trim() === ""
          ? $.evolve({ connectError: "Paste the key first" })
          : $.evolve({ connectError: null }).run(ConnectStripe.make({ key: $.model.key.trim() })),
      SucceededConnect: () => $.evolve({ connectOpen: false, key: "", connectError: null }),
      FailedConnect: ({ reason }) => $.evolve({ connectError: reason }),
      PickedRoutes: ({ routes, fallback }) => $.run(SaveStripeRoutes.make({ routes, fallback })),
      ClickedSync: () => $.run(SyncStripe.make({})),
      ClickedDisconnect: ({ account }) =>
        $.model.confirmDisconnect === account
          ? $.evolve({ confirmDisconnect: null }).run(DisconnectStripe.make({ account }))
          : $.evolve({ confirmDisconnect: account }),
      ClickedConnectRevenueCat: () => $.run(ConnectRevenueCat.make({})),
      PickedRevenueCatRoutes: ({ routes, fallback }) => $.run(SaveRevenueCatRoutes.make({ routes, fallback })),
      ClickedDisconnectRevenueCat: () =>
        $.model.confirmDisconnectRevenueCat
          ? $.evolve({ confirmDisconnectRevenueCat: false }).run(DisconnectRevenueCat.make({}))
          : $.evolve({ confirmDisconnectRevenueCat: true }),
      ToggledRevenueCatKey: () =>
        $.evolve({ revenueCatKeyOpen: !$.model.revenueCatKeyOpen, revenueCatKey: "", revenueCatKeyError: null }),
      UpdatedRevenueCatKey: ({ value }) => $.evolve({ revenueCatKey: value, revenueCatKeyError: null }),
      SubmittedRevenueCatKey: () =>
        $.model.revenueCatKey.trim() === ""
          ? $.evolve({ revenueCatKeyError: "Paste the key first" })
          : $.evolve({ revenueCatKeyError: null }).run(AddRevenueCatKey.make({ key: $.model.revenueCatKey.trim() })),
      SucceededRevenueCatKey: () => $.evolve({ revenueCatKeyOpen: false, revenueCatKey: "", revenueCatKeyError: null }),
      FailedRevenueCatKey: ({ reason }) => $.evolve({ revenueCatKeyError: reason }),
      ClickedRemoveProject: ({ project }) =>
        $.model.confirmRemoveProject === project
          ? $.evolve({ confirmRemoveProject: null }).run(RemoveRevenueCatProject.make({ project }))
          : $.evolve({ confirmRemoveProject: project }),
      PickedProjectSite: ({ project, site }) => $.run(SaveProjectSite.make({ project, site })),
      ToggledWebhook: () => $.evolve({ webhookOpen: !$.model.webhookOpen }),
      ClickedCopy: ({ id, text }) => $.run(CopyText.make({ id, text })),
      Copied: ({ id }) => $.evolve({ copied: id }).run(ForgetCopied.make({ id })),
      ForgotCopied: ({ id }) => ($.model.copied === id ? $.evolve({ copied: null }) : $.evolve({})),
      Finished: () => $.evolve({})
    }),
  view: (h, model) => {
    const busy = {
      connecting: h.isRunning(ConnectStripe),
      syncing: h.isRunning(SyncStripe),
      connectingRevenueCat: h.isRunning(ConnectRevenueCat),
      addingRevenueCatKey: h.isRunning(AddRevenueCatKey)
    }
    return AsyncResult.match(h.queries.summary, {
      onInitial: () => h.p.class("text-ink-2").children("Loading products…"),
      onFailure: () => h.p.class("text-bad").children("Couldn't load the products."),
      onSuccess: ({ value }) => {
        const sorted = [...value].sort((a, b) => b.totals.visitors - a.totals.visitors || a.domain.localeCompare(b.domain))
        return h.div.class("grid gap-[22px]").children(
          Totals(h, sorted, h.props.route.search.range),
          sorted.length === 0
            ? EmptyNote(h, "No products yet")
            : h.div.class("grid gap-4 sm:grid-cols-2 lg:grid-cols-3").children(...sorted.map((summary) => SiteCard(h, summary))),
          ...providers(
            h,
            model,
            sorted,
            Option.getOrUndefined(AsyncResult.value(h.queries.stripe)),
            Option.getOrUndefined(AsyncResult.value(h.queries.revenueCat)),
            busy
          )
        )
      }
    })
  }
})

export const AllSites = AllSitesNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetSummary.layer,
      GetStripe.layer,
      GetRevenueCat.layer,
      ConnectStripe.layer,
      SaveStripeRoutes.layer,
      SyncStripe.layer,
      DisconnectStripe.layer,
      ConnectRevenueCat.layer,
      SaveRevenueCatRoutes.layer,
      DisconnectRevenueCat.layer,
      AddRevenueCatKey.layer,
      RemoveRevenueCatProject.layer,
      SaveProjectSite.layer
    )
  )
)
