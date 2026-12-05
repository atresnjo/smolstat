// What the page shows first: the form that creates the admin account, the
// sign-in form, or the dashboard.
import { Command, Component, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Input } from "@effect/ui-kit"
import { Effect, Layer, Match, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Password } from "../shared/Api.ts"
import { App } from "./App.ts"
import { DashboardRoute } from "./routes.ts"
import { ApiClient, AuthTag, GetAuth } from "./queries.ts"
import { cls, Logo } from "./ui.ts"

export const GateMessage = UiSchema.TaggedEnum({
  UpdatedToken: { value: Schema.String },
  UpdatedPassword: { value: Schema.String },
  UpdatedRepeat: { value: Schema.String },
  SubmittedSetup: {},
  SubmittedSignIn: {},
  Succeeded: {},
  Failed: { reason: Schema.String }
})
type GateMessage = typeof GateMessage.Type

const tooMany = (seconds: number) =>
  `Too many attempts. Try again in ${Math.max(1, Math.ceil(seconds / 60))} minutes.`

export class SetUp extends Command.Service<SetUp>()("smolstat/SetUp", {
  args: { token: Schema.String, password: Schema.String },
  success: GateMessage,
  invalidates: () => [AuthTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return (payload) =>
        client.auth.setup({ payload }).pipe(
          Effect.match({
            onSuccess: () => GateMessage.Succeeded(),
            onFailure: (error) =>
              GateMessage.Failed({
                reason: error._tag === "InvalidCredentials"
                  ? "That isn't the setup token"
                  : error._tag === "SetupClosed"
                  ? "The admin account already exists. Reload to sign in."
                  : error._tag === "TooManyAttempts"
                  ? tooMany(error.retryAfterSeconds)
                  : "The account couldn't be created"
              })
          })
        )
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

export class SignIn extends Command.Service<SignIn>()("smolstat/SignIn", {
  args: { password: Schema.String },
  success: GateMessage,
  invalidates: () => [AuthTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient
      return (payload) =>
        client.auth.login({ payload }).pipe(
          Effect.match({
            onSuccess: () => GateMessage.Succeeded(),
            onFailure: (error) =>
              GateMessage.Failed({
                reason: error._tag === "InvalidCredentials"
                  ? "Wrong password"
                  : error._tag === "TooManyAttempts"
                  ? tooMany(error.retryAfterSeconds)
                  : "Couldn't sign in"
              })
          })
        )
    })
  ).pipe(Layer.provide(ApiClient.layer))
}

const isPassword = Schema.is(Password)

const GateDef = Html.component({
  name: "Gate",
  // The route at load, which the App takes over once signed in.
  props: Schema.Struct({ route: DashboardRoute }),
  model: Schema.Struct({
    token: Schema.String,
    password: Schema.String,
    repeat: Schema.String,
    error: Schema.NullOr(Schema.String)
  }),
  message: GateMessage,
  queries: { auth: { query: GetAuth, args: () => ({}) } }
})

type H = Html.H<GateMessage>
type Model = typeof GateDef.model.Type

const Brand = (h: H) =>
  h.span.class("flex items-center gap-2 text-sm font-semibold").children(
    Logo(h, "size-6"),
    "smolstat"
  )

interface FieldOptions {
  readonly name: string
  readonly label: string
  readonly autocomplete: string
  readonly value: string
  readonly autofocus?: boolean
  readonly onInput: (value: string) => GateMessage
}

const Field = (h: H, field: FieldOptions, busy: boolean) =>
  h.div.key(field.name).class("flex flex-col gap-1.5").children(
    h.label.attr("for", field.name).class("text-xs text-ink-2").children(field.label),
    Input(h, { props: { value: field.value, disabled: busy }, onUpdate: ({ value }) => field.onInput(value) })
      .id(field.name)
      .class(cls.input, "w-full text-[13.5px] shadow-card")
      .attrs({ type: "password", name: field.name, autocomplete: field.autocomplete, required: "" })
      .attrs(field.autofocus === true ? { autofocus: "" } : {})
  )

interface AuthFormOptions {
  // The headline, and the quieter sentence that finishes it.
  readonly title: string
  readonly lead: string
  readonly hint: string
  readonly fields: ReadonlyArray<FieldOptions>
  readonly submit: string
  readonly busy: boolean
  readonly error: string | null
  readonly onSubmit: GateMessage
}

// The page for signing in and for creating the account: the brand in the
// corner and one centred form with a headline.
const AuthForm = (h: H, options: AuthFormOptions) =>
  h.div.class("flex min-h-dvh flex-col p-3").children(
    h.div.class("flex h-9 items-center px-6 pt-2").children(Brand(h)),
    h.main.class("flex flex-1 items-center justify-center px-3").children(
      h.form
        .class("w-full max-w-[400px] py-8 motion-safe:animate-step-in")
        .attr("aria-label", options.title)
        .on("submit", options.onSubmit)
        .children(
          h.h1.class("mb-6 text-[22px] leading-[1.36] font-semibold tracking-[-0.016em]").children(
            `${options.title} `,
            h.span.class("font-medium text-ink-3").children(options.lead)
          ),
          h.div.class("flex flex-col gap-3.5").children(
            // Password managers file the password under this name.
            h.input.class("hidden").attrs({ type: "text", name: "username", autocomplete: "username", readonly: "" }).value("admin"),
            ...options.fields.map((field) => Field(h, field, options.busy))
          ),
          options.error !== null &&
            h.div.attr("role", "alert").class("mt-4 rounded-[10px] bg-bad-soft px-3 py-2.5 text-[13px] text-bad").children(options.error),
          h.div.class("mt-6 flex items-center gap-3").children(
            h.button
              .attr("type", "submit")
              .class(
                "inline-flex h-[34px] cursor-pointer items-center justify-center gap-[7px] rounded-[9px] border border-ink bg-ink px-3.5 text-sm font-medium text-page shadow-card transition-opacity hover:opacity-90 active:translate-y-px disabled:pointer-events-none disabled:opacity-45"
              )
              .disabled(options.busy)
              .children(
                options.busy &&
                  h.span.class("inline-block size-3.5 animate-spin rounded-full border-[1.6px] border-page/30 border-t-page"),
                options.submit
              )
          ),
          h.p.class("mt-3 min-h-[18px] text-[12.5px] text-ink-2").children(options.hint)
        )
    )
  )

const SetupForm = (h: H, model: Model, busy: boolean) =>
  AuthForm(h, {
    title: "Set up smolstat.",
    lead: "Create the admin account for this server.",
    hint: "The setup token is the SETUP_TOKEN the server was started with, or the one it printed to its log.",
    fields: [
      {
        name: "setup-token",
        label: "Setup token",
        autocomplete: "off",
        value: model.token,
        autofocus: true,
        onInput: (value) => GateMessage.UpdatedToken({ value })
      },
      {
        name: "new-password",
        label: "Password, 10 characters or more",
        autocomplete: "new-password",
        value: model.password,
        onInput: (value) => GateMessage.UpdatedPassword({ value })
      },
      {
        name: "repeat-password",
        label: "Password again",
        autocomplete: "new-password",
        value: model.repeat,
        onInput: (value) => GateMessage.UpdatedRepeat({ value })
      }
    ],
    submit: "Create account",
    busy,
    error: model.error,
    onSubmit: GateMessage.SubmittedSetup()
  })

const SignInForm = (h: H, model: Model, busy: boolean) =>
  AuthForm(h, {
    title: "Welcome back.",
    lead: "Sign in to see who visited.",
    hint: "This browser stays signed in for 30 days.",
    fields: [
      {
        name: "password",
        label: "Password",
        autocomplete: "current-password",
        value: model.password,
        autofocus: true,
        onInput: (value) => GateMessage.UpdatedPassword({ value })
      }
    ],
    submit: "Sign in",
    busy,
    error: model.error,
    onSubmit: GateMessage.SubmittedSignIn()
  })

const Note = (h: H, tone: string, text: string) =>
  h.main.class("mx-auto max-w-[1280px] px-4 pt-8").children(h.p.class(tone).children(text))

export const GateNoDeps = GateDef.make({
  init: () => ({ token: "", password: "", repeat: "", error: null }),
  update: ($, message) =>
    Match.valueTags(message, {
      UpdatedToken: ({ value }) => $.evolve({ token: value.trim() }),
      UpdatedPassword: ({ value }) => $.evolve({ password: value }),
      UpdatedRepeat: ({ value }) => $.evolve({ repeat: value }),
      SubmittedSetup: () =>
        !isPassword($.model.password)
          ? $.evolve({ error: "Use a password of 10 characters or more" })
          : $.model.password !== $.model.repeat
          ? $.evolve({ error: "The two passwords differ" })
          : $.evolve({ error: null }).run(SetUp.make({ token: $.model.token, password: $.model.password })),
      SubmittedSignIn: () => $.evolve({ error: null }).run(SignIn.make({ password: $.model.password })),
      // The password leaves the page's memory once it has done its job.
      Succeeded: () => $.evolve({ token: "", password: "", repeat: "", error: null }),
      Failed: ({ reason }) => $.evolve({ error: reason })
    }),
  view: (h, model) =>
    AsyncResult.match(h.queries.auth, {
      onInitial: () => Note(h, "text-ink-2", "Loading…"),
      onFailure: () => Note(h, "text-bad", "Couldn't reach the server."),
      onSuccess: ({ value: state }) =>
        state === "setup"
          ? SetupForm(h, model, h.isRunning(SetUp))
          : state === "signedOut"
          ? SignInForm(h, model, h.isRunning(SignIn))
          : App(h, { key: "app", props: { route: h.props.route } })
    })
})

export const Gate = GateNoDeps.pipe(Component.provide(Layer.mergeAll(GetAuth.layer, SetUp.layer, SignIn.layer)))
