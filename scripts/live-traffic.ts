// Sends a steady stream of made-up visitors to a running smolstat, for
// watching the live view during development.
//
//   bun scripts/live-traffic.ts [baseUrl] [site] [domain] [visitorsPerMinute]
//
// Each visitor comes from a weighted country, reads a few pages over a minute
// or two, and sometimes sends an event. Their address is private, so the
// country comes from the cf-ipcountry header, as it would behind Cloudflare.
const base = process.argv[2] ?? "http://localhost:3000"
const site = process.argv[3] ?? "acme"
const domain = process.argv[4] ?? "acme.com"
const perMinute = Number(process.argv[5] ?? 40)

const countries: ReadonlyArray<readonly [string, number]> = [
  ["US", 30], ["DE", 10], ["GB", 8], ["IN", 7], ["BR", 6], ["FR", 5], ["JP", 5], ["CA", 4], ["AU", 3], ["NL", 3],
  ["BA", 2], ["SE", 2], ["ES", 2], ["IT", 2], ["MX", 2], ["KR", 2], ["PL", 2], ["ZA", 1], ["NG", 1], ["SG", 1],
  ["TR", 1], ["AR", 1], ["ID", 1], ["EG", 1], ["NZ", 1], ["KE", 1], ["CL", 1], ["NO", 1]
]
const agents = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0"
]
const pages = ["/", "/", "/", "/pricing", "/docs", "/docs/getting-started", "/blog", "/blog/one-binary-analytics", "/changelog", "/about"]
const referrers = ["https://news.ycombinator.com/", "https://www.google.com/", "https://github.com/", "", "", ""]

const pick = <A>(items: ReadonlyArray<A>) => items[Math.floor(Math.random() * items.length)]!
const weighted = () => {
  let roll = Math.random() * countries.reduce((sum, [, w]) => sum + w, 0)
  for (const [code, weight] of countries) if ((roll -= weight) < 0) return code
  return "US"
}

// What the tracker script posts, minus the site.
interface Beacon {
  readonly n: string
  readonly u: string
  r?: string
  l?: string
}

const send = (ip: string, agent: string, country: string, body: Beacon) =>
  fetch(`${base}/api/event`, {
    method: "POST",
    headers: { "content-type": "text/plain", "x-forwarded-for": ip, "user-agent": agent, "cf-ipcountry": country },
    body: JSON.stringify({ s: site, ...body })
  }).catch(() => undefined)

let sent = 0
const visit = async () => {
  const ip = `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`
  const agent = pick(agents)
  const country = weighted()
  const views = 1 + Math.floor(Math.random() * 6)
  let referrer = pick(referrers)
  for (let i = 0; i < views; i++) {
    const path = i === 0 ? pick(pages.slice(0, 5)) : pick(pages)
    const view: Beacon = { n: "pageview", u: `https://${domain}${path}`, l: "en-US" }
    if (referrer !== "") view.r = referrer
    await send(ip, agent, country, view)
    sent++
    if (Math.random() < 0.12) {
      await send(ip, agent, country, { n: pick(["signup", "click_cta", "copy_snippet"]), u: `https://${domain}${path}` })
      sent++
    }
    referrer = ""
    await Bun.sleep(4_000 + Math.random() * 25_000)
  }
}

console.log(`Sending ~${perMinute} visitors a minute to ${base} for site ${site} (${domain}). Ctrl-C stops.`)
// A burst first, so the view isn't empty, then a steady trickle.
for (let i = 0; i < Math.min(30, perMinute); i++) void visit()
setInterval(() => {
  if (Math.random() < perMinute / 60 / 4) void visit()
}, 250)
setInterval(() => console.log(`${sent} events sent`), 10_000)
