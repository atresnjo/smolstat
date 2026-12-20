<img src="assets/logo.svg" width="80" height="80" alt="smolstat">

# smolstat

Small self-hosted analytics. One binary, SQLite, no cookies.

Tracks pageviews, custom events, visits, referrers, UTM tags, countries, devices, identified users and what they pay. Has a dashboard with every site at a glance, a live globe of who is on your site, and an MCP server.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/overview-dark.png">
  <img src="assets/screenshots/overview-light.png" alt="Overview">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/events-dark.png">
  <img src="assets/screenshots/events-light.png" alt="Events" width="49%">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/people-dark.png">
  <img src="assets/screenshots/people-light.png" alt="People" width="49%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/live-dark.png">
  <img src="assets/screenshots/live-light.png" alt="Live">
</picture>

## Live

The Live tab shows everyone seen in the last 5 minutes: a globe with a dot per country and a ring for each event as it arrives, the countries, and each visitor's page, browser and time on site.

It costs next to nothing on either end. The server keeps who is live in memory (about 30 ns per event on the ingest path, no database reads) and pushes a snapshot over server-sent events at most once a second, only when something changed and only to dashboards that are open. The globe is WebGL: the land is one static buffer of ~8,600 dots, so a frame is two draw calls and a couple of uniforms, the rings grow in the shaders, and it stops drawing off screen, in background tabs, and with reduced motion once nothing moves. With 100 live visitors the page's main thread stays about 95% idle.

`bun scripts/live-traffic.ts [baseUrl] [site] [domain]` sends made-up visitors to watch it with.

## Stack

