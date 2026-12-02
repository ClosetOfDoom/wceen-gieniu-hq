// metaInsights.js — Meta Ads Insights → meta_ads_daily. THE single source of the Meta ingest logic
// (the scheduled function meta-daily-ingest, the backfill script and src/lib/meta/insights.ts all use this file).
//
// Request: level=ad, time_increment=1, use_account_attribution_setting=true (the account's own attribution window,
// the same as Ads Manager, so the numbers agree with an Ads Manager export). The day is date_start, which Meta gives in
// the ad account's time zone (WCEEN: Europe/Warsaw).
//
// Every funnel count is META'S OWN PIXEL COUNT: no UTM, never joinable to a Wix order, never mixed into a CPA or ROAS
// measured against Wix.
//
// reach / frequency are NOT additive across days. Range reach comes from a separate request WITHOUT time_increment
// (fetchRangeReach), never from summing daily rows.

export const DEFAULT_GRAPH_VERSION = 'v21.0'

/** The Meta action types this ingest reads. One type per metric: Meta reports the same event under several names
 *  (purchase, omni_purchase, offsite_conversion.fb_pixel_purchase …) and summing two of them doubles it. */
export const ACTION = Object.freeze({
  LANDING_PAGE_VIEW: 'landing_page_view',
  ADD_TO_CART: 'offsite_conversion.fb_pixel_add_to_cart',
  INITIATE_CHECKOUT: 'offsite_conversion.fb_pixel_initiate_checkout',
  PURCHASE: 'offsite_conversion.fb_pixel_purchase',
})

/**
 * cost_per_action_type does NOT use the offsite_conversion.fb_pixel_* names (checked live 2026-12-01: it lists
 * initiate_checkout / purchase only). Its value is spend ÷ the same count (279.81 PLN ÷ 17 pixel checkouts = 16.459412).
 */
export const COST_ACTION = Object.freeze({
  INITIATE_CHECKOUT: 'initiate_checkout',
  PURCHASE: 'purchase',
})

export const INSIGHT_FIELDS = Object.freeze([
  'date_start', 'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name',
  'spend', 'impressions', 'clicks', 'reach', 'cpm', 'frequency',
  'inline_link_clicks', 'inline_link_click_ctr', 'cost_per_inline_link_click',
  'actions', 'cost_per_action_type', 'action_values',
])

/** The row key of meta_ads_daily (UNIQUE meta_ads_daily_upsert_unique), the same one the Make scenario writes on. */
export const CONFLICT_TARGET = 'date,campaign_id,adset_id,ad_id'

export function loadMetaConfig(env) {
  const need = (name) => {
    const v = env[name]
    if (!v || !String(v).trim()) throw new Error(`Missing environment variable ${name}. Meta ingest cannot run without it.`)
    return String(v).trim()
  }
  const account = need('META_AD_ACCOUNT_ID')
  return {
    accessToken: need('META_ACCESS_TOKEN'),
    adAccountId: account.startsWith('act_') ? account : `act_${account}`,
    graphVersion: env.META_GRAPH_VERSION?.trim() || DEFAULT_GRAPH_VERSION,
    supabaseUrl: env.SUPABASE_URL ? String(env.SUPABASE_URL).trim() : null,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY ? String(env.SUPABASE_SERVICE_ROLE_KEY).trim() : null,
  }
}

// ── parsing ─────────────────────────────────────────────────────────────────

/** A Meta numeric string → number; missing / empty / not a number → null (never invented as 0). */
export function metaNumber(v) {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * Count of one action type from `actions` (or a value from `action_values`).
 * Meta leaves an action type out of the list when it did not happen, and leaves the whole list out when nothing
 * happened: for a row that exists (it had delivery) both mean 0 events.
 */
export function actionCount(actions, type) {
  if (!Array.isArray(actions)) return 0
  const hit = actions.find((a) => a?.action_type === type)
  return hit ? metaNumber(hit.value) ?? 0 : 0
}

/**
 * Cost per one action type from `cost_per_action_type`. No events → no cost: null, never 0 (a cost of 0 would read as
 * "free").
 */
export function costPerAction(costs, type) {
  if (!Array.isArray(costs)) return null
  const hit = costs.find((a) => a?.action_type === type)
  return hit ? metaNumber(hit.value) : null
}

/** Meta insight row (level=ad, one day) → meta_ads_daily row. */
export function mapInsightRow(r, syncedAt = new Date().toISOString()) {
  return {
    date: r.date_start,
    campaign_id: r.campaign_id ?? null,
    campaign_name: r.campaign_name ?? null,
    adset_id: r.adset_id ?? null,
    adset_name: r.adset_name ?? null,
    ad_id: r.ad_id ?? null,
    ad_name: r.ad_name ?? null,
    spend: metaNumber(r.spend) ?? 0,
    impressions: metaNumber(r.impressions) ?? 0,
    clicks: metaNumber(r.clicks) ?? 0,
    cpm: metaNumber(r.cpm),
    reach: metaNumber(r.reach),
    frequency: metaNumber(r.frequency),
    link_clicks: metaNumber(r.inline_link_clicks) ?? 0,
    link_ctr: metaNumber(r.inline_link_click_ctr),
    cost_per_link_click: metaNumber(r.cost_per_inline_link_click),
    landing_page_views: actionCount(r.actions, ACTION.LANDING_PAGE_VIEW),
    add_to_cart: actionCount(r.actions, ACTION.ADD_TO_CART),
    initiate_checkout: actionCount(r.actions, ACTION.INITIATE_CHECKOUT),
    meta_purchases: actionCount(r.actions, ACTION.PURCHASE),
    meta_purchase_value: actionCount(r.action_values, ACTION.PURCHASE),
    cost_per_initiate_checkout: costPerAction(r.cost_per_action_type, COST_ACTION.INITIATE_CHECKOUT),
    cost_per_purchase: costPerAction(r.cost_per_action_type, COST_ACTION.PURCHASE),
    meta_synced_at: syncedAt,
    // The Meta answer for this ad-day as received (metaCoverage reads whether Meta was pulled for a day from it;
    // after Make was switched off on 2026-12-01 nothing else writes it).
    raw_payload: r,
  }
}

// ── Graph API ───────────────────────────────────────────────────────────────

const RATE_LIMIT_CODES = new Set([4, 17, 613])
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function graphGet(url, fetchImpl = fetch) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(url)
    const text = await res.text()
    let json
    try { json = JSON.parse(text) } catch { throw new Error(`Graph API returned non-JSON (HTTP ${res.status})`) }
    if (res.ok && !json.error) return json
    const code = typeof json.error?.code === 'number' ? json.error.code : null
    if (code !== null && RATE_LIMIT_CODES.has(code) && attempt < 4) { await sleep(2000 * 2 ** attempt); continue }
    throw new Error(`Graph API error: ${json.error?.message ?? `HTTP ${res.status}`}`)
  }
}

