import { sql } from "drizzle-orm"
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const sites = sqliteTable("sites", {
  id: text("id").primaryKey(),
  domain: text("domain").notNull(),
  createdAt: integer("created_at").notNull()
})

// One row per event, pageviews included. Session-level facts such as the
// referrer, UTM tags and language live on `sessions`.
export const events = sqliteTable(
  "events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    siteId: text("site_id").notNull(),
    name: text("name").notNull(),
    ts: integer("ts").notNull(),
    path: text("path").notNull(),
    visitor: text("visitor").notNull(),
    sessionId: text("session_id").notNull(),
    userId: text("user_id"),
    country: text("country"),
    browser: text("browser"),
    os: text("os"),
    device: text("device"),
    props: text("props")
  },
  (t) => [
    index("events_site_ts").on(t.siteId, t.ts),
    index("events_site_name_ts").on(t.siteId, t.name, t.ts),
    index("events_site_user_ts").on(t.siteId, t.userId, t.ts)
  ]
)

// Written by the ingest pipeline as events arrive, so the overview reads one
// small row per visit instead of scanning every event.
export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    siteId: text("site_id").notNull(),
    visitor: text("visitor").notNull(),
    userId: text("user_id"),
    startTs: integer("start_ts").notNull(),
    endTs: integer("end_ts").notNull(),
    pageviews: integer("pageviews").notNull(),
    events: integer("events").notNull(),
    entryPath: text("entry_path"),
    exitPath: text("exit_path"),
    referrer: text("referrer"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    country: text("country"),
    browser: text("browser"),
    os: text("os"),
    device: text("device"),
    language: text("language")
  },
  (t) => [
    index("sessions_site_start").on(t.siteId, t.startTs),
    index("sessions_site_visitor_end").on(t.siteId, t.visitor, t.endTs),
    // Covers the distinct-people count without touching the table.
    index("sessions_site_start_user").on(t.siteId, t.startTs, t.userId).where(sql`user_id is not null`)
  ]
)

// Per site, UTC day, dimension and value: what the overview shows. Written by
// the rollup job for finished days, so a 90-day overview sums ~100 rows a day
// instead of scanning every session. Anonymous visitor ids rotate daily, so
// summing daily unique visitors is exact for them.
export const rollups = sqliteTable(
  "rollups",
  {
    siteId: text("site_id").notNull(),
    day: text("day").notNull(),
    // a Dimension, or "_totals" for the day's totals with value ""
    dimension: text("dimension").notNull(),
    value: text("value").notNull(),
    visitors: integer("visitors").notNull(),
    // visits for session dimensions, events for pages and events
    count: integer("count").notNull(),
    // the rest are filled on "_totals" rows only
    pageviews: integer("pageviews").notNull().default(0),
    events: integer("events").notNull().default(0),
    bounces: integer("bounces").notNull().default(0),
    viewed: integer("viewed").notNull().default(0),
    duration: integer("duration").notNull().default(0)
  },
  (t) => [primaryKey({ columns: [t.siteId, t.dimension, t.day, t.value] })]
)

// People you identify with `smolstat.identify(userId, traits)`.
export const profiles = sqliteTable(
  "profiles",
  {
    siteId: text("site_id").notNull(),
    userId: text("user_id").notNull(),
    traits: text("traits").notNull(),
    firstSeen: integer("first_seen").notNull(),
    lastSeen: integer("last_seen").notNull(),
    country: text("country"),
    browser: text("browser"),
    os: text("os"),
    device: text("device")
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.userId] }),
    index("profiles_site_last_seen").on(t.siteId, t.lastSeen)
  ]
)

// Money a site took, recorded through POST /api/payments/:site or the SDK,
// imported from Stripe, or posted by RevenueCat's webhook. A payment belongs to a person by user id, or by email
// when it has none: the person whose `email` trait matches.
export const payments = sqliteTable(
  "payments",
  {
    // "" for a Stripe charge or RevenueCat purchase no route sends to a site yet
    siteId: text("site_id").notNull(),
    // Yours, Stripe's charge id, or RevenueCat's transaction id. Recording the same id again replaces it.
    id: text("id").notNull(),
    ts: integer("ts").notNull(),
    // In the currency's minor unit, such as cents.
    amount: integer("amount").notNull(),
    refunded: integer("refunded").notNull().default(0),
    // ISO 4217, upper case
    currency: text("currency").notNull(),
    userId: text("user_id"),
    // lower case
    email: text("email"),
    description: text("description"),
    // "api", "stripe" or "revenuecat"
    source: text("source").notNull(),
    // For routing a provider's payment to a site. Stripe: the product bought,
    // the host of the checkout's success URL, and a `site` set in its
    // metadata. RevenueCat: the app, and the `smolstat_site` attribute.
    product: text("product"),
    domain: text("domain"),
    siteHint: text("site_hint")
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.id] }),
    index("payments_site_ts").on(t.siteId, t.ts),
    index("payments_site_user").on(t.siteId, t.userId),
    index("payments_site_email").on(t.siteId, t.email),
    index("payments_source_id").on(t.source, t.id)
  ]
)

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull()
})
