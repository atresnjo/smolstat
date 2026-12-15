// Fills a database with realistic demo traffic: two sites, 90 days, weekly
// rhythm and growth, sessions with matching events, identified people.
//
//   bun run seed [path/to/smolstat.db] [visitorsPerDay]
//
// Start the server once first so the schema exists.
import { Database } from "bun:sqlite"

const path = process.argv[2] ?? "./data/smolstat.db"
const perDay = Number(process.argv[3] ?? 3000)
const days = 90
const day = 86_400_000
const now = Date.now()
const db = new Database(path)
db.exec("pragma journal_mode = wal; pragma synchronous = off;")

let seed = 42
const random = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296
  return seed / 4294967296
}
const weighted = <T>(entries: ReadonlyArray<readonly [T, number]>): T => {
  const total = entries.reduce((sum, [, w]) => sum + w, 0)
  let roll = random() * total
  for (const [value, weight] of entries) {
    roll -= weight
    if (roll <= 0) return value
  }
  return entries[0]![0]
}
const id = () => crypto.randomUUID()
const hex = () => Array.from({ length: 16 }, () => Math.floor(random() * 16).toString(16)).join("")

const countries: ReadonlyArray<readonly [string, number]> = [
  ["DE", 30], ["US", 18], ["BA", 9], ["AT", 7], ["CH", 6], ["GB", 6], ["NL", 4], ["FR", 4], ["HR", 3], ["RS", 3], ["PL", 2], ["SE", 2], ["IT", 2], ["ES", 2], ["CA", 2]
]
const languageFor = new Map([
  ["DE", "de-DE"], ["US", "en-US"], ["BA", "bs-BA"], ["AT", "de-AT"], ["CH", "de-CH"], ["GB", "en-GB"], ["NL", "nl-NL"], ["FR", "fr-FR"], ["HR", "hr-HR"], ["RS", "sr-RS"], ["PL", "pl-PL"], ["SE", "sv-SE"], ["IT", "it-IT"], ["ES", "es-ES"], ["CA", "en-CA"]
])
const platforms: ReadonlyArray<readonly [readonly [string, string, string], number]> = [
  [["Chrome", "Windows", "Desktop"], 24], [["Chrome", "macOS", "Desktop"], 14], [["Safari", "macOS", "Desktop"], 10],
  [["Safari", "iOS", "Mobile"], 20], [["Chrome", "Android", "Mobile"], 14], [["Firefox", "Windows", "Desktop"], 5],
  [["Edge", "Windows", "Desktop"], 6], [["Safari", "iOS", "Tablet"], 3], [["Samsung Internet", "Android", "Mobile"], 2], [["Firefox", "Linux", "Desktop"], 2]
]
const referrers: ReadonlyArray<readonly [string | null, number]> = [
  [null, 38], ["google.com", 30], ["bing.com", 3], ["duckduckgo.com", 3], ["news.ycombinator.com", 5], ["x.com", 4], ["linkedin.com", 5], ["github.com", 4], ["reddit.com", 4], ["facebook.com", 4]
]
const campaigns: ReadonlyArray<readonly [readonly [string, string, string] | null, number]> = [
  [null, 88], [["newsletter", "email", "november-update"], 4], [["google", "cpc", "brand-search"], 4], [["twitter", "social", "launch-week"], 2], [["partner", "referral", "black-friday"], 2]
]
const sitePages = {
  acme: [
    ["/", 30], ["/pricing", 12], ["/features", 9], ["/blog/online-booking-for-salons", 6], ["/blog/reduce-no-shows", 5],
    ["/docs/getting-started", 5], ["/docs/calendar-sync", 3], ["/signup", 6], ["/login", 8], ["/dashboard", 10], ["/booking/new", 6], ["/about", 3]
  ],
  widgets: [["/", 40], ["/pricing", 15], ["/download", 12], ["/changelog", 6], ["/docs", 8], ["/signup", 7], ["/login", 6]]
} satisfies Record<string, ReadonlyArray<readonly [string, number]>>
const customEvents: ReadonlyArray<readonly [string, number]> = [
  ["cta_click", 30], ["signup", 10], ["login", 18], ["booking_created", 16], ["trial_started", 6], ["invoice_paid", 5], ["search", 15]
]
const props = (name: string): string | null => {
  switch (name) {
    case "cta_click":
      return JSON.stringify({ location: weighted([["hero", 5], ["pricing", 3], ["footer", 1]]) })
    case "signup":
    case "trial_started":
      return JSON.stringify({ plan: weighted([["free", 5], ["pro", 3], ["team", 1]]) })
    case "booking_created":
      return JSON.stringify({ service: weighted([["haircut", 5], ["massage", 2], ["nails", 3], ["consultation", 1]]), price: weighted([[25, 3], [40, 3], [65, 2], [90, 1]]) })
    case "invoice_paid":
      return JSON.stringify({ amount: weighted([[19, 4], [49, 3], [99, 1]]), currency: "EUR" })
    case "search":
      return JSON.stringify({ query: weighted([["haircut", 4], ["massage near me", 2], ["nails", 3], ["open sunday", 1]]) })
    default:
      return null
  }
}

