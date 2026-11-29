<img src="assets/logo.svg" width="80" height="80" alt="smolstat">

# smolstat

Small self-hosted analytics. One binary, SQLite, no cookies.

Tracks pageviews, custom events, visits, referrers, UTM tags, countries, devices and identified users. Has a dashboard and an MCP server.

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

## MCP

```json
{ "mcpServers": { "smolstat": { "url": "https://stats.example.com/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

The token is in the dashboard under the info button.

## License

MIT
