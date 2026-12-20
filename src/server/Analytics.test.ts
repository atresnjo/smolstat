import { expect, test } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { Tool } from "effect/ai"
import { Range } from "../shared/range.ts"
import { Analytics } from "./Analytics.ts"
import { Db } from "./db/Db.ts"
import { events, sessions } from "./db/schema.ts"
import { Payments } from "./Payments.ts"
import { Rollups } from "./Rollups.ts"
import { Sites } from "./Sites.ts"

process.env["DATABASE_PATH"] = ":memory:"

const TestLayer = Analytics.layer.pipe(
  Layer.provideMerge(Payments.layer),
  Layer.provideMerge(Layer.mergeAll(Sites.layer, Rollups.layer)),
  Layer.provideMerge(Db.layer)
)

const minute = 60_000

// Two visitors on one site. A Reddit visitor sees the sign-up form, signs up
// as u1 and comes back later to start checkout. A Google visitor sees the
// form and leaves. Events from before signing in carry no user id.
const seed = Effect.gen(function* () {
  const db = yield* Db
  const sites = yield* Sites
  yield* sites.create({ id: "acme", domain: "acme.com" })
  const t = Date.now() - 3 * 60 * minute
  const visit = (id: string, visitor: string, userId: string | null, startTs: number, referrer: string | null) => ({
    id,
    siteId: "acme",
    visitor,
    userId,
    startTs,
    endTs: startTs + 5 * minute,
    pageviews: 1,
    events: 2,
    entryPath: "/",
    exitPath: "/",
    referrer,
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    country: "DE",
    browser: "Chrome",
    os: "macOS",
    device: "Desktop",
    language: "de"
  })
  yield* db.insert(sessions).values([
    visit("s1", "v1", "u1", t, "reddit.com"),
    visit("s2", "v2", null, t, "google.com"),
    visit("s3", "v1", "u1", t + 90 * minute, null)
  ])
  const event = (name: string, visitor: string, sessionId: string, userId: string | null, ts: number) => ({
    siteId: "acme",
    name,
    ts,
    path: "/",
    visitor,
    sessionId,
    userId,
    country: "DE",
    browser: "Chrome",
    os: "macOS",
    device: "Desktop",
    props: null
  })
  yield* db.insert(events).values([
    event("pageview", "v1", "s1", null, t),
    event("signup_view", "v1", "s1", null, t + minute),
    event("signup", "v1", "s1", "u1", t + 2 * minute),
    event("pageview", "v2", "s2", null, t),
    event("signup_view", "v2", "s2", null, t + minute),
    event("checkout_started", "v1", "s3", "u1", t + 91 * minute)
  ])
})

const run = <A, E>(body: (analytics: Analytics["Service"]) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* seed
      return yield* body(yield* Analytics)
    }).pipe(Effect.provide(TestLayer), Effect.scoped)
  )

test("a funnel follows a visitor across signing in", () =>
  run((analytics) =>
    Effect.gen(function* () {
      const steps = yield* analytics.funnel("acme", "7d", ["signup_view", "signup", "checkout_started"])
      expect(steps).toEqual([
        { step: "signup_view", visitors: 2 },
        { step: "signup", visitors: 1 },
        { step: "checkout_started", visitors: 1 }
      ])
    })
  ))

test("events carry their visit's referrer and landing page, and filter by source", () =>
  run((analytics) =>
    Effect.gen(function* () {
      const signups = yield* analytics.events("acme", { range: "7d", name: "signup" })
      expect(signups.rows.map((row) => [row.userId, row.referrer, row.entryPath])).toEqual([["u1", "reddit.com", "/"]])
      const fromReddit = yield* analytics.events("acme", { range: "7d", name: "signup_view", source: "reddit" })
      expect(fromReddit.total).toBe(1)
      expect(fromReddit.rows[0]?.visitor).toBe("v1")
    })
  ))

test("a breakdown narrows to the visits with an event, or to a country", () =>
  run((analytics) =>
    Effect.gen(function* () {
      expect(yield* analytics.breakdown("acme", "7d", "referrers", 10, { event: "signup" })).toEqual([
        { name: "reddit.com", visitors: 1, count: 1 }
      ])
      expect(yield* analytics.breakdown("acme", "7d", "referrers", 10, { event: "signup_view" })).toHaveLength(2)
      expect(yield* analytics.breakdown("acme", "7d", "events", 10, { country: "US" })).toEqual([])
    })
  ))

test("a journey shows a person's visits from before they signed in", () =>
  run((analytics) =>
    Effect.gen(function* () {
      const journey = yield* analytics.journey("acme", { userId: "u1" }, 20)
      expect(journey.total).toBe(2)
      expect(journey.visits.map((visit) => [visit.sessionId, visit.referrer])).toEqual([["s1", "reddit.com"], ["s3", null]])
      expect(journey.visits[0]?.events.map((event) => event.name)).toEqual(["pageview", "signup_view", "signup"])
      const signup = (yield* analytics.events("acme", { range: "7d", name: "signup" })).rows[0]!
      const fromEvent = yield* analytics.journey("acme", { eventId: signup.id }, 20)
      expect(fromEvent.userId).toBe("u1")
      expect(fromEvent.visits).toHaveLength(2)
      const anonymous = yield* analytics.journey("acme", { sessionId: "s2" }, 20)
      expect(anonymous.userId).toBeNull()
      expect(anonymous.visits.map((visit) => visit.referrer)).toEqual(["google.com"])
    })
  ))

test("a range tells MCP clients its format and says what it expects when wrong", () => {
  const tool = Tool.make("t", { parameters: Schema.Struct({ range: Range }) })
  const schema = Tool.getJsonSchema(tool)
  expect(JSON.stringify(schema)).toContain("YYYY-MM-DD~YYYY-MM-DD")
  const decoded = Schema.decodeUnknownExit(Range)("2026-12-02..2026-12-20")
  expect(String(decoded)).toContain("Expected a range")
  expect(Schema.is(Range)("2026-12-02~2026-12-20")).toBe(true)
})
