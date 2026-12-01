// Netlify Function: campaign-data
// Campaign rows backend using service role (bypasses RLS on meta_ads_daily).
// Also checks v_daily_wix_meta_performance so the frontend can detect when
// aggregate Meta spend exists but campaign-level rows are missing.

import { withStanleyAuth } from '../shared/auth.js'
import { readTable } from '../shared/supabaseRead.js'
import { businessToday } from '../shared/businessDay.js'
import { splitAdSpend } from '../shared/adSpend.js'
import { loadMetaConfig, fetchRangeReach } from '../shared/metaInsights.js'

const CORS = {
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
}

// One read path for the whole directory: ordered and paged, never a bare limit
// that PostgREST can silently cap at 1000. See ../shared/supabaseRead.js for why.
// `filters` keeps its old shape ({ select, order, limit, ...postgrestFilters })
// so the call sites below did not have to change.
async function tryGet(supabaseUrl, serviceKey, table, filters = {}) {
  try {
    const { select = '*', order, limit, ...filterRest } = filters
    const data = await readTable(supabaseUrl, serviceKey, table, {
      select, order, limit: limit == null ? undefined : Number(limit), filters: filterRest,
    })
    return { ok: true, data, error: null }
  } catch (e) {
    return { ok: false, data: [], error: String(e?.message ?? e) }
  }
}

const handlerImpl = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS, body: '' }
  }
  if (event.httpMethod !== 'GET') {
    return {
      statusCode: 405,
      headers: { ...CORS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: false, error: 'Method not allowed' }),
    }
  }

  const supabaseUrl = process.env.SUPABASE_URL
  const serviceKey  = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!supabaseUrl || !serviceKey) {
    const missing = [!supabaseUrl && 'SUPABASE_URL', !serviceKey && 'SUPABASE_SERVICE_ROLE_KEY']
      .filter(Boolean).join(', ')
    return {
      statusCode: 500,
      headers: { ...CORS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: false, error: `Server env missing: ${missing}` }),
    }
  }

/**
 * Was this row reported per ad, or per campaign?
 *
 * Four rows in meta_ads_daily have no ad_id and no ad_name: 2026-06-12 and
 * 2026-06-13, two campaigns each. They come from the period when the ingest
 * pulled Meta at CAMPAIGN granularity, before it moved to ad granularity, and
 * they are the two earliest days in the table. The spend on them is real.
 *
 * The dashboard shows creatives, so a day like that would otherwise look like
 * a day whose ads all vanished. Saying which granularity a row carries lets
 * the panel say "campaign level, no ad breakdown" instead of showing a gap
 * that is not there.
 */
