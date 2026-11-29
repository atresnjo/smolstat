// Measures memory and latency of a running smolstat: idle, queries, steady
// traffic, an ingest burst, and what is left once the burst has settled.
//
//   bun scripts/bench.ts <pid | docker:container> [baseUrl] [events] [--steady=<events/s>x<seconds>] [--settle=<seconds>]
//
// --steady=30x180 sends 30 events a second for three minutes before the
// burst, from a changing pool of visitors, some of them signed in. --settle
// waits after the burst and reads memory again (default 60 seconds).
//
// The API and /mcp need the admin: set SMOLSTAT_TOKEN to the server's API
// token, or SETUP_TOKEN to the one a fresh server was started with, and the
// bench creates the account with a throwaway password.
const flags = process.argv.slice(2).filter((arg) => arg.startsWith("--"))
const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
const flag = (name: string) => flags.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
const target = args[0] ?? ""
const base = args[1] ?? "http://localhost:3130"
const burst = Number(args[2] ?? 20000)
const [steadyRate = 0, steadySeconds = 0] = (flag("steady") ?? "").split("x").map(Number)
const settle = Number(flag("settle") ?? 60)

// Container memory as docker stats reports it (cgroup usage without page
// cache), or a process's resident size.
const rss = async () => {
  if (target.startsWith("docker:")) {
    const out = await Bun.$`docker stats --no-stream --format {{.MemUsage}} ${target.slice(7)}`.text()
    const [value = "0", unit = "MiB"] = out.split("/")[0]!.trim().match(/([\d.]+)\s*(\w+)/)?.slice(1) ?? []
    return Math.round(Number(value) * (unit.startsWith("G") ? 1024 : unit.startsWith("K") ? 1 / 1024 : 1))
  }
  const out = await Bun.$`ps -o rss= -p ${target}`.text()
  return Math.round(Number(out.trim()) / 1024)
}
interface Credentials {
  readonly token?: string
  readonly password: string
}
const signIn = async (): Promise<Record<string, string>> => {
  if (process.env.SMOLSTAT_TOKEN) return { authorization: `Bearer ${process.env.SMOLSTAT_TOKEN}` }
  if (!process.env.SETUP_TOKEN) return {}
  const password = "only-for-the-bench"
  const post = (path: string, body: Credentials) =>
    fetch(`${base}/api/auth/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  const created = await post("setup", { token: process.env.SETUP_TOKEN, password })
  const response = created.status === 409 ? await post("login", { password }) : created
  const cookie = response.headers.getSetCookie()[0]?.split(";")[0]
  return cookie === undefined ? {} : { cookie }
}
const auth = await signIn()

const time = async (label: string, url: string) => {
  const started = performance.now()
  const response = await fetch(url, { headers: auth })
  const body = await response.arrayBuffer()
  const ms = Math.round(performance.now() - started)
  console.log(`${label.padEnd(34)} ${String(response.status).padEnd(4)} ${String(ms).padStart(5)}ms ${String(Math.round(body.byteLength / 1024)).padStart(5)}KB  rss ${await rss()}MB`)
}

console.log(`idle                               rss ${await rss()}MB`)
for (const range of ["24h", "7d", "30d", "90d"]) await time(`stats ${range}`, `${base}/api/stats/acme?range=${range}`)
await time("stats 90d (again)", `${base}/api/stats/acme?range=90d`)
await time("events 30d", `${base}/api/events/acme?range=30d`)
await time("events 90d name+country", `${base}/api/events/acme?range=90d&name=booking_created&country=DE`)
await time("events 90d prop", `${base}/api/events/acme?range=90d&prop=plan%3Dpro`)
await time("events 90d path", `${base}/api/events/acme?range=90d&path=blog`)
await time("facets 90d", `${base}/api/events/acme/facets?range=90d`)
await time("people", `${base}/api/people/acme`)
await time("people search", `${base}/api/people/acme?q=hodzic`)

const init = await fetch(`${base}/mcp`, {
  method: "POST",
  headers: { ...auth, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bench", version: "1" } }
  })
})
const session = init.headers.get("mcp-session-id")
console.log(`mcp initialize                     ${init.status} session=${session ? "yes" : "no"}`)

const agents = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0"
]

// Steady traffic: the realistic case. Reports memory over the run and how
// long the server took to answer.
if (steadyRate > 0 && steadySeconds > 0) {
  const pages = ["/", "/pricing", "/features", "/docs/getting-started", "/blog/reduce-no-shows", "/signup"]
  let visitors = 0
  const visitor = () => {
    const n = visitors++
    return { ip: `${(n % 200) + 20}.${(n >> 8) % 250}.${n % 250}.7`, agent: agents[n % agents.length]!, user: n % 10 === 0 ? `bench-${n % 500}` : undefined }
  }
  const pool = Array.from({ length: 150 }, visitor)
  const latencies: Array<number> = []
  const samples: Array<number> = []
  const sampler = setInterval(async () => samples.push(await rss()), 5000)
  const started = performance.now()
  let sent = 0
  let failed = 0
  while (performance.now() - started < steadySeconds * 1000) {
    const due = Math.floor(((performance.now() - started) / 1000) * steadyRate)
    for (; sent < due; sent++) {
      const slot = Math.floor(Math.random() * pool.length)
      if (Math.random() < 0.2) pool[slot] = visitor()
      const { ip, agent, user } = pool[slot]!
      const roll = Math.random()
      const body = roll < 0.03 && user
        ? { s: "acme", n: "$identify", u: "https://acme.com/dashboard", i: user, p: { plan: "pro" } }
        : {
          s: "acme",
          n: roll < 0.8 ? "pageview" : "cta_click",
          u: `https://acme.com${pages[Math.floor(Math.random() * pages.length)]}${Math.random() < 0.1 ? "?utm_source=newsletter&utm_medium=email" : ""}`,
          r: Math.random() < 0.3 ? "https://www.google.com/" : undefined,
          i: user,
          p: roll >= 0.8 ? { location: "hero" } : undefined,
          l: "de-DE"
        }
      const at = performance.now()
      void fetch(`${base}/api/event`, { method: "POST", headers: { "user-agent": agent, "x-forwarded-for": ip }, body: JSON.stringify(body) })
        .then((response) => response.arrayBuffer().then(() => (response.status === 202 ? latencies.push(performance.now() - at) : failed++)))
        .catch(() => failed++)
    }
    await Bun.sleep(5)
  }
  await Bun.sleep(1500)
  clearInterval(sampler)
  samples.push(await rss())
  latencies.sort((a, b) => a - b)
  const at = (q: number) => (latencies[Math.floor(latencies.length * q)] ?? 0).toFixed(1)
  console.log(`steady ${steadyRate}/s for ${steadySeconds}s      ${sent} events from ${visitors} visitors, ${failed} failed, p50 ${at(0.5)}ms p99 ${at(0.99)}ms, rss ${Math.min(...samples)}-${Math.max(...samples)}MB, at the end ${samples.at(-1)}MB`)
}

