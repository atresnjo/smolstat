// The smolstat SDK: send custom events, pageviews and people to a smolstat server.
// No dependencies, works in browsers, Bun, Node 18+, Deno and workers.
//
//   const smolstat = createSmolstat({ host: "https://stats.example.com", site: "acme" })
//   smolstat.identify(user.id, { email: user.email, plan: "pro" })
//   smolstat.track("signup", { plan: "pro" })
//
// From a server, pass the page URL and the user id:
//
//   smolstat.track("invoice_paid", { amount: 49 }, { url: "https://example.com/billing", userId: user.id })
//
// Record revenue from a server with the API token (Stripe can feed it
// directly instead, see the dashboard's All sites view):
//
//   const smolstat = createSmolstat({ host, site: "acme", token: process.env.SMOLSTAT_TOKEN })
//   await smolstat.payment({ id: order.id, amount: 49.99, currency: "USD", userId: user.id })

export type Props = Readonly<Record<string, string | number | boolean>>

export interface SmolstatOptions {
  // Where smolstat runs, such as "https://stats.example.com".
  readonly host: string
  // The site id you created in the dashboard.
  readonly site: string
  // Browser only: send a pageview now and on every client-side navigation.
  readonly autoPageviews?: boolean
  // Server only: the API token, which payment() needs. Never ship it to a browser.
  readonly token?: string
}

export interface PaymentInput {
  // Your id for it, such as the order id. Sending the same id again replaces
  // the payment, so retries are safe and a refund is the same call with `refunded`.
  readonly id?: string
  // In the major unit: 49.99 for $49.99.
  readonly amount: number
  // ISO 4217, such as "USD"
  readonly currency: string
  readonly refunded?: number
  // Who paid: the id you pass to identify(), or their email.
  readonly userId?: string
  readonly email?: string
  readonly description?: string
  // Unix milliseconds; now when left out.
  readonly ts?: number
}

export interface TrackOptions {
  // Defaults to the current page in a browser. Required on a server.
  readonly url?: string
  readonly referrer?: string
  // Defaults to the id from identify() in a browser.
  readonly userId?: string
}

export interface Smolstat {
  readonly track: (name: string, props?: Props, options?: TrackOptions) => Promise<void>
  readonly pageview: (options?: TrackOptions) => Promise<void>
  // Ties later events to a person and saves their traits, merged into earlier
  // ones. In a browser the id is remembered until reset().
  readonly identify: (userId: string, traits?: Props, options?: Omit<TrackOptions, "userId">) => Promise<void>
  // Forgets the identified person, such as on sign-out.
  readonly reset: () => void
  // Records a payment. Needs `token`; throws when the server refuses it.
  readonly payment: (payment: PaymentInput) => Promise<void>
}

const inBrowser = "window" in globalThis && "document" in globalThis
const storageKey = "smolstat:user"

const stored = {
  get: () => {
    try {
      return inBrowser ? localStorage.getItem(storageKey) ?? undefined : undefined
    } catch {
      return undefined
    }
  },
  set: (value: string | undefined) => {
    try {
      if (!inBrowser) return
      if (value === undefined) localStorage.removeItem(storageKey)
      else localStorage.setItem(storageKey, value)
    } catch {
      // Private mode or blocked storage: identify only lasts the page.
    }
  }
}

export const createSmolstat = (options: SmolstatOptions): Smolstat => {
  const endpoint = `${options.host.replace(/\/$/, "")}/api/event`
  let userId = stored.get()

  const send = async (name: string, props: Props | undefined, track: TrackOptions = {}) => {
    const url = track.url ?? (inBrowser ? location.href : undefined)
    if (url === undefined) {
      throw new Error("smolstat: pass `url` when tracking outside a browser")
    }
    if (inBrowser && track.url === undefined && /^localhost$|^127\.|^\[::1\]$/.test(location.hostname)) {
      return
    }
    const body = JSON.stringify({
      s: options.site,
      n: name,
      u: url,
      r: track.referrer ?? (inBrowser && document.referrer !== "" ? document.referrer : undefined),
      p: props,
      i: track.userId ?? userId,
      l: inBrowser ? navigator.language : undefined
    })
    try {
      // text/plain keeps this a "simple" request: no CORS preflight.
      await fetch(endpoint, {
        method: "POST",
        body,
        headers: { "content-type": "text/plain" },
        keepalive: true
      })
    } catch {
      // Analytics must never break the app.
    }
  }

  const smolstat: Smolstat = {
    track: (name, props, track) => send(name, props, track),
    pageview: (track) => send("pageview", undefined, track),
    identify: (id, traits, track) => {
      if (inBrowser) {
        userId = id
        stored.set(id)
      }
      return send("$identify", traits, { ...track, userId: id })
    },
    reset: () => {
      userId = undefined
      stored.set(undefined)
    },
    payment: async (payment) => {
      if (options.token === undefined) throw new Error("smolstat: pass `token` to record payments")
      const response = await fetch(`${options.host.replace(/\/$/, "")}/api/payments/${encodeURIComponent(options.site)}`, {
        method: "POST",
        body: JSON.stringify(payment),
        headers: { "content-type": "application/json", authorization: `Bearer ${options.token}` }
      })
      if (!response.ok) throw new Error(`smolstat: the payment wasn't recorded (${response.status})`)
    }
  }

  if (inBrowser && options.autoPageviews) {
    let last = ""
    const onNavigate = () => {
      if (location.href === last) return
      last = location.href
      void smolstat.pageview()
    }
    for (const method of ["pushState", "replaceState"] as const) {
      const original = history[method]
      history[method] = function (this: History, ...args: Parameters<History["pushState"]>) {
        original.apply(this, args)
        onNavigate()
      }
    }
    addEventListener("popstate", onNavigate)
    onNavigate()
  }

  return smolstat
}
