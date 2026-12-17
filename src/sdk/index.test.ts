import { afterAll, expect, test } from "bun:test"
import type { IncomingEvent } from "../shared/Api.ts"
import { type AppStorage, createSmolstat } from "./index.ts"

// A real server that keeps what the SDK posts.
const received: Array<IncomingEvent> = []
const server = Bun.serve({
  port: 0,
  fetch: async (request) => {
    received.push(await request.json())
    return new Response(null, { status: 202 })
  }
})
afterAll(() => server.stop(true))

const host = server.url.origin

// AsyncStorage's shape, answering asynchronously like it does.
const memoryStorage = () => {
  const items = new Map<string, string>()
  const storage: AppStorage = {
    getItem: async (key) => items.get(key) ?? null,
    setItem: async (key, value) => {
      items.set(key, value)
    },
    removeItem: async (key) => {
      items.delete(key)
    }
  }
  return { items, storage }
}

const take = () => received.splice(0, received.length)

test("an app sends screens with its install id, OS and device", async () => {
  const { storage } = memoryStorage()
  const smolstat = createSmolstat({ host, site: "acme", app: { os: "ios", device: "Tablet", storage } })
  await smolstat.screen("Settings")
  await smolstat.track("signup", { plan: "pro" })
  const [screen, signup] = take()
  expect(screen).toMatchObject({ s: "acme", n: "pageview", u: "/Settings", o: "ios", d: "Tablet" })
  expect(screen?.v).toMatch(/^[0-9a-f]{32}$/)
  // Events happen on the last screen.
  expect(signup).toMatchObject({ n: "signup", u: "/Settings", p: { plan: "pro" }, v: screen?.v })
})

test("the install id and the identified user outlive a launch", async () => {
  const { items, storage } = memoryStorage()
  const first = createSmolstat({ host, site: "acme", app: { os: "android", storage } })
  await first.identify("user-1", { email: "a@b.c" })
  await Bun.sleep(1)
  const second = createSmolstat({ host, site: "acme", app: { os: "android", storage } })
  await second.screen("Home")
  const [identify, home] = take()
  expect(identify).toMatchObject({ n: "$identify", i: "user-1", p: { email: "a@b.c" } })
  expect(home).toMatchObject({ u: "/Home", i: "user-1", v: identify?.v })

  second.reset()
  await Bun.sleep(1)
  expect(items.has("smolstat:user")).toBe(false)
  await second.screen("Home")
  expect(take()[0]?.i).toBeUndefined()
})

test("without storage every launch is a new install", async () => {
  await createSmolstat({ host, site: "acme", app: { os: "ios" } }).screen("Home")
  await createSmolstat({ host, site: "acme", app: { os: "ios" } }).screen("Home")
  const [a, b] = take()
  expect(a?.v).not.toBe(b?.v)
})

test("a server send names its page and carries no app fields", async () => {
  const smolstat = createSmolstat({ host, site: "acme" })
  expect(smolstat.track("paid")).rejects.toThrow("pass `url`")
  await smolstat.track("paid", { amount: 49 }, { url: "https://acme.com/billing", userId: "user-1" })
  const [paid] = take()
  expect(paid).toEqual({ s: "acme", n: "paid", u: "https://acme.com/billing", p: { amount: 49 }, i: "user-1" })
})
