import { describe, expect, test } from "bun:test"
import { authorized, type Event, interpret, withProjects } from "./RevenueCat.ts"

const now = 1_800_000_000_000

const purchase: Event = {
  id: "evt-1",
  type: "INITIAL_PURCHASE",
  app_id: "app1a2b3c",
  app_user_id: "$RCAnonymousID:8b2f",
  original_app_user_id: "$RCAnonymousID:8b2f",
  aliases: ["$RCAnonymousID:8b2f", "user-42"],
  product_id: "pro_monthly",
  transaction_id: "2000000123",
  price: 9.99,
  purchased_at_ms: now - 1000,
  environment: "PRODUCTION",
  store: "APP_STORE",
  subscriber_attributes: { $email: { value: " Ana@Example.com " }, smolstat_site: { value: "acme" } }
}

describe("authorized", () => {
  test("takes the value with or without Bearer, and nothing else", () => {
    expect(authorized("rc_secret", "Bearer rc_secret")).toBe(true)
    expect(authorized("rc_secret", "rc_secret")).toBe(true)
    expect(authorized("rc_secret", "Bearer rc_other")).toBe(false)
    expect(authorized("rc_secret", "")).toBe(false)
    expect(authorized("rc_secret", undefined)).toBe(false)
  })
})

describe("interpret", () => {
  test("records a purchase in USD cents, by its first non-anonymous user", () => {
    expect(interpret(purchase, now, false)).toEqual({
      _tag: "Record",
      id: "2000000123",
      ts: now - 1000,
      amount: 999,
      userId: "user-42",
      email: "ana@example.com",
      product: "pro_monthly",
      app: "app1a2b3c",
      siteHint: "acme"
    })
    expect(interpret({ ...purchase, type: "RENEWAL", app_user_id: "user-7" }, now, false)).toMatchObject({ _tag: "Record", userId: "user-7" })
    expect(interpret({ ...purchase, type: "NON_RENEWING_PURCHASE", aliases: null }, now, false)).toMatchObject({ _tag: "Record", userId: null })
  })

  test("skips tests, sandbox, free trials and events without money", () => {
    expect(interpret({ ...purchase, type: "TEST" }, now, false)._tag).toBe("Skip")
    expect(interpret({ ...purchase, environment: "SANDBOX" }, now, false)._tag).toBe("Skip")
    expect(interpret({ ...purchase, store: "TEST_STORE" }, now, false)._tag).toBe("Skip")
    expect(interpret({ ...purchase, price: 0 }, now, false)._tag).toBe("Skip")
    expect(interpret({ ...purchase, price: null }, now, false)._tag).toBe("Skip")
    expect(interpret({ ...purchase, type: "EXPIRATION" }, now, false)._tag).toBe("Skip")
    expect(interpret({ ...purchase, type: "CANCELLATION", cancel_reason: "UNSUBSCRIBE" }, now, false)._tag).toBe("Skip")
  })

  test("leaves purchases billed through Stripe to the Stripe connection", () => {
    expect(interpret({ ...purchase, store: "STRIPE" }, now, true)._tag).toBe("Skip")
    expect(interpret({ ...purchase, store: "RC_BILLING" }, now, true)._tag).toBe("Skip")
    expect(interpret({ ...purchase, store: "STRIPE" }, now, false)._tag).toBe("Record")
    expect(interpret(purchase, now, true)._tag).toBe("Record")
  })

  test("a customer-support cancellation refunds its transaction, a reversal undoes it", () => {
    expect(interpret({ ...purchase, type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT", price: -4.5 }, now, false))
      .toEqual({ _tag: "Refund", id: "2000000123", amount: 450 })
    expect(interpret({ ...purchase, type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT", price: null }, now, false))
      .toEqual({ _tag: "Refund", id: "2000000123", amount: null })
    expect(interpret({ ...purchase, type: "REFUND_REVERSED" }, now, false)).toEqual({ _tag: "Unrefund", id: "2000000123" })
  })
})

describe("withProjects", () => {
  const projects = [{ id: "proj_a", site: "vibescan" }, { id: "proj_b", site: null }]
  const appProjects = new Map([["app_ios", "proj_a"], ["app_android", "proj_a"], ["app_web", "proj_b"]])

  test("an app follows its project's site unless it was routed by hand", () => {
    const routing = withProjects({ products: new Map([["app_android", "other"]]), fallback: "fallback" }, appProjects, projects)
    expect(routing.products.get("app_ios")).toBe("vibescan")
    expect(routing.products.get("app_android")).toBe("other")
    expect(routing.products.has("app_web")).toBe(false)
    expect(routing.fallback).toBe("fallback")
  })

  test("an app of a removed project goes back to the routes", () => {
    expect(withProjects({ products: new Map(), fallback: null }, appProjects, []).products.size).toBe(0)
  })
})