/** Every insight row of the account for [since, until], following paging to the end. */
export async function fetchInsights(cfg, { since, until, level = 'ad', daily = true, fields = INSIGHT_FIELDS }, fetchImpl = fetch) {
  const url = new URL(`https://graph.facebook.com/${cfg.graphVersion}/${cfg.adAccountId}/insights`)
  url.searchParams.set('level', level)
  if (daily) url.searchParams.set('time_increment', '1')
  url.searchParams.set('time_range', JSON.stringify({ since, until }))
  url.searchParams.set('fields', fields.join(','))
  url.searchParams.set('use_account_attribution_setting', 'true')
  url.searchParams.set('limit', '500')
  url.searchParams.set('access_token', cfg.accessToken)
  const out = []
  let next = url.toString()
  while (next) {
    const json = await graphGet(next, fetchImpl)
    if (!Array.isArray(json.data)) throw new Error('Graph API response has no data array')
    out.push(...json.data)
    next = json.paging?.next ?? null
  }
  return out
}

/**
 * Reach and frequency of the WHOLE range (no time_increment), per ad set and per ad. Daily reach is never summed.
 * → { adsets: { [adset_id]: { reach, frequency, impressions } }, ads: { [ad_id]: { … } } }
 */
export async function fetchRangeReach(cfg, since, until, fetchImpl = fetch) {
  const pick = (rows, key) => Object.fromEntries(rows.map((r) => [r[key], { reach: metaNumber(r.reach), frequency: metaNumber(r.frequency), impressions: metaNumber(r.impressions) }]))
  const [adsets, ads] = await Promise.all([
    fetchInsights(cfg, { since, until, level: 'adset', daily: false, fields: ['adset_id', 'reach', 'frequency', 'impressions'] }, fetchImpl),
    fetchInsights(cfg, { since, until, level: 'ad', daily: false, fields: ['ad_id', 'reach', 'frequency', 'impressions'] }, fetchImpl),
  ])
  return { adsets: pick(adsets, 'adset_id'), ads: pick(ads, 'ad_id') }
}

// ── Supabase ────────────────────────────────────────────────────────────────

/** Upsert on (date, campaign_id, adset_id, ad_id). Only the columns in the payload change: Make's own columns stay. */
export async function upsertRows(cfg, rows, fetchImpl = fetch) {
  if (!rows.length) return 0
  if (!cfg.supabaseUrl || !cfg.serviceRoleKey) throw new Error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY: cannot write meta_ads_daily')
  const bad = rows.filter((r) => !r.date || !r.ad_id || !r.adset_id || !r.campaign_id)
  if (bad.length) throw new Error(`${bad.length} row(s) without date / campaign / ad set / ad id: refusing to upsert (they would duplicate)`)
  let written = 0
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500)
    const res = await fetchImpl(`${cfg.supabaseUrl}/rest/v1/meta_ads_daily?on_conflict=${CONFLICT_TARGET}`, {
      method: 'POST',
      headers: { apikey: cfg.serviceRoleKey, Authorization: `Bearer ${cfg.serviceRoleKey}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(chunk),
    })
    if (!res.ok) throw new Error(`Supabase upsert failed (HTTP ${res.status}): ${(await res.text().catch(() => '')).slice(0, 300)}`)
    written += chunk.length
  }
  return written
}

/** Fetch [since, until] day by day at ad level and upsert it. */
export async function ingestRange(cfg, since, until, fetchImpl = fetch) {
  const insights = await fetchInsights(cfg, { since, until }, fetchImpl)
  const syncedAt = new Date().toISOString()
  const rows = insights.map((r) => mapInsightRow(r, syncedAt))
  const written = await upsertRows(cfg, rows, fetchImpl)
  return { since, until, fetched: insights.length, written }
}
