import { expect, test } from "bun:test"
import { Schema } from "effect"
import { bucketsOf, describe, isRange, Range, resolve } from "./range.ts"

const at = (iso: string) => Date.parse(iso)
const iso = (ts: number) => new Date(ts).toISOString()
// 2026-12-16 14:37:20 UTC, a Wednesday
const now = at("2026-12-16T14:37:20Z")

test("accepts the presets, N days and custom ranges", () => {
  for (const range of ["30m", "1h", "24h", "today", "yesterday", "7d", "90d", "14d", "3mo", "12mo", "mtd", "lastyear", "2026-12-01~2026-12-14"]) {
    expect(isRange(range)).toBe(true)
  }
  for (const range of ["", "0d", "1y", "9mo", "99999d", "2026-12-14~2026-12-01", "2026-02-30~2026-03-01", "2026-12-01"]) {
    expect(isRange(range)).toBe(false)
  }
  expect(Schema.is(Range)("7d")).toBe(true)
  expect(Schema.is(Range)("1y")).toBe(false)
})

test("short ranges use minute and hour buckets", () => {
  const halfHour = resolve("30m", now)
  expect(halfHour.step.unit).toBe("minute")
  expect(bucketsOf(halfHour)).toHaveLength(30)
  expect(bucketsOf(halfHour).at(-1)).toBe("2026-12-16T14:37")
  const day = resolve("24h", now)
  expect(day.step.unit).toBe("hour")
  expect(bucketsOf(day)).toHaveLength(24)
})

test("today compares with the same hours yesterday", () => {
  const w = resolve("today", now)
  expect(iso(w.since)).toBe("2026-12-16T00:00:00.000Z")
  expect(w.until).toBe(now + 1)
  expect(w.step.unit).toBe("hour")
  expect(iso(w.previous.since)).toBe("2026-12-15T00:00:00.000Z")
  expect(w.previous.until).toBe(now + 1 - 86_400_000)
})

test("yesterday is the whole day", () => {
  const w = resolve("yesterday", now)
  expect(iso(w.since)).toBe("2026-12-15T00:00:00.000Z")
  expect(iso(w.until)).toBe("2026-12-16T00:00:00.000Z")
  expect(bucketsOf(w)).toHaveLength(24)
})

test("the last N days end with today", () => {
  const w = resolve("7d", now)
  expect(iso(w.since)).toBe("2026-12-10T00:00:00.000Z")
  expect(bucketsOf(w)).toEqual(["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16"])
  expect(iso(w.previous.since)).toBe("2026-12-03T00:00:00.000Z")
})

test("calendar months and years", () => {
  const mtd = resolve("mtd", now)
  expect(iso(mtd.since)).toBe("2026-12-01T00:00:00.000Z")
  expect(iso(mtd.previous.since)).toBe("2026-11-01T00:00:00.000Z")
  expect(mtd.step.unit).toBe("day")

  const lastMonth = resolve("lastmonth", now)
  expect(iso(lastMonth.since)).toBe("2026-11-01T00:00:00.000Z")
  expect(iso(lastMonth.until)).toBe("2026-12-01T00:00:00.000Z")
  expect(bucketsOf(lastMonth)).toHaveLength(30)
  expect(iso(lastMonth.previous.since)).toBe("2026-10-01T00:00:00.000Z")

  const lastYear = resolve("lastyear", now)
  expect(iso(lastYear.since)).toBe("2025-01-01T00:00:00.000Z")
  expect(iso(lastYear.until)).toBe("2026-01-01T00:00:00.000Z")

  const months = resolve("3mo", now)
  expect(iso(months.since)).toBe("2026-09-17T00:00:00.000Z")
  expect(iso(months.previous.since)).toBe("2026-06-17T00:00:00.000Z")
})

test("a custom range includes both days and stops at now", () => {
  const w = resolve("2026-12-01~2026-12-14", now)
  expect(iso(w.since)).toBe("2026-12-01T00:00:00.000Z")
  expect(iso(w.until)).toBe("2026-12-15T00:00:00.000Z")
  expect(bucketsOf(w)).toHaveLength(14)
  expect(iso(w.previous.since)).toBe("2026-11-17T00:00:00.000Z")

  const future = resolve("2026-12-10~2026-12-31", now)
  expect(future.until).toBe(now + 1)

  // A single day shows hours.
  expect(resolve("2026-12-02~2026-12-02", now).step.unit).toBe("hour")
})

test("labels", () => {
  expect(describe("30m").label).toBe("Last 30 min")
  expect(describe("14d").label).toBe("Last 14 days")
  expect(describe("2026-12-01~2026-12-14").previous).toBe("the 14 days before")
})