const firstNames = ["Amra", "Lukas", "Emma", "Noah", "Lejla", "Mia", "Elias", "Sara", "Jonas", "Hana", "Ben", "Lena", "Adnan", "Sofia", "Paul", "Ivana", "Felix", "Nina", "Tarik", "Clara"]
const lastNames = ["Hodžić", "Müller", "Schmidt", "Kovač", "Weber", "Begić", "Fischer", "Novak", "Wagner", "Petrović", "Becker", "Hoffmann", "Delić", "Schulz", "Jovanović"]

interface Traits {
  name: string
  email: string
  plan: string
  company?: string
}
interface PersonSeed {
  readonly userId: string
  readonly traits: Traits
}
const peopleFor = (site: string, count: number): Array<PersonSeed> =>
  Array.from({ length: count }, (_, i) => {
    const first = firstNames[Math.floor(random() * firstNames.length)]!
    const last = lastNames[Math.floor(random() * lastNames.length)]!
    const traits: Traits = {
      name: `${first} ${last}`,
      email: `${first}.${last}`.toLowerCase().normalize("NFD").replace(/[^a-z.]/g, "") + `${i}@example.com`,
      plan: weighted([["free", 6], ["pro", 3], ["team", 1]])
    }
    if (random() < 0.6) traits.company = weighted([["Salon Lana", 2], ["Studio Nord", 2], ["Beauty Bar", 1], ["Barber 21", 1]])
    return {
      userId: `usr_${Array.from({ length: 8 }, () => "abcdefghjkmnpqrstuvwxyz23456789"[Math.floor(random() * 31)]).join("")}`,
      traits
    }
  })

db.exec("delete from events; delete from sessions; delete from profiles; delete from rollups; delete from payments;")
db.exec("insert or ignore into sites (id, domain, created_at) values ('acme', 'acme.com', 0), ('widgets', 'widgets.dev', 0)")

const insertEvent = db.prepare(
  "insert into events (site_id, name, ts, path, visitor, session_id, user_id, country, browser, os, device, props) values (?,?,?,?,?,?,?,?,?,?,?,?)"
)
const insertSession = db.prepare(
  "insert into sessions (id, site_id, visitor, user_id, start_ts, end_ts, pageviews, events, entry_path, exit_path, referrer, utm_source, utm_medium, utm_campaign, country, browser, os, device, language) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
)
const upsertProfile = db.prepare(
  `insert into profiles (site_id, user_id, traits, first_seen, last_seen, country, browser, os, device) values (?,?,?,?,?,?,?,?,?)
   on conflict (site_id, user_id) do update set first_seen = min(first_seen, excluded.first_seen), last_seen = max(last_seen, excluded.last_seen),
   country = excluded.country, browser = excluded.browser, os = excluded.os, device = excluded.device`
)

let eventCount = 0
let sessionCount = 0
const started = performance.now()

