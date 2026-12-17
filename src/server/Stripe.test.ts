import { createHmac } from "node:crypto"
import { describe, expect, test } from "bun:test"
import { routeCharge, signedBy, verifyStripeSignature } from "./Stripe.ts"

const sign = (secret: string, body: string, t: number) => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`

describe("verifyStripeSignature", () => {
  const secret = "whsec_test"
  const body = JSON.stringify({ type: "charge.succeeded" })
  const now = 1_800_000_000_000

  test("takes a fresh signature", () => {
    expect(verifyStripeSignature(secret, body, sign(secret, body, now / 1000), now)).toBe(true)
  })

  test("takes any of several v1 signatures, as while a secret rolls", () => {
    const header = `${sign("whsec_old", body, now / 1000)},v1=${sign(secret, body, now / 1000).split("v1=")[1]}`
    expect(verifyStripeSignature(secret, body, header, now)).toBe(true)
  })

  test("refuses another secret, another body, an old call and no header", () => {
    expect(verifyStripeSignature(secret, body, sign("whsec_other", body, now / 1000), now)).toBe(false)
    expect(verifyStripeSignature(secret, `${body} `, sign(secret, body, now / 1000), now)).toBe(false)
    expect(verifyStripeSignature(secret, body, sign(secret, body, now / 1000 - 301), now)).toBe(false)
    expect(verifyStripeSignature(secret, body, undefined, now)).toBe(false)
  })
})

describe("routeCharge", () => {
  const sites = [{ id: "shop", domain: "shop.com" }, { id: "blog", domain: "blog.dev" }]
  const routing = { products: new Map([["prod_a", "blog"]]), fallback: null }
  const facts = { product: null, domain: null, siteHint: null }

  test("metadata wins, then the product's route, then the checkout's domain", () => {
    expect(routeCharge({ product: "prod_a", domain: "shop.com", siteHint: "shop" }, routing, sites)).toBe("shop")
    expect(routeCharge({ ...facts, product: "prod_a", domain: "shop.com" }, routing, sites)).toBe("blog")
    expect(routeCharge({ ...facts, domain: "app.shop.com" }, routing, sites)).toBe("shop")
  })

  test("a hint or route naming no site is skipped", () => {
    expect(routeCharge({ ...facts, siteHint: "gone", domain: "blog.dev" }, routing, sites)).toBe("blog")
    expect(routeCharge({ ...facts, product: "prod_a" }, routing, [sites[0]!])).toBe("")
  })

  test("the fallback takes the rest, else it stays unrouted", () => {
    expect(routeCharge({ ...facts, domain: "elsewhere.io" }, routing, sites)).toBe("")
    expect(routeCharge({ ...facts, domain: "elsewhere.io" }, { ...routing, fallback: "shop" }, sites)).toBe("shop")
  })
})

describe("signedBy", () => {
  const now = 1_800_000_000_000
  const body = JSON.stringify({ type: "charge.succeeded" })
  const asked = { id: "acct_asked", webhookSecret: "whsec_asked" }
  const pilot = { id: "acct_pilot", webhookSecret: "whsec_pilot" }
  const polled = { id: "acct_polled", webhookSecret: null }

  test("picks the account whose secret signed the call", () => {
    expect(signedBy([asked, pilot, polled], body, sign("whsec_pilot", body, now / 1000), now)).toBe(pilot)
    expect(signedBy([asked, pilot, polled], body, sign("whsec_asked", body, now / 1000), now)).toBe(asked)
  })

  test("refuses a call no account signed", () => {
    expect(signedBy([asked, pilot], body, sign("whsec_other", body, now / 1000), now)).toBe("badSignature")
    expect(signedBy([asked, pilot], body, undefined, now)).toBe("badSignature")
  })

  test("with no webhook on any account, Stripe isn't connected", () => {
    expect(signedBy([], body, sign("whsec_asked", body, now / 1000), now)).toBe("notConnected")
    expect(signedBy([polled], body, sign("whsec_asked", body, now / 1000), now)).toBe("notConnected")
  })
})