const rowGranularity = (r) =>
  String(r?.ad_id ?? '').trim() !== '' || String(r?.ad_name ?? '').trim() !== ''
    ? 'ad'
    : 'campaign'

  const today = businessToday()

  // ── Range mode: /campaign-data?from=YYYY-MM-DD&to=YYYY-MM-DD ───────────────
  // Aggregates meta_ads_daily per creative across the [from,to] window so the
  // Campaigns view can show today / yesterday / week / month. The header then
  // reflects the REAL dates present in the data (no date vs data mismatch).
  const qp = event.queryStringParameters || {}
  const from = qp.from
  const to   = qp.to
  if (from && to) {
    const rangeRes = await tryGet(supabaseUrl, serviceKey, 'meta_ads_daily', {
      select: '*',
      date:   [`gte.${from}`, `lte.${to}`],
      order:  'date.desc',
      // No limit: a long range on this table already exceeds the 1000-row cap,
      // and '3000' was a promise PostgREST would not keep. Paged instead.
    })
    const raw = rangeRes.data ?? []
    // Reach of the WHOLE range per ad set / ad: a separate Meta request without time_increment (reach is not additive).
    let metaRangeReach = null
    let metaRangeReachError = null
    try { metaRangeReach = await fetchRangeReach(loadMetaConfig(process.env), from, to) } catch (e) { metaRangeReachError = String(e?.message ?? e).slice(0, 200) }
    // Group per creative (campaign + ad) and sum the daily rows.
    const map = new Map()
    const dates = new Set()
    for (const r of raw) {
      if (r.date) dates.add(r.date)
      const key = `${r.campaign_id || ''}|${r.ad_name || r.campaign_name || ''}`
      const g = map.get(key) || {
        campaign_id: r.campaign_id ?? null,
        campaign_name: r.campaign_name ?? null,
        ad_name: r.ad_name ?? null,
        granularity: rowGranularity(r),
        spend: 0, impressions: 0, clicks: 0, link_clicks: 0,
        meta_purchases: 0, meta_purchase_value: 0,
      }
      g.spend              += Number(r.spend) || 0
      g.impressions        += Number(r.impressions) || 0
      g.clicks             += Number(r.clicks) || 0
      g.link_clicks        += Number(r.link_clicks) || 0
      g.meta_purchases     += Number(r.meta_purchases ?? r.purchases) || 0
      g.meta_purchase_value += Number(r.meta_purchase_value) || 0
      map.set(key, g)
    }
    const datesPresent = [...dates].sort()
    // Dates on which Meta was pulled per campaign. Reported as a list, not a
    // flag: a range can be half one granularity and half the other.
    const campaignLevelDates = [...new Set(
      raw.filter(r => rowGranularity(r) === 'campaign' && r.date).map(r => r.date),
    )].sort()
    const aggRows = [...map.values()]
      .map(g => ({ ...g, date: datesPresent[datesPresent.length - 1] ?? to }))
      .sort((a, b) => b.spend - a.spend)

    return {
      statusCode: 200,
      headers: { ...CORS, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ok: true,
        rows: aggRows,
        usedDate: datesPresent[datesPresent.length - 1] ?? '',
        requestedDate: to,
        rangeFrom: from,
        rangeTo: to,
        datesPresent,
        campaignLevelDates,
        // The UNGROUPED rows, one per ad per day, with their real dates.
        //
        // `rows` above is grouped per creative and every group is stamped with
        // the LAST date in the window, which makes it useless for anything
        // that filters by day. The alarm rules were doing exactly that: they
        // took campaignRows, kept the ones whose date fell in the last 7 full
        // days, and so reported "3 wierszy" for TYDZIEŃ and "0 wierszy" for
        // MIESIĄC — the month's groups were all stamped with today, and today
        // is not a full day.
        dailyRows: raw,
        // The same split every other figure uses, made from the same rows:
        // how much of this range's spend may be a denominator for Wix orders
        // and how much may not (Cogni). The panel shows both rather than one
        // number that silently differs from the global card's blended figure.
        spendSplit: splitAdSpend(raw),
        metaRangeReach,
        metaRangeReachError,
        rawRowCount: raw.length,
        sourceTable: 'meta_ads_daily',
        aggregateMetaSpendExists: aggRows.length > 0,
        aggregateLatestDate: datesPresent[datesPresent.length - 1] ?? null,
        aggregateSpendTotal: aggRows.reduce((s, g) => s + g.spend, 0),
        sourceMismatch: false,
        sourceMismatchExplanation: null,
        errors: { meta_ads_daily: rangeRes.error, v_daily_wix_meta_performance: null },
      }),
    }
  }

  // ── Fetch today's campaign rows from meta_ads_daily ───────────────────────

  const todayRes = await tryGet(supabaseUrl, serviceKey, 'meta_ads_daily', {
    select: '*',
    date:   `eq.${today}`,
    order:  'spend.desc',
    limit:  '200',
  })

  let rows = todayRes.data ?? []
  let usedDate = rows.length > 0 ? today : ''
  let requestedDate = today
  let metaAdsError = todayRes.error

  // Fallback: find latest available date
  if (rows.length === 0) {
    const latestDateRes = await tryGet(supabaseUrl, serviceKey, 'meta_ads_daily', {
      select: 'date',
      order:  'date.desc',
      limit:  '1',
    })

    if (latestDateRes.ok && latestDateRes.data.length > 0) {
      const latestDate = latestDateRes.data[0].date
      const latestRowsRes = await tryGet(supabaseUrl, serviceKey, 'meta_ads_daily', {
        select: '*',
        date:   `eq.${latestDate}`,
        order:  'spend.desc',
        limit:  '200',
      })
      if (latestRowsRes.ok) {
        rows = latestRowsRes.data ?? []
        usedDate = latestDate
        metaAdsError = latestRowsRes.error
      }
    }
  }

  // ── Check v_daily_wix_meta_performance for aggregate spend ────────────────
  // This is the source used by Command Center's Ad Spend KPI card.

  const perfRes = await tryGet(supabaseUrl, serviceKey, 'v_daily_wix_meta_performance', {
    select: 'date,meta_spend',
    order:  'date.desc',
    limit:  '7',
  })

  let aggregateMetaSpendExists = false
  let aggregateLatestDate = null
  let aggregateSpendTotal = 0
  let aggregateSpendLatest = 0

  if (perfRes.ok && Array.isArray(perfRes.data)) {
    aggregateSpendTotal = perfRes.data.reduce((s, r) => s + (Number(r.meta_spend) || 0), 0)
    aggregateMetaSpendExists = aggregateSpendTotal > 0
    if (perfRes.data.length > 0) {
      aggregateLatestDate  = perfRes.data[0].date ?? null
      aggregateSpendLatest = Number(perfRes.data[0].meta_spend) || 0
    }
  }

  // ── Source mismatch detection ─────────────────────────────────────────────
  // Mismatch: Command Center shows spend but Campaigns has no rows.

  const sourceMismatch = aggregateMetaSpendExists && rows.length === 0

  return {
    statusCode: 200,
    headers: { ...CORS, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ok:           true,
      rows,
      usedDate,
      requestedDate,
      sourceTable:            'meta_ads_daily',
      aggregateMetaSpendExists,
      aggregateLatestDate,
      aggregateSpendTotal,
      aggregateSpendLatest,
      sourceMismatch,
      sourceMismatchExplanation: sourceMismatch
        ? `v_daily_wix_meta_performance has ${aggregateSpendTotal.toFixed(2)} PLN Meta spend (last 7 days), but meta_ads_daily has 0 campaign rows. The Meta webhook may write to a different table or the data has not been ingested at the campaign level.`
        : null,
      errors: {
        meta_ads_daily:                metaAdsError,
        v_daily_wix_meta_performance:  perfRes.error,
      },
    }),
  }
}

// Every function of this site sits behind the shared password (netlify/shared/auth.js).
export const handler = withStanleyAuth(handlerImpl)
