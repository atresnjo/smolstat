import { expect, test } from "bun:test"
import { appAgent, hostMatches, resolveUrl } from "./Ingest.ts"

test("an app's screen path is a page on the site's domain", () => {
  const url = resolveUrl("/Settings", "acme.com")
  expect(url?.hostname).toBe("acme.com")
  expect(url?.pathname).toBe("/Settings")
  expect(resolveUrl("https://acme.com/pricing", "acme.com")?.pathname).toBe("/pricing")
  // Protocol-relative is another host, not a path.
  expect(resolveUrl("//evil.test/x", "acme.com")).toBeUndefined()
  expect(hostMatches(resolveUrl("https://evil.test/x", "acme.com")!.hostname, "acme.com")).toBe(false)
})

test("an app's OS reads the same from React Native and Swift", () => {
  const event = { s: "acme", n: "pageview", u: "/", v: "install-0001" }
  expect(appAgent({ ...event, o: "ios" })).toEqual({ browser: "App", os: "iOS", device: "Mobile" })
  expect(appAgent({ ...event, o: "iOS", d: "Tablet" })).toEqual({ browser: "App", os: "iOS", device: "Tablet" })
  expect(appAgent({ ...event, o: "android" }).os).toBe("Android")
  expect(appAgent({ ...event, o: "macos" })).toEqual({ browser: "App", os: "macOS", device: "Desktop" })
  expect(appAgent({ ...event, o: "HarmonyOS" }).os).toBe("HarmonyOS")
  expect(appAgent(event).os).toBe("Other")
})
