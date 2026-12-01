// Meta Ads Insights → meta_ads_daily. The logic lives in ONE place, netlify/shared/metaInsights.js (used by the scheduled
// function meta-daily-ingest and the backfill); this file only re-exports it for code under src/.
export * from '../../../netlify/shared/metaInsights.js'
