// End-to-end check of a built smolstat: sign up, add a site, send events and
// read them back through every surface (live stream, stats, events, MCP).
//
//   bun scripts/smoke.ts dist/smolstat           starts the binary on a fresh database
//   bun scripts/smoke.ts --url http://host:3000   checks a running server; needs SETUP_TOKEN
//
// CI runs it against the compiled binary and the Docker image.
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Event as RevenueCatEvent } from "../src/server/RevenueCat.ts"

const args = process.argv.slice(2)
const urlFlag = args.indexOf("--url")
const binary = urlFlag === -1 ? args[0] : undefined
if (binary === undefined && urlFlag === -1) throw new Error("Pass a binary path or --url <base>")

const setupToken = process.env.SETUP_TOKEN ?? `smoke-${crypto.randomUUID()}`
const port = 3900 + Math.floor(Math.random() * 90)
const base = urlFlag === -1 ? `http://127.0.0.1:${port}` : args[urlFlag + 1]!

let server: ReturnType<typeof Bun.spawn> | undefined

// A stand-in for RevenueCat's API v2, for the binary's API-key reads: one
// project for the key "sk_smoke_good", 401 for any other.
const revenueCatApi = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    if (request.headers.get("authorization") !== "Bearer sk_smoke_good") {
      return Response.json({ type: "authentication_error", message: "Invalid API key" }, { status: 401 })
    }
    const path = new URL(request.url).pathname
    if (path === "/projects") return Response.json({ object: "list", items: [{ object: "project", id: "proj_smoke", name: "Smoke app" }] })
    if (path === "/projects/proj_smoke/metrics/overview") {
      const metric = (id: string, name: string, period: string, value: number) =>
        ({ object: "overview_metric", id, name, description: name, unit: "$", period, value, last_updated_at: Date.now() - 60_000 })
      return Response.json({
        object: "overview_metrics",
        currency: "USD",
        metrics: [
          metric("mrr", "MRR", "P28D", 1234.5),
          metric("revenue", "Revenue", "P28D", 4321),
          metric("active_subscriptions", "Active Subscriptions", "P0D", 42),
          metric("active_trials", "Active Trials", "P0D", 7)
        ]
      })
    }
    return Response.json({ type: "resource_missing", message: "Not found" }, { status: 404 })
  }
})
let dir: string | undefined
let failed = false

const step = async (name: string, run: () => Promise<void>) => {
  const started = performance.now()
  try {
    await run()
    console.log(`ok   ${name} (${Math.round(performance.now() - started)}ms)`)
  } catch (error) {
    failed = true
    console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
}

const expectStatus = (response: Response, status: number, what: string) => {
  if (response.status !== status) throw new Error(`${what}: expected ${status}, got ${response.status}`)
}

const waitFor = async (check: () => Promise<boolean>, what: string, ms = 10_000) => {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (await check().catch(() => false)) return
    await Bun.sleep(100)
  }
  throw new Error(`timed out waiting for ${what}`)
}

// What the tracker script posts.
interface Beacon {
  readonly s: string
  readonly n: string
  readonly u?: string
  readonly r?: string
  readonly i?: string
  readonly p?: Readonly<Record<string, string | number | boolean>>
  readonly v?: string
  readonly o?: string
  readonly d?: string
}

const browser = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
let cookie = ""
const api = (path: string, init: RequestInit = {}) =>
  fetch(`${base}${path}`, { ...init, headers: { cookie, "content-type": "application/json", ...init.headers } })

