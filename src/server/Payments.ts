import { randomUUID } from "node:crypto"
import { and, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import {
  type Customer,
  type Money,
  type NewPayment,
  type Payment,
  type PaymentPage,
  type PaymentSource,
  type Range,
  type Revenue,
  type RevenuePoint,
  SiteNotFound
} from "../shared/Api.ts"
import { toMajor, toMinor } from "../shared/money.ts"
import { bucketsOf, type Window } from "../shared/range.ts"
import { window } from "./Analytics.ts"
import { Db } from "./db/Db.ts"
import { payments, profiles } from "./db/schema.ts"
import { Sites } from "./Sites.ts"

// A payment a provider sent, as Stripe's sync or RevenueCat's webhook stores
// it, amounts in minor units.
export interface ImportedPayment {
  readonly siteId: string
  readonly id: string
  readonly ts: number
  readonly amount: number
  readonly refunded: number
  readonly currency: string
  readonly userId: string | null
  readonly email: string | null
  readonly description: string | null
  // what routes it to a site: Stripe's product or RevenueCat's app
  readonly product: string | null
  readonly domain: string | null
  readonly siteHint: string | null
}

export type ImportedSource = Exclude<PaymentSource, "api">

export interface PaymentQuery {
  readonly range: Range
  // a user id or an email
  readonly person?: string | undefined
  readonly limit?: number | undefined
}

export class Payments extends Context.Service<Payments, {
  // Records a payment, or replaces the one with the same id.
  readonly record: (siteId: string, payment: NewPayment, source: PaymentSource) => Effect.Effect<Payment, SiteNotFound>
  readonly list: (siteId: string, query: PaymentQuery) => Effect.Effect<PaymentPage, SiteNotFound>
  readonly revenue: (siteId: string, range: Range) => Effect.Effect<Revenue, SiteNotFound>
  // Net revenue per currency in [from, to), the most used currency first.
  readonly between: (siteId: string, from: number, to: number) => Effect.Effect<ReadonlyArray<Money>>
  // All-time net revenue of each of these people, per currency.
  readonly forPeople: (siteId: string, userIds: ReadonlyArray<string>) => Effect.Effect<ReadonlyMap<string, ReadonlyArray<Money>>>
  // Stores a provider's payment, replacing an earlier copy wherever it was routed.
  readonly saveImported: (source: ImportedSource, payment: ImportedPayment) => Effect.Effect<void>
  // Gives payments that only have an email the user id of the person with
  // that email, now that they may have been identified.
  readonly linkEmails: Effect.Effect<void>
}>()("smolstat/Payments") {
  static readonly layer = Layer.effect(
    Payments,
    Effect.gen(function* () {
      const db = yield* Db
      const sites = yield* Sites

      const requireSite = (siteId: string) =>
        sites.lookup(siteId).pipe(
          Effect.flatMap((site) => site === undefined ? Effect.fail(new SiteNotFound({ id: siteId })) : Effect.succeed(site))
        )

      // The person whose `email` trait is this email, most recently seen first.
      const userByEmail = (siteId: string, email: string) =>
        db.get<{ userId: string }>(sql`
          select user_id as userId from ${profiles}
          where site_id = ${siteId} and lower(traits->>'email') = ${email}
          order by last_seen desc limit 1`).pipe(Effect.map((row) => row?.userId ?? null), Effect.orDie)

      const record = Effect.fn("Payments.record")(function* (siteId: string, input: NewPayment, source: PaymentSource) {
        yield* requireSite(siteId)
        const currency = input.currency.toUpperCase()
        const email = input.email?.trim().toLowerCase() || null
        const userId = input.userId ?? (email === null ? null : yield* userByEmail(siteId, email))
        const amount = toMinor(input.amount, currency)
        const row = {
          siteId,
          id: input.id ?? randomUUID(),
          ts: input.ts ?? Date.now(),
          amount,
          refunded: Math.min(amount, toMinor(input.refunded ?? 0, currency)),
          currency,
          userId,
          email,
          description: input.description ?? null,
          source,
          product: null,
          domain: null,
          siteHint: null
        }
        yield* db
          .insert(payments)
          .values(row)
          .onConflictDoUpdate({
            target: [payments.siteId, payments.id],
            set: {
              ts: sql`excluded.ts`,
              amount: sql`excluded.amount`,
              refunded: sql`excluded.refunded`,
              currency: sql`excluded.currency`,
              userId: sql`coalesce(excluded.user_id, ${payments.userId})`,
              email: sql`coalesce(excluded.email, ${payments.email})`,
              description: sql`coalesce(excluded.description, ${payments.description})`,
              source: sql`excluded.source`
            }
          })
          .pipe(Effect.orDie)
        return toPayment(row)
      })

      const personWhere = (person: string | undefined) => {
        const value = person?.trim()
        if (value === undefined || value === "") return undefined
        return or(eq(payments.userId, value), eq(payments.email, value.toLowerCase()))
      }

      const list = Effect.fn("Payments.list")(function* (siteId: string, query: PaymentQuery) {
        yield* requireSite(siteId)
        const { since, until } = window(query.range)
        const where = and(eq(payments.siteId, siteId), gte(payments.ts, since), lt(payments.ts, until), personWhere(query.person))
        const limit = Math.min(Math.max(query.limit ?? 50, 1), 500)
        const [rows, count] = yield* Effect.all([
          db.select().from(payments).where(where).orderBy(desc(payments.ts)).limit(limit),
          db.select({ n: sql<number>`count(*)` }).from(payments).where(where)
        ]).pipe(Effect.orDie)
        return { rows: rows.map(toPayment), total: count[0]?.n ?? 0 } satisfies PaymentPage
      })

      const sums = (siteId: string, from: number, to: number, column: "net" | "refunded") =>
        db.all<{ currency: string; minor: number; n: number }>(sql`
          select currency, sum(${column === "net" ? sql`amount - refunded` : sql`refunded`}) as minor, count(*) as n from ${payments}
          where site_id = ${siteId} and ts >= ${from} and ts < ${to}
          group by currency`).pipe(Effect.map(toMoney), Effect.orDie)

      const between = (siteId: string, from: number, to: number) => sums(siteId, from, to, "net")

      const revenue = Effect.fn("Payments.revenue")(function* (siteId: string, range: Range) {
        yield* requireSite(siteId)
        const win = window(range)
        const { since, until, step } = win
        const [totals, previous, refunded, counts, customers] = yield* Effect.all([
          sums(siteId, since, until, "net"),
          sums(siteId, win.previous.since, win.previous.until, "net"),
          sums(siteId, since, until, "refunded"),
          db.get<{ payments: number; customers: number }>(sql`
            select count(*) as payments, count(distinct coalesce(user_id, 'email:' || email)) as customers from ${payments}
            where site_id = ${siteId} and ts >= ${since} and ts < ${until}`),
          db.all<{ userId: string | null; email: string | null; currency: string; minor: number; payments: number }>(sql`
            select user_id as userId, max(email) as email, currency, sum(amount - refunded) as minor, count(*) as payments
            from ${payments}
            where site_id = ${siteId} and ts >= ${since} and ts < ${until} and (user_id is not null or email is not null)
            group by coalesce(user_id, 'email:' || email), currency
            order by minor desc limit 10`)
        ]).pipe(Effect.orDie)
        const currency = totals[0]?.currency ?? null
        const series = currency === null
          ? fillSeries([], win)
          : fillSeries(
            yield* db.all<{ bucket: string; minor: number }>(sql`
              select strftime(${step.format}, ts / 1000, 'unixepoch') as bucket, sum(amount - refunded) as minor from ${payments}
              where site_id = ${siteId} and currency = ${currency} and ts >= ${since} and ts < ${until}
              group by 1`).pipe(
              Effect.map((rows) => rows.map((row) => ({ bucket: row.bucket, amount: toMajor(row.minor, currency) }))),
              Effect.orDie
            ),
            win
          )
        return {
          totals,
          previous,
          refunded: refunded.filter((money) => money.amount > 0),
          payments: counts?.payments ?? 0,
          customers: counts?.customers ?? 0,
          currency,
          series,
          topCustomers: customers.map((row): Customer => ({
            person: row.userId ?? row.email ?? "",
            userId: row.userId,
            email: row.email,
            currency: row.currency,
            amount: toMajor(row.minor, row.currency),
            payments: row.payments
          }))
        } satisfies Revenue
      })

      const forPeople = (siteId: string, userIds: ReadonlyArray<string>) =>
        userIds.length === 0
          ? Effect.succeed(new Map<string, ReadonlyArray<Money>>())
          : db
            .select({
              userId: payments.userId,
              currency: payments.currency,
              minor: sql<number>`sum(${payments.amount} - ${payments.refunded})`,
              n: sql<number>`count(*)`
            })
            .from(payments)
            .where(and(eq(payments.siteId, siteId), inArray(payments.userId, [...userIds])))
            .groupBy(payments.userId, payments.currency)
            .pipe(
              Effect.map((rows) => {
                const byUser = new Map<string, Array<{ currency: string; minor: number; n: number }>>()
                for (const row of rows) {
                  if (row.userId === null) continue
                  byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row])
                }
                return new Map([...byUser].map(([userId, list]) => [userId, toMoney(list)]))
              }),
              Effect.orDie
            )

      const saveImported = (source: ImportedSource, payment: ImportedPayment) =>
        Effect.gen(function* () {
          const userId = payment.userId ?? (payment.email === null || payment.siteId === "" ? null : yield* userByEmail(payment.siteId, payment.email))
          yield* db.transaction((tx) =>
            Effect.gen(function* () {
              yield* tx.delete(payments).where(and(eq(payments.source, source), eq(payments.id, payment.id)))
              yield* tx.insert(payments).values({ ...payment, userId, source })
            })
          ).pipe(Effect.orDie)
        })

      const linkEmails = db.run(sql`
        update ${payments} set user_id = (
          select p.user_id from ${profiles} p
          where p.site_id = ${payments.siteId} and lower(p.traits->>'email') = ${payments.email}
          order by p.last_seen desc limit 1)
        where user_id is null and email is not null and site_id != ''`).pipe(Effect.asVoid, Effect.orDie)

      return Payments.of({ record, list, revenue, between, forPeople, saveImported, linkEmails })
    })
  )
}

const toPayment = (row: typeof payments.$inferSelect): Payment => ({
  id: row.id,
  ts: row.ts,
  currency: row.currency,
  amount: toMajor(row.amount, row.currency),
  refunded: toMajor(row.refunded, row.currency),
  net: toMajor(row.amount - row.refunded, row.currency),
  userId: row.userId,
  email: row.email,
  description: row.description,
  source: row.source === "stripe" || row.source === "revenuecat" ? row.source : "api"
})

// Amounts in different currencies don't compare, so the currency paid in
// most often comes first.
export const toMoney = (rows: ReadonlyArray<{ readonly currency: string; readonly minor: number; readonly n: number }>): Array<Money> =>
  [...rows]
    .sort((a, b) => b.n - a.n || b.minor - a.minor)
    .map((row) => ({ currency: row.currency, amount: toMajor(row.minor, row.currency) }))

const fillSeries = (found: ReadonlyArray<RevenuePoint>, win: Window): Array<RevenuePoint> => {
  const byBucket = new Map(found.map((point) => [point.bucket, point.amount]))
  return bucketsOf(win).map((bucket) => ({ bucket, amount: byBucket.get(bucket) ?? 0 }))
}

