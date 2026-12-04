import { expect, test } from "bun:test"
import { Effect } from "effect"
import type { LiveSnapshot } from "../shared/Api.ts"
import { Live, liveWindow, type Seen } from "./Live.ts"

const seen = (country: string, path = "/"): Seen => ({ country, path, browser: "Chrome", os: "macOS", device: "Desktop", userId: null })

const withLive = <A>(f: (live: Live["Service"]) => Effect.Effect<A>) =>
  Effect.runPromise(Effect.flatMap(Live, f).pipe(Effect.provide(Live.layer)))

test("a new watcher gets who is live now, without old pings", () =>
  withLive((live) =>
    Effect.sync(() => {
      const now = Date.now()
      live.record("acme", "v1", seen("DE", "/pricing"), now)
      live.record("acme", "v2", seen("DE"), now)
      live.record("acme", "v3", seen("US"), now)
      live.record("acme", "old", seen("FR"), now - liveWindow - 1)
      live.record("other", "v4", seen("JP"), now)
      const frames: Array<LiveSnapshot> = []
      const stop = live.watch("acme", (frame) => frames.push(JSON.parse(frame)))
      stop()
      expect(frames).toHaveLength(1)
      expect(frames[0]!.visitors).toBe(3)
      expect(frames[0]!.countries).toEqual([["DE", 2], ["US", 1]])
      expect(frames[0]!.pings).toEqual([])
      expect(frames[0]!.people.find((p) => p.id === "v1")?.path).toBe("/pricing")
    })
  ))

test("watchers get each change once a tick, with its pings, and nothing after they stop", () =>
  withLive((live) =>
    Effect.gen(function* () {
      const a: Array<LiveSnapshot> = []
      const b: Array<LiveSnapshot> = []
      const stopA = live.watch("acme", (frame) => a.push(JSON.parse(frame)))
      const stopB = live.watch("acme", (frame) => b.push(JSON.parse(frame)))
      live.record("acme", "v1", seen("BA", "/docs"), Date.now())
      live.record("acme", "v1", seen("BA", "/blog"), Date.now())
      yield* Effect.sleep("1100 millis")
      expect(a.at(-1)!.pings).toEqual([["BA", "/docs"], ["BA", "/blog"]])
      // Both watchers get the same pings: taking them for one doesn't empty them for the other.
      expect(b.at(-1)!.pings).toEqual(a.at(-1)!.pings)
      expect(a.at(-1)!.visitors).toBe(1)
      stopA()
      stopB()
      const count = a.length
      live.record("acme", "v2", seen("US"), Date.now())
      yield* Effect.sleep("1100 millis")
      expect(a.length).toBe(count)
    })
  ), 5000)

test("recording is cheap enough for the ingest path", () =>
  withLive((live) =>
    Effect.sync(() => {
      const visitors = Array.from({ length: 5000 }, (_, i) => `visitor-${i}`)
      const view = seen("US", "/")
      const started = performance.now()
      const n = 1_000_000
      for (let i = 0; i < n; i++) live.record("acme", visitors[i % visitors.length]!, view, Date.now())
      const nsPerEvent = ((performance.now() - started) * 1e6) / n
      console.log(`Live.record: ${nsPerEvent.toFixed(0)} ns per event`)
      expect(nsPerEvent).toBeLessThan(2000)
    })
  ))