for (const [site, scale] of [["acme", 1], ["widgets", 0.18]] as const) {
  const pages = sitePages[site]
  const people = peopleFor(site, Math.round(4000 * scale))
  db.transaction(() => {
    for (let d = days - 1; d >= 0; d--) {
      const dayStart = Math.floor((now - d * 86_400_000) / 86_400_000) * 86_400_000
      const weekday = new Date(dayStart).getUTCDay()
      const growth = 0.6 + 0.4 * ((days - d) / days)
      const weekly = weekday === 0 || weekday === 6 ? 0.7 : 1
      const visitors = Math.round(perDay * scale * growth * weekly * (0.9 + random() * 0.2))
      for (let v = 0; v < visitors; v++) {
        // Traffic peaks in the European afternoon.
        const hourOfDay = Math.min(23, Math.max(0, Math.round(14 + (random() + random() + random() - 1.5) * 6)))
        let ts = dayStart + hourOfDay * 3_600_000 + Math.floor(random() * 3_600_000)
        if (ts > now) continue
        const country = weighted(countries)
        const [browser, os, device] = weighted(platforms)
        const person = random() < 0.14 ? people[Math.floor(random() * people.length)]! : undefined
        const visitor = hex()
        const sessionId = id()
        const referrer = weighted(referrers)
        const utm = weighted(campaigns)
        const views = Math.max(1, Math.round(-Math.log(1 - random()) * 2.4))
        let entry: string | null = null
        let exit: string | null = null
        let custom = 0
        const start = ts
        for (let p = 0; p < views && ts <= now; p++) {
          const path = person && p > 0 && site === "acme" ? weighted([["/dashboard", 3], ["/booking/new", 2], ...pages]) : weighted(pages)
          entry ??= path
          exit = path
          insertEvent.run(site, "pageview", ts, path, visitor, sessionId, person?.userId ?? null, country, browser, os, device, null)
          eventCount++
          if (random() < 0.22) {
            const name = weighted(customEvents)
            insertEvent.run(site, name, ts + 4000, path, visitor, sessionId, person?.userId ?? null, country, browser, os, device, props(name))
            eventCount++
            custom++
          }
          ts += Math.floor(15_000 + random() * 150_000)
        }
        const end = Math.min(now, ts - 15_000)
        insertSession.run(
          sessionId, site, visitor, person?.userId ?? null, start, Math.max(start, end), views, custom, entry, exit, referrer,
          utm?.[0] ?? null, utm?.[1] ?? null, utm?.[2] ?? null, country, browser, os, device, languageFor.get(country) ?? "en-US"
        )
        sessionCount++
        if (person) {
          upsertProfile.run(site, person.userId, JSON.stringify(person.traits), start, end, country, browser, os, device)
        }
      }
    }
  })()
}

// Payments: about a third of the people pay monthly, some once; a few
// payments carry only an email, a few were refunded.
const insertPayment = db.prepare(
  "insert into payments (site_id, id, ts, amount, refunded, currency, user_id, email, description, source) values (?,?,?,?,?,?,?,?,?,?)"
)
const plans = { acme: [["Pro", 1900], ["Team", 4900]], widgets: [["Starter", 900], ["Plus", 2900]] } as const
let paymentCount = 0
db.transaction(() => {
  for (const [site, options] of Object.entries(plans)) {
    const people = db
      .query<{ userId: string; firstSeen: number; email: string | null }, [string]>(
        "select user_id as userId, first_seen as firstSeen, traits->>'email' as email from profiles where site_id = ?"
      )
      .all(site)
    for (const person of people) {
      if (random() > 0.35) continue
      const [plan, cents] = options[random() < 0.75 ? 0 : 1]!
      const monthly = random() < 0.7
      for (let ts = person.firstSeen + day * random() * 3; ts < now; ts += 30 * day) {
        const refunded = random() < 0.03 ? cents : 0
        const linked = random() < 0.9
        insertPayment.run(site, id(), Math.round(ts), cents, refunded, "USD", linked ? person.userId : null, person.email, `${plan} plan`, "api")
        paymentCount++
        if (!monthly) break
      }
    }
  }
})()

db.exec("pragma optimize; pragma wal_checkpoint(truncate);")
console.log(
  `Seeded ${eventCount.toLocaleString()} events in ${sessionCount.toLocaleString()} sessions and ${paymentCount.toLocaleString()} payments in ${Math.round(performance.now() - started)}ms`
)
