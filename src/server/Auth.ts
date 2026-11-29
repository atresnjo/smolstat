import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { inArray } from "drizzle-orm"
import { Clock, Config, Context, Effect, Layer, Option, Redacted, Ref, Semaphore } from "effect"
import { InvalidCredentials, SetupClosed, TooManyAttempts } from "../shared/Api.ts"
import { Db } from "./db/Db.ts"
import { settings } from "./db/schema.ts"

// The dashboard has one account, the admin, kept in three `settings` rows:
// the password's argon2id hash, the secret that signs session cookies, and
// the bearer token for /mcp and scripts.
interface Account {
  readonly passwordHash: string
  readonly sessionSecret: string
  readonly apiToken: string
}

const keys = { passwordHash: "admin_password", sessionSecret: "session_secret", apiToken: "api_token" } as const

export const sessionDays = 30
const sessionMillis = sessionDays * 24 * 60 * 60 * 1000

// Failed sign-ins and setup attempts allowed per window, for one address and
// for everyone together. Hashing is the real brake on guessing; this keeps a
// flood of guesses from queueing up behind it.
const attemptWindowMillis = 15 * 60 * 1000
const attemptsPerAddress = 10
const attemptsOverall = 100

// OWASP's argon2id minimum (19 MiB, 2 passes) rather than Bun's default of
// 64 MiB: a sign-in must not multiply the memory of a process that idles at
// 15 MB. One hash runs at a time for the same reason.
const hashOptions = { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 } as const

const random = (bytes: number) => randomBytes(bytes).toString("base64url")

const safeEqual = (a: string, b: string) => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

const sign = (secret: string, expires: number) =>
  createHmac("sha256", secret).update(`session:${expires}`).digest("base64url")