// Ingest burst: many visitors, 64 requests in flight.
const started = performance.now()
let sent = 0
let peak = 0
const sampler = setInterval(async () => (peak = Math.max(peak, await rss())), 250)
await Promise.all(Array.from({ length: 64 }, async (_, worker) => {
  while (sent < burst) {
    const i = sent++
    await fetch(`${base}/api/event`, {
      method: "POST",
      headers: {
        "user-agent": agents[i % agents.length]!,
        "x-forwarded-for": `${(i % 200) + 20}.${(i * 7) % 250}.${worker}.${i % 250}`
      },
      body: JSON.stringify({ s: "acme", n: i % 5 === 0 ? "cta_click" : "pageview", u: `https://acme.com/${i % 7 === 0 ? "pricing" : ""}?utm_source=bench`, p: i % 5 === 0 ? { location: "hero" } : undefined, l: "de-DE" })
    })
  }
}))
const seconds = (performance.now() - started) / 1000
clearInterval(sampler)
await Bun.sleep(1500)
console.log(`ingest ${burst} events                ${Math.round(burst / seconds)}/s, peak rss ${peak}MB, after flush ${await rss()}MB`)
if (settle > 0) {
  await Bun.sleep(settle * 1000)
  console.log(`${`settled, ${settle}s later`.padEnd(34)} rss ${await rss()}MB`)
}
