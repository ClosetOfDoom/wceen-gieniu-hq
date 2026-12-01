// Netlify Scheduled Function: meta-daily-ingest
//
// Every hour at :25: Meta Insights (level=ad, time_increment=1, the account's attribution setting) for the last 7 days
// (Warsaw = the ad account's time zone) → upsert into meta_ads_daily on (date, campaign_id, adset_id, ad_id).
// 7 days because Meta keeps attributing purchases to past clicks; every run rewrites them with what Meta says now.
// :25 so that the Make scenario's 06:00 write (which sets meta_purchases to 0 and has no funnel columns) is corrected
// within half an hour.
//
// All logic is in netlify/shared/metaInsights.js. Needs META_ACCESS_TOKEN, META_AD_ACCOUNT_ID, SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY in the Netlify environment; without them the run fails loudly (log line), never silently.

import { loadMetaConfig, ingestRange } from '../shared/metaInsights.js'
import { businessToday, businessDaysAgo } from '../shared/businessDay.js'

export default async function handler() {
  const until = businessToday()
  const since = businessDaysAgo(6, until)
  try {
    const cfg = loadMetaConfig(process.env)
    const r = await ingestRange(cfg, since, until)
    console.log('[meta-daily-ingest]', JSON.stringify({ ok: true, ...r }))
    return new Response(JSON.stringify({ ok: true, ...r }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  } catch (e) {
    console.error('[meta-daily-ingest] FAILED', since, until, String(e?.message ?? e).slice(0, 400))
    return new Response(JSON.stringify({ ok: false, since, until, error: String(e?.message ?? e).slice(0, 400) }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
}

export const config = { schedule: '25 * * * *' }