export class Auth extends Context.Service<Auth, {
  readonly hasAccount: Effect.Effect<boolean>
  // Creates the account and returns a session, when `token` is the setup token.
  readonly setup: (
    token: string,
    password: string,
    address: string
  ) => Effect.Effect<string, InvalidCredentials | SetupClosed | TooManyAttempts>
  // Returns a session: the value of the session cookie.
  readonly login: (password: string, address: string) => Effect.Effect<string, InvalidCredentials | TooManyAttempts>
  readonly sessionValid: (session: string | undefined) => Effect.Effect<boolean>
  readonly tokenValid: (token: string) => Effect.Effect<boolean>
  readonly apiToken: Effect.Effect<Option.Option<string>>
}>()("smolstat/Auth") {
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const db = yield* Db

      const rows = yield* db
        .select({ key: settings.key, value: settings.value })
        .from(settings)
        .where(inArray(settings.key, Object.values(keys)))
        .pipe(Effect.orDie)
      const stored = new Map(rows.map((row) => [row.key, row.value]))
      const passwordHash = stored.get(keys.passwordHash)
      const sessionSecret = stored.get(keys.sessionSecret)
      const apiToken = stored.get(keys.apiToken)

      const account = yield* Ref.make<Option.Option<Account>>(
        passwordHash !== undefined && sessionSecret !== undefined && apiToken !== undefined
          ? Option.some({ passwordHash, sessionSecret, apiToken })
          : Option.none()
      )

      // Whoever opens the dashboard first could otherwise claim it. Creating
      // the account takes this token, which only the person running the
      // server has: they set it, or read it in the server's log.
      const setupToken = yield* Effect.gen(function* () {
        if (Option.isSome(yield* Ref.get(account))) return Option.none<string>()
        const configured = yield* Config.option(Config.Redacted("SETUP_TOKEN"))
        if (Option.isSome(configured)) {
          const value = Redacted.value(configured.value)
          if (value.length >= 20) {
            yield* Effect.logInfo("No admin account yet: open the dashboard and create it with SETUP_TOKEN")
            return Option.some(value)
          }
          yield* Effect.logWarning("SETUP_TOKEN is shorter than 20 characters and was ignored")
        }
        const generated = random(24)
        yield* Effect.logWarning(`No admin account yet: open the dashboard and create it with this setup token: ${generated}`)
        return Option.some(generated)
      })

      const hashing = yield* Semaphore.make(1)

      const failures = new Map<string, { count: number; until: number }>()
      const overall = "*"

      // Fails when this address, or everyone together, has used up the attempts.
      const checkAttempts = Effect.fnUntraced(function* (address: string) {
        const now = yield* Clock.currentTimeMillis
        for (const [key, limit] of [[address, attemptsPerAddress], [overall, attemptsOverall]] as const) {
          const entry = failures.get(key)
          if (entry !== undefined && entry.until > now && entry.count >= limit) {
            return yield* new TooManyAttempts({ retryAfterSeconds: Math.ceil((entry.until - now) / 1000) })
          }
        }
      })

      const recordFailure = Effect.fnUntraced(function* (address: string) {
        const now = yield* Clock.currentTimeMillis
        for (const [key, entry] of failures) {
          if (entry.until <= now) failures.delete(key)
        }
        for (const key of [address, overall]) {
          const entry = failures.get(key)
          failures.set(key, { count: (entry?.count ?? 0) + 1, until: entry?.until ?? now + attemptWindowMillis })
        }
      })

      const issue = Effect.fnUntraced(function* (secret: string) {
        const expires = (yield* Clock.currentTimeMillis) + sessionMillis
        return `${expires}.${sign(secret, expires)}`
      })

      const setup = Effect.fn("Auth.setup")(function* (token: string, password: string, address: string) {
        yield* checkAttempts(address)
        if (Option.isNone(setupToken) || Option.isSome(yield* Ref.get(account))) {
          return yield* new SetupClosed()
        }
        if (!safeEqual(token, setupToken.value)) {
          yield* recordFailure(address)
          return yield* new InvalidCredentials()
        }
        return yield* hashing.withPermits(1)(Effect.gen(function* () {
          // Checked again inside the lock: two requests with the right token
          // must not both create the account.
          if (Option.isSome(yield* Ref.get(account))) {
            return yield* new SetupClosed()
          }
          const created: Account = {
            passwordHash: yield* Effect.promise(() => Bun.password.hash(password, hashOptions)),
            sessionSecret: random(32),
            apiToken: `smolstat_${random(32)}`
          }
          yield* db
            .insert(settings)
            .values([
              { key: keys.passwordHash, value: created.passwordHash },
              { key: keys.sessionSecret, value: created.sessionSecret },
              { key: keys.apiToken, value: created.apiToken }
            ])
            .pipe(Effect.orDie)
          yield* Ref.set(account, Option.some(created))
          yield* Effect.logInfo("Admin account created")
          return yield* issue(created.sessionSecret)
        }))
      })

      const login = Effect.fn("Auth.login")(function* (password: string, address: string) {
        yield* checkAttempts(address)
        const current = yield* Ref.get(account)
        if (Option.isNone(current)) {
          return yield* new InvalidCredentials()
        }
        const matches = yield* hashing.withPermits(1)(
          Effect.promise(() => Bun.password.verify(password, current.value.passwordHash))
        )
        if (!matches) {
          yield* recordFailure(address)
          return yield* new InvalidCredentials()
        }
        return yield* issue(current.value.sessionSecret)
      })

      const sessionValid = Effect.fnUntraced(function* (session: string | undefined) {
        const current = yield* Ref.get(account)
        if (session === undefined || Option.isNone(current)) return false
        const dot = session.indexOf(".")
        const expires = Number(session.slice(0, dot))
        if (dot < 1 || !Number.isSafeInteger(expires)) return false
        return expires > (yield* Clock.currentTimeMillis) &&
          safeEqual(session.slice(dot + 1), sign(current.value.sessionSecret, expires))
      })

      const tokenValid = (token: string) =>
        Ref.get(account).pipe(
          Effect.map((current) => Option.isSome(current) && safeEqual(token, current.value.apiToken))
        )

      return Auth.of({
        hasAccount: Ref.get(account).pipe(Effect.map(Option.isSome)),
        setup,
        login,
        sessionValid,
        tokenValid,
        apiToken: Ref.get(account).pipe(Effect.map(Option.map((current) => current.apiToken)))
      })
    })
  )
}