- [Bun](https://bun.sh), compiled to a single binary
- [Effect](https://effect.website) 4
- SQLite with [Drizzle](https://orm.drizzle.team)
- Dashboard: Effect UI, Tailwind, Hugeicons
- Countries from [DB-IP](https://db-ip.com) lite, offline

## Memory

In production, the process uses about 11 MB after a day of live traffic and around 15 MB right after start. A burst of 20,000 events peaks at 34 MB.

The Docker image runs Bun with the JIT off, which is most of the savings. Set `BUN_JSC_useJIT=1` if you need more than ~2,000 events/s per core (JIT does ~4,500, at ~45 MB).

`docker stats` will show more over time, because it counts the kernel's cache of the 110 MB binary. That cache is not app memory and gets freed when the host needs it.

## Run

```sh
bun install
bun run geoip   # optional, country lookup
bun run dev     # http://localhost:3000
```

Build a binary with `bun run build` (outputs `dist/smolstat`), or use Docker:

```sh
docker build -t smolstat .
docker run -p 3000:3000 -v smolstat:/data smolstat
```

On first start the log prints a setup token. Open the dashboard, enter it and pick a password.

| Env | Default |
| --- | --- |
| `PORT` | `3000` |
| `DATABASE_PATH` | `./data/smolstat.db` |
| `GEOIP_PATH` | `./data/dbip-country-lite.mmdb` |
| `SETUP_TOKEN` | random, printed to the log |
| `PUBLIC_URL` | the address the dashboard is opened at; where Stripe's webhook points |

## Checks

`bun run ci` runs every check, the same script GitHub runs on each pull request and before each release:

1. lint (oxlint with the anti-slop rules)
2. type check (tsc)
3. `bun test`
4. build the binary
5. generated files are committed: assets, migrations, the globe data, and no schema change without its migration
6. smoke test: starts `dist/smolstat` on a fresh database and goes through setup, ingest, the live stream, stats, events, people, payments, the all-sites summary, Stripe, RevenueCat and MCP

`bun run ci --skip smoke,test` leaves steps out.

On GitHub the checks also compile and smoke-test the binaries for Linux x64/arm64 and macOS arm64 on their own runners, cross-compile macOS x64, and smoke-test the Docker image. A `v*` tag runs all of that first, then publishes the image to GHCR and the tested binaries, with checksums, to a GitHub release.

## Track

Add a site in the dashboard, then:

```html
<script defer src="https://stats.example.com/script.js" data-site="acme"></script>
```

```js
smolstat.track("signup", { plan: "pro" })
smolstat.identify(user.id, { email: user.email })
smolstat.reset()
```

From a server:

```ts
import { createSmolstat } from "./src/sdk"

const smolstat = createSmolstat({ host: "https://stats.example.com", site: "acme" })
smolstat.track("purchase", { amount: 49 }, { url: "https://acme.com/billing", userId: user.id })
```

### Apps

Apps report screens instead of pages. A screen counts as the page `/<name>` on the site's domain, so the same site can hold a website and its apps, and the browser breakdown shows them as `App`. Each install keeps a random id that tells devices apart; the server stores only a hash of it that changes every day, as with browsers, so no visit is tied to the next day's.

**React Native.** `src/sdk/index.ts` is one file with no dependencies: copy it into the app. Pass a storage such as AsyncStorage so the install id and the identified user outlive a launch.

```ts
import { Platform } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import { createSmolstat } from "./smolstat"

const smolstat = createSmolstat({ host: "https://stats.example.com", site: "acme", app: { os: Platform.OS, storage: AsyncStorage } })
smolstat.screen("Settings")
smolstat.track("signup", { plan: "pro" })
smolstat.identify(user.id, { email: user.email })
```

With React Navigation, call `smolstat.screen(navigationRef.getCurrentRoute().name)` in the container's `onReady` and `onStateChange`. Pass `device: "Tablet"` on tablets.

With Expo Router, a hook in the root `_layout.tsx` reports every screen, tabs and modals included, and the current one again when the app comes back to the foreground, so a return visit counts:

```ts
import { usePathname } from "expo-router"
import { useEffect, useRef } from "react"
import { AppState } from "react-native"

export function useScreenTracking() {
  const pathname = usePathname()
  const current = useRef(pathname)
  useEffect(() => {
    current.current = pathname
    if (pathname !== "/") void smolstat.screen(pathname) // "/" is only the route before startup redirects
  }, [pathname])
  useEffect(() => {
    let away = false // in the background, not just behind Control Center
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") away = true
      if (state === "active" && away && current.current !== "/") void smolstat.screen(current.current)
      if (state === "active") away = false
    })
    return () => subscription.remove()
  }, [])
}
```

An app without accounts can `identify()` with the id it gives RevenueCat as its app user id, so purchases land on the same person.

**Swift** (iOS, iPadOS, macOS, visionOS, tvOS, watchOS): add the package, `.package(url: "https://github.com/atresnjo/smolstat", from: "0.5.0")`, product `Smolstat`.

```swift
import Smolstat

let smolstat = Smolstat(host: URL(string: "https://stats.example.com")!, site: "acme")
smolstat.screen("Settings")
smolstat.track("signup", ["plan": "pro", "seats": 3])
smolstat.identify(user.id, traits: ["email": user.email])
smolstat.reset()
```

It reads the OS and whether it is a phone, tablet or Mac by itself, and keeps its ids in `UserDefaults`.

**Anything else** (Kotlin, Flutter, a game): `POST /api/event` with a JSON body. Send `content-type: text/plain` from a browser to skip the CORS preflight; it answers 202.

| Key | |
| --- | --- |
| `s` | site id |
| `n` | event name: `pageview`, `$identify`, or your own |
| `u` | page URL on the site's domain, or a path such as `/settings` |
| `p` | properties, or traits for `$identify`: strings, numbers, booleans |
| `i` | your user id, for identified people |
| `r`, `l` | referrer URL, language such as `en-US` |
| `v` | apps: the install id, a random string of 8 to 64 characters you keep |
| `o`, `d` | apps: the OS (`iOS`, `Android`, ...) and `Mobile`, `Tablet` or `Desktop` |

```json
{ "s": "acme", "n": "pageview", "u": "/settings", "v": "3f9c2a7e5b1d4c08a6e2f1b9d7c3e5a4", "o": "Android", "d": "Mobile" }
```

## Revenue

The All sites view shows each site's visitors, trend, revenue and live visitors, and the Stripe and RevenueCat connections.

**Stripe.** Click Connect Stripe and paste a restricted key with Charges, Invoices, Checkout Sessions and Products set to Read, and Webhook Endpoints to Write. smolstat imports the last 90 days of charges, adds a webhook when Stripe can reach it over https, and checks for new charges every 15 minutes either way. Each account's charges feed every site.

Several Stripe accounts, such as an organization's, each need their own key, since a restricted key belongs to one account: switch to the account in Stripe, create the key, and click Add account. A new key for an account already connected replaces its old key. Each charge goes to:

1. the site named by `site` in the charge's, subscription's or checkout's metadata,
2. else the site its product is routed to (the table under All sites),
3. else the site whose domain the checkout returned to,
4. else the fallback site, or nowhere until a route takes it.

A payment belongs to a person by `userId` metadata or the checkout's `client_reference_id`, else by email: the person whose `email` trait matches, also when they are identified later. Refunds are subtracted.

**RevenueCat** (App Store, Google Play and the other stores it covers). Click Connect RevenueCat, then in each RevenueCat project open Integrations → Webhooks, add a configuration with the URL and Authorization header shown (its environment can stay on both: smolstat skips sandbox), and send a test event. RevenueCat has no API to list past purchases, so the webhook counts purchases from then on. For the totals so far, click Add API key and paste a V2 secret key (Project settings → API keys) with Project configuration: Projects Read and Charts & metrics: Overview Read: the panel then shows each project's MRR, revenue over the last 28 days, and active subscriptions and trials, across its apps, refreshed every 10 minutes. Purchases, renewals and one-time purchases are recorded in USD, RevenueCat's `price`: what the customer paid, before the store's commission and taxes. Free trials and sandbox purchases are left out, and a refund is subtracted. RevenueCat reports a refund only for a subscription's latest period, so refunds of earlier periods stay counted. While a Stripe account is connected too, purchases RevenueCat bills through Stripe are left to the Stripe connection, so they don't count twice. Each purchase goes to:

1. the site named by the subscriber attribute `smolstat_site` (`Purchases.shared.attribution.setAttributes(["smolstat_site": "acme"])`),
2. else the site its app is routed to (the table under All sites),
3. else the fallback site, or nowhere until a route takes it.

A purchase belongs to the person whose user id is the app user id, so log users in to RevenueCat with the id you pass to `identify()`. Anonymous RevenueCat ids are skipped for an alias, else the `$email` attribute links it by email.

**Anything else** (Paddle, invoices) goes through the API with the API token:

```ts
const smolstat = createSmolstat({ host: "https://stats.example.com", site: "acme", token: process.env.SMOLSTAT_TOKEN })
await smolstat.payment({ id: order.id, amount: 49.99, currency: "USD", userId: user.id })
```

or `POST /api/payments/:site` with the same JSON. Sending an id again replaces the payment, so a refund is the same call with `refunded`.

## MCP

```json
{ "mcpServers": { "smolstat": { "url": "https://stats.example.com/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

The token is in the dashboard under the info button.

Tools: `get_sites_summary` (every site at once, with revenue), `list_sites`, `get_overview`, `get_breakdown` (optionally only the visits with an event, or one country), `query_events` (each event with its visit's referrer, UTM tags and landing page), `list_event_names`, `get_event_properties`, `get_funnel`, `get_journey` (one person's visits and events, from before they signed in), `find_people` and `get_person` (with what each person paid), `get_revenue`, `list_payments` and `get_stripe_status`.

So "where did this week's sign-ups come from?" is `get_breakdown` with `dimension: referrers, event: signup`.

## License

MIT