try {
  if (binary !== undefined) {
    dir = await mkdtemp(join(tmpdir(), "smolstat-smoke-"))
    server = Bun.spawn([binary], {
      env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DATABASE_PATH: join(dir, "smoke.db"), SETUP_TOKEN: setupToken,
        REVENUECAT_API_URL: `http://127.0.0.1:${revenueCatApi.port}` },
      stdout: "inherit",
      stderr: "inherit"
    })
  }

  await step("health", () => waitFor(async () => (await fetch(`${base}/health`)).ok, "/health"))

  await step("dashboard and tracker script are served", async () => {
    const page = await fetch(`${base}/`)
    expectStatus(page, 200, "/")
    if (!(await page.text()).includes("<script")) throw new Error("/ has no script tag")
    const script = await fetch(`${base}/script.js`)
    expectStatus(script, 200, "/script.js")
  })

  await step("the API needs a session", async () => {
    expectStatus(await fetch(`${base}/api/sites`), 401, "/api/sites signed out")
    expectStatus(await fetch(`${base}/api/live/smoke`), 401, "/api/live signed out")
  })

  await step("create the admin and sign in", async () => {
    const response = await api("/api/auth/setup", {
      method: "POST",
      body: JSON.stringify({ token: setupToken, password: "smoke-test-password" })
    })
    expectStatus(response, 204, "setup")
    cookie = response.headers.getSetCookie()[0]?.split(";")[0] ?? ""
    const state = await (await api("/api/auth")).json()
    if (state.state !== "signedIn") throw new Error(`auth state is ${state.state}`)
  })

  await step("add a site", async () => {
    const response = await api("/api/sites", { method: "POST", body: JSON.stringify({ id: "smoke", domain: "smoke.test" }) })
    expectStatus(response, 200, "create site")
  })

  // Opened before the events, so it sees them arrive.
  const live = await api("/api/live/smoke", { headers: { accept: "text/event-stream" } })
  const frames = live.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffered = ""
  const nextSnapshot = async () => {
    while (true) {
      const end = buffered.indexOf("\n\n")
      if (end !== -1) {
        const message = buffered.slice(0, end)
        buffered = buffered.slice(end + 2)
        const data = message.split("\n").find((line) => line.startsWith("data: "))
        if (data !== undefined) return JSON.parse(data.slice(6))
        continue
      }
      const { value, done } = await frames.read()
      if (done) throw new Error("the live stream ended")
      buffered += value
    }
  }

  await step("live stream opens with an empty site", async () => {
    expectStatus(live, 200, "/api/live")
    if (!live.headers.get("content-type")?.startsWith("text/event-stream")) throw new Error("not an event stream")
    const first = await nextSnapshot()
    if (first.visitors !== 0) throw new Error(`expected 0 live visitors, got ${first.visitors}`)
  })

  await step("ingest takes events and drops what it should", async () => {
    const send = (body: Beacon, agent = browser) =>
      fetch(`${base}/api/event`, {
        method: "POST",
        headers: { "content-type": "text/plain", "user-agent": agent, "x-forwarded-for": "10.1.2.3", "cf-ipcountry": "BA" },
        body: JSON.stringify(body)
      })
    expectStatus(await send({ s: "smoke", n: "pageview", u: "https://smoke.test/pricing", r: "https://news.ycombinator.com/" }), 202, "pageview")
    expectStatus(await send({ s: "smoke", n: "signup", u: "https://smoke.test/pricing", p: { plan: "pro" } }), 202, "custom event")
    expectStatus(await send({ s: "smoke", n: "$identify", u: "https://smoke.test/", i: "user-1", p: { email: "a@b.c" } }), 202, "identify")
    expectStatus(await send({ s: "smoke", n: "pageview" }), 400, "malformed event")
    // An app: a screen path, an install id, and the HTTP library's user agent.
    const app = "Acme/1 CFNetwork/1568.100.1 Darwin/24.0.0"
    expectStatus(await send({ s: "smoke", n: "pageview", u: "/Home", v: "install-0001", o: "ios", d: "Tablet" }, app), 202, "app screen")
    expectStatus(await send({ s: "smoke", n: "pageview", u: "//evil.test/Home", v: "install-0001" }, app), 202, "app screen off the domain")
  })

  await step("live stream shows the visitor", async () => {
    const until = Date.now() + 5_000
    while (Date.now() < until) {
      const snapshot = await nextSnapshot()
      if (snapshot.visitors === 2) {
        const person = snapshot.people.find((p: { path: string }) => p.path === "/pricing")
        if (person?.country !== "BA") throw new Error(`unexpected visitor ${JSON.stringify(snapshot.people)}`)
        const app = snapshot.people.find((p: { path: string }) => p.path === "/Home")
        if (app?.browser !== "App" || app.os !== "iOS" || app.device !== "Tablet") throw new Error(`unexpected app visitor ${JSON.stringify(app)}`)
        if (!snapshot.pings.some(([, path]: [string, string]) => path === "/pricing")) throw new Error("no ping for the pageview")
        return
      }
    }
    throw new Error("no snapshot with the visitor")
  })
  await frames.cancel()

  await step("stats, events and people read the writes", () =>
    waitFor(async () => {
      const stats = await (await api("/api/stats/smoke?range=24h")).json()
      const events = await (await api("/api/events/smoke?range=24h")).json()
      const people = await (await api("/api/people/smoke")).json()
      return stats.totals.pageviews === 2 && stats.totals.events === 1 && stats.totals.visitors === 2 &&
        stats.breakdowns.referrers.some((row: { name: string }) => row.name === "news.ycombinator.com") &&
        stats.breakdowns.os.some((row: { name: string }) => row.name === "iOS") &&
        events.total === 3 && people.total === 1
    }, "the batch writer to flush"))

  await step("payments, revenue and the all-sites summary", async () => {
    const paid = await api("/api/payments/smoke", {
      method: "POST",
      body: JSON.stringify({ id: "order-1", amount: 49.5, currency: "usd", email: "A@B.C" })
    })
    expectStatus(paid, 200, "record payment")
    expectStatus(await api("/api/payments/smoke", { method: "POST", body: JSON.stringify({ amount: 1, currency: "ZZZ" }) }), 400, "unknown currency")
    const revenue = await (await api("/api/revenue/smoke?range=24h")).json()
    if (revenue.totals[0]?.amount !== 49.5 || revenue.topCustomers[0]?.userId !== "user-1") {
      throw new Error(`unexpected revenue ${JSON.stringify(revenue)}`)
    }
    const person = await (await api("/api/people/smoke/user-1")).json()
    if (person.revenue[0]?.amount !== 49.5) throw new Error(`the payment isn't on the person: ${JSON.stringify(person)}`)
    const summary = await (await api("/api/summary?range=24h")).json()
    if (summary[0]?.id !== "smoke" || summary[0]?.totals.pageviews !== 2 || summary[0]?.revenue[0]?.amount !== 49.5) {
      throw new Error(`unexpected summary ${JSON.stringify(summary)}`)
    }
  })

  await step("an identified person's events show their email", async () => {
    const sent = await fetch(`${base}/api/event`, {
      method: "POST",
      headers: { "content-type": "text/plain", "user-agent": browser },
      body: JSON.stringify({ s: "smoke", n: "upgrade", u: "https://smoke.test/", i: "user-1" })
    })
    expectStatus(sent, 202, "identified event")
    await waitFor(async () => {
      const events = await (await api("/api/events/smoke?range=24h&name=upgrade")).json()
      return events.rows[0]?.userId === "user-1" && events.rows[0]?.email === "a@b.c"
    }, "the event with the person's email")
  })

  await step("Stripe starts disconnected and its webhook refuses unsigned calls", async () => {
    const status = await (await api("/api/stripe")).json()
    if (status.connected !== false || status.accounts?.length !== 0) throw new Error("Stripe is connected on a fresh server")
    const disconnected = await api("/api/stripe/disconnect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: "acct_none" }) })
    expectStatus(disconnected, 200, "disconnecting an account that isn't connected")
    expectStatus(await fetch(`${base}/api/stripe`), 401, "/api/stripe signed out")
    expectStatus(await fetch(`${base}/api/stripe/webhook`, { method: "POST", body: "{}" }), 404, "webhook while disconnected")
  })

  await step("RevenueCat's webhook records a purchase and its refund", async () => {
    const hook = (authorization: string, event: RevenueCatEvent) =>
      fetch(`${base}/api/revenuecat/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization },
        body: JSON.stringify({ api_version: "1.0", event })
      })
    expectStatus(await hook("Bearer x", { type: "TEST" }), 404, "webhook while disconnected")
    const status = await (await api("/api/revenuecat/connect", { method: "POST" })).json()
    if (status.connected !== true || !status.authorization?.startsWith("Bearer ")) throw new Error(`unexpected status ${JSON.stringify(status)}`)
    expectStatus(await hook("Bearer wrong", { type: "TEST" }), 401, "webhook with a wrong Authorization")
    expectStatus(await hook(status.authorization, { type: "TEST", app_id: "app1" }), 200, "test event")
    const purchase = {
      type: "INITIAL_PURCHASE",
      app_id: "app1",
      app_user_id: "user-1",
      transaction_id: "rc-1",
      product_id: "pro_monthly",
      price: 9.99,
      purchased_at_ms: Date.now(),
      environment: "PRODUCTION",
      store: "APP_STORE",
      subscriber_attributes: { smolstat_site: { value: "smoke", updated_at_ms: Date.now() } }
    }
    expectStatus(await hook(status.authorization, purchase), 200, "purchase")
    expectStatus(await hook(status.authorization, { ...purchase, environment: "SANDBOX", transaction_id: "rc-sandbox" }), 200, "sandbox purchase")
    const revenue = await (await api("/api/revenue/smoke?range=24h")).json()
    if (revenue.totals[0]?.amount !== 59.49 || revenue.payments !== 2) throw new Error(`the purchase isn't in the revenue: ${JSON.stringify(revenue)}`)
    expectStatus(
      await hook(status.authorization, { ...purchase, type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT", price: -9.99 }),
      200,
      "refund"
    )
    const refunded = await (await api("/api/revenue/smoke?range=24h")).json()
    if (refunded.totals[0]?.amount !== 49.5) throw new Error(`the refund isn't subtracted: ${JSON.stringify(refunded)}`)
    const after = await (await api("/api/revenuecat")).json()
    if (after.routes[0]?.app !== "app1" || after.lastEvent?.type !== "CANCELLATION") throw new Error(`unexpected status ${JSON.stringify(after)}`)
  })

  // Only against the binary: it reads the stand-in API above.
  if (binary !== undefined) {
    await step("a RevenueCat API key shows its project's current totals", async () => {
      const bad = await api("/api/revenuecat/keys", { method: "POST", body: JSON.stringify({ key: "sk_smoke_wrong" }) })
      expectStatus(bad, 400, "a key RevenueCat refuses")
      if (!(await bad.text()).includes("didn't accept the key")) throw new Error("the refusal doesn't say why")
      const added = await api("/api/revenuecat/keys", { method: "POST", body: JSON.stringify({ key: "sk_smoke_good" }) })
      expectStatus(added, 200, "a good key")
      const project = (await added.json()).projects[0]
      const mrr = project?.metrics.find((metric: { id: string }) => metric.id === "mrr")
      const trials = project?.metrics.find((metric: { id: string }) => metric.id === "active_trials")
      if (project?.name !== "Smoke app" || mrr?.value !== 1234.5 || mrr?.money !== true || trials?.money !== false) {
        throw new Error(`unexpected project ${JSON.stringify(project)}`)
      }
      const status = await (await api("/api/revenuecat")).json()
      if (JSON.stringify(status).includes("sk_smoke_good")) throw new Error("the status shows the key")
      if (project.seenAt !== null || !project.url.endsWith("/api/revenuecat/webhook?project=proj_smoke")) {
        throw new Error(`unexpected project webhook ${JSON.stringify(project)}`)
      }
    })

    await step("a RevenueCat project's purchases go to its product", async () => {
      expectStatus(await api("/api/sites", { method: "POST", body: JSON.stringify({ id: "smoke-app", domain: "app.smoke.test" }) }), 200, "second site")
      const { authorization } = await (await api("/api/revenuecat")).json()
      const post = (url: string, event: RevenueCatEvent) =>
        fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization }, body: JSON.stringify({ api_version: "1.0", event }) })
      const shared = `${base}/api/revenuecat/webhook`
      const own = `${shared}?project=proj_smoke`
      const purchase = (app: string, transaction: string) => ({
        type: "INITIAL_PURCHASE", app_id: app, app_user_id: "user-9", transaction_id: transaction, product_id: "pro_yearly",
        price: 20, purchased_at_ms: Date.now(), environment: "PRODUCTION", store: "APP_STORE"
      })
      // Before the project has a product, and through the shared URL: unrouted.
      expectStatus(await post(shared, purchase("app_ios", "rc-ios-1")), 200, "purchase on the shared URL")
      const picked = await api("/api/revenuecat/projects/site", { method: "PUT", body: JSON.stringify({ project: "proj_smoke", site: "smoke-app" }) })
      if ((await picked.json()).projects[0]?.site !== "smoke-app") throw new Error("the project's product didn't stick")
      // The project's own URL ties app_ios to it, which moves the earlier purchase too.
      expectStatus(await post(own, { type: "TEST", app_id: "app_ios" }), 200, "test event on the project's URL")
      expectStatus(await post(own, purchase("app_android", "rc-android-1")), 200, "purchase on the project's URL")
      const revenue = await (await api("/api/revenue/smoke-app?range=24h")).json()
      if (revenue.payments !== 2 || revenue.totals[0]?.amount !== 40) throw new Error(`the project's purchases aren't on its product: ${JSON.stringify(revenue)}`)
      const after = await (await api("/api/revenuecat")).json()
      if (after.projects[0]?.seenAt === null) throw new Error("the project's webhook isn't marked as seen")
      const ios = after.routes.find((route: { app: string }) => route.app === "app_ios")
      if (ios?.project !== "proj_smoke") throw new Error(`app_ios isn't tied to its project: ${JSON.stringify(after.routes)}`)
      const removed = await api("/api/revenuecat/projects/remove", { method: "POST", body: JSON.stringify({ project: "proj_smoke" }) })
      if ((await removed.json()).projects.length !== 0) throw new Error("the project is still there")
    })
  }

  await step("MCP answers with the API token", async () => {
    const { token } = await (await api("/api/auth/token")).json()
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } }
      })
    })
    expectStatus(response, 200, "/mcp initialize")
    if (!(await response.text()).includes("serverInfo")) throw new Error("no serverInfo in the initialize result")
    expectStatus(await fetch(`${base}/mcp`, { method: "POST" }), 401, "/mcp without a token")
  })

  if (server !== undefined) {
    await step("shuts down cleanly", async () => {
      server!.kill("SIGTERM")
      const code = await Promise.race([server!.exited, Bun.sleep(10_000).then(() => "timeout")])
      if (code === "timeout") throw new Error("still running 10s after SIGTERM")
      server = undefined
    })
  }
} catch {
  failed = true
} finally {
  server?.kill("SIGKILL")
  await revenueCatApi.stop(true)
  if (dir !== undefined) await rm(dir, { recursive: true, force: true })
}

console.log(failed ? "smoke test failed" : "smoke test passed")
process.exit(failed ? 1 : 0)
