// Meta Insights backfill into meta_ads_daily (the same code as the hourly meta-daily-ingest).
//   node scripts/meta-backfill.mjs 2026-11-01 2026-11-30
// Needs META_ACCESS_TOKEN, META_AD_ACCOUNT_ID, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY in the environment.
import { loadMetaConfig, ingestRange } from '../netlify/shared/metaInsights.js'

const [since, until] = process.argv.slice(2)
if (!/^\d{4}-\d{2}-\d{2}$/.test(since ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(until ?? '')) {
  console.error('usage: node scripts/meta-backfill.mjs YYYY-MM-DD YYYY-MM-DD')
  process.exit(2)
}
const r = await ingestRange(loadMetaConfig(process.env), since, until)
console.log(JSON.stringify(r))
