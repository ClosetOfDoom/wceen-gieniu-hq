import { businessToday } from './businessDay'
import type { MetaAdDaily } from '../services/data'
import { bustUrl } from '../utils/cacheBust'
import { adScopeOf, isExcludedFromWixBlended, type AdScope, type AdSpendSplit } from './adSpend'
import { stanleyFetch } from './stanleyAuth'

// ── Types ─────────────────────────────────────────────────────────────────────

export type CampaignScope = 'JSU' | 'JZK' | 'ALL'
export type CampaignStatus = 'efficient' | 'expensive' | 'zero-attribution' | 'needs-watch' | 'unclassified'

// Funnel scope by campaign_name PREFIX (auto-catches new creatives; no hardcoded
// name list). PP-* → memory, 3T-* → language, COGNI-* → cogni, anything else →
// unknown (marked in the UI, no diagnosis — we do not guess).
//
// The prefixes live in netlify/shared/adSpend.js, not here: the same rule has
// to decide which spend is blended on the server, and two copies of a prefix
// table is how a campaign ends up "cogni" in one place and "unknown" in the next.
export type FunnelScope = AdScope

export interface ScopeThresholds { target: number; alarm: number; noScale: number | null }
export const SCOPE_THRESHOLDS: Record<FunnelScope, ScopeThresholds | null> = {
  memory:   { target: 40, alarm: 50, noScale: 60 },   // Pakiet Pamięciowy
  language: { target: 25, alarm: 35, noScale: null }, // Pakiet Językowy / 3T
  // Cogni is sold through Stripe: no Wix order can ever be attributed to it, so
  // a CPA threshold for it would be a number with nothing to be compared to.
  cogni:    null,
  unknown:  null,
}

export function funnelScope(campaignName: string | null | undefined): FunnelScope {
  return adScopeOf(campaignName)
}

export interface CampaignEntry {
  campaign_id: string
  campaign_name: string
  ad_name: string        // ad_name when available, falls back to campaign_name
  /**
   * Whether Meta reported this row per ad or per campaign.
   *
   * Four rows — 2026-06-12 and 2026-06-13, two campaigns each — predate the
   * move to ad granularity and carry no ad_id or ad_name. Their spend is real.
   * Without this field the panel shows `ad_name` falling back to the campaign
   * name and the reader cannot tell a creative from a whole campaign.
   */
  granularity: 'ad' | 'campaign'
  date: string
  spend: number
  purchases: number
  metaPurchaseValue: number
  impressions: number
  clicks: number
  linkClicks: number
  ctr: number | null
  cpc: number | null
  cpm: number | null
  metaCpa: number | null
  scope: CampaignScope
  funnelScope: FunnelScope
  status: CampaignStatus
  spendShare: number
  purchaseShare: number
}

export interface CampaignTotals {
  spend: number
  purchases: number
  metaPurchaseValue: number
  metaCpa: number | null
  impressions: number
  linkClicks: number
}

export interface CampaignDiagnosis {
  requestedDate: string
  usedDate: string
  isStale: boolean
  scope: CampaignScope
  rowCount: number
  allRowCount: number
  campaigns: CampaignEntry[]
  totals: CampaignTotals
  bestCampaign: CampaignEntry | null
  worstCampaign: CampaignEntry | null
  zeroAttribution: CampaignEntry[]
  diagnosisText: string
}

// ── Scope classifier ──────────────────────────────────────────────────────────

function normalizeForMatch(s: string): string {
  return s.toLowerCase()
    .replace(/ą/g, 'a').replace(/ę/g, 'e').replace(/ó/g, 'o')
    .replace(/ś/g, 's').replace(/ź/g, 'z').replace(/ż/g, 'z')
    .replace(/ć/g, 'c').replace(/ń/g, 'n').replace(/ł/g, 'l')
    .replace(/[^a-z0-9 ]/g, ' ')
}

export function classifyCampaignScope(name: string): CampaignScope {
  const n = normalizeForMatch(name)
  // Language funnel (JZK scope): Językozak AI + the 3T-TRIPWIRE language tripwire
  // ("3 Zadziwiające Techniki Nauki Języków"). Prefix/pattern based so new
  // creatives (3T-*, JZK-*) are picked up without a hardcoded name list.
  const jzkPatterns = [
    'jezykozak', 'jzk', 'language', 'jezyk', 'nauka jezykow', 'nauka jezyk',
    '3t', 'tripwire', 'zadziwiajace', 'techniki nauki',
  ]
  if (/(?:^| )3t(?:$| |-)/.test(n) || jzkPatterns.some(p => n.includes(p))) return 'JZK'
  // Memory funnel (JSU/Memory scope): Pakiet Pamięciowy + JSU course. PP-* prefix.
  const jsuPatterns = ['pamiec', 'memory', 'pakiet pamiec', 'jsu', 'jak sie uczyc']
  if (/(?:^| )pp(?:$| |-)/.test(n) || jsuPatterns.some(p => n.includes(p))) return 'JSU'
  return 'ALL'
}

// ── Status classifier ─────────────────────────────────────────────────────────

function classifyStatus(
  spend: number,
  purchases: number,
  metaCpa: number | null,
  spendShare: number,
  scope: FunnelScope = 'unknown',
): CampaignStatus {
  // Cogni sells through Stripe, so the Wix/Meta purchase event never fires for
  // it. "Zero attribution — burning budget" would be a verdict on a measurement
  // that does not apply, so it gets none.
  if (isExcludedFromWixBlended(scope)) return 'unclassified'
  if (spend > 10 && purchases === 0) return 'zero-attribution'
  if (purchases > 0 && metaCpa !== null) {
    const t = SCOPE_THRESHOLDS[scope]
    // Unknown scope → no CPA threshold, so no efficient/expensive verdict (no guessing).
    if (!t) return 'unclassified'
    // Efficient/expensive boundary = THIS scope's alarm (memory 50, language 35).
    return metaCpa < t.alarm ? 'efficient' : 'expensive'
  }
  if (spendShare > 0.60) return 'needs-watch'
  return 'unclassified'
}

// ── Pure builder ──────────────────────────────────────────────────────────────

export function buildCampaignDiagnosis(
  allRows: MetaAdDaily[],
  scope: CampaignScope,
  requestedDate: string,
  usedDate: string,
): CampaignDiagnosis {
  const today = businessToday()
  const isStale = usedDate !== '' && usedDate < (requestedDate || today)

  const totalSpend     = allRows.reduce((s, r) => s + (r.spend ?? 0), 0)
  const totalPurchases = allRows.reduce((s, r) => s + (r.meta_purchases ?? r.purchases ?? 0), 0)

  // Build all entries
  const allEntries: CampaignEntry[] = allRows.map(r => {
    const spend     = r.spend     ?? 0
    const purchases = r.meta_purchases ?? r.purchases ?? 0
    const lc  = r.link_clicks ?? 0
    const imp = r.impressions ?? 0
    const ctr = r.ctr ?? (lc > 0 && imp > 0 ? (lc / imp) * 100 : null)
    const cpc = r.cpc ?? (lc > 0 && spend > 0 ? spend / lc : null)
    const metaCpa    = purchases > 0 ? spend / purchases : null
    const spendShare = totalSpend > 0 ? spend / totalSpend : 0
    const purchaseShare = totalPurchases > 0 ? purchases / totalPurchases : 0
    const campaignName = r.campaign_name ?? r.campaign_id ?? '?'
    const adName = r.ad_name && r.ad_name !== r.campaign_name ? r.ad_name : campaignName
    // Trust the server when it says; otherwise read it off the row. An empty
    // string is as absent as null — it is what these rows actually carry.
    const granularity: 'ad' | 'campaign' = (r as { granularity?: string }).granularity === 'campaign'
      ? 'campaign'
      : (r as { granularity?: string }).granularity === 'ad'
        ? 'ad'
        : (String((r as { ad_id?: string }).ad_id ?? '').trim() !== ''
           || String(r.ad_name ?? '').trim() !== '')
          ? 'ad'
          : 'campaign'
    // Scope from ad AND campaign name (a 3T ad may sit under a language campaign).
    const scope = classifyCampaignScope(`${r.ad_name ?? ''} ${r.campaign_name ?? ''}`)
    // Funnel scope by PREFIX — drives CPA thresholds, the efficient/expensive verdict
    // and card colour. Prefer the campaign name (PP-/3T-), fall back to the ad name.
    const fScope = funnelScope(r.campaign_name || r.ad_name)
    return {
      campaign_id:        r.campaign_id    ?? '',
      campaign_name:      campaignName,
      ad_name:            adName,
      granularity,
      date:               r.date           ?? usedDate,
      spend,
      purchases,
      metaPurchaseValue:  r.meta_purchase_value ?? 0,
      impressions:        r.impressions    ?? 0,
      clicks:             r.clicks         ?? 0,
      linkClicks:         r.link_clicks    ?? 0,
      ctr,
      cpc,
      cpm:               r.cpm            ?? null,
      metaCpa,
      scope,
      funnelScope:       fScope,
      status:            classifyStatus(spend, purchases, metaCpa, spendShare, fScope),
      spendShare,
      purchaseShare,
    }
  })

  // Filter by scope (unclassified 'ALL' entries are included in every view)
  const filtered = scope === 'ALL'
    ? allEntries
    : allEntries.filter(e => e.scope === scope || e.scope === 'ALL')

  const withPurchases = filtered.filter(e => e.purchases > 0 && e.spend > 0)
  const bestCampaign  = withPurchases.length > 0
    ? withPurchases.reduce((best, curr) => (curr.metaCpa ?? Infinity) < (best.metaCpa ?? Infinity) ? curr : best)
    : null
  const worstCampaign = withPurchases.length > 1
    ? withPurchases.reduce((worst, curr) => (curr.metaCpa ?? 0) > (worst.metaCpa ?? 0) ? curr : worst)
    : null
  const zeroAttribution = filtered.filter(e => e.status === 'zero-attribution')

  const totSpend    = filtered.reduce((s, e) => s + e.spend, 0)
  const totPurch    = filtered.reduce((s, e) => s + e.purchases, 0)
  const totValue    = filtered.reduce((s, e) => s + e.metaPurchaseValue, 0)
  const totImpress  = filtered.reduce((s, e) => s + e.impressions, 0)
  const totClicks   = filtered.reduce((s, e) => s + e.linkClicks, 0)

  const totals: CampaignTotals = {
    spend:              totSpend,
    purchases:          totPurch,
    metaPurchaseValue:  totValue,
    metaCpa:            totPurch > 0 ? totSpend / totPurch : null,
    impressions:        totImpress,
    linkClicks:         totClicks,
  }

  // Diagnosis text
  const lines: string[] = []
  if (filtered.length === 0) {
    lines.push('No Meta campaign rows found in meta_ads_daily.')
    lines.push(`latestMetaDate: none  rowCount: 0`)
  } else {
    if (isStale) lines.push(`Today's Meta campaign rows are not in yet. Showing latest available data from ${usedDate}.`)
    if (bestCampaign) {
      lines.push(`Best: "${bestCampaign.ad_name}" — ${bestCampaign.purchases} purchases at ${(bestCampaign.metaCpa ?? 0).toFixed(0)} PLN CPA.`)
    }
    if (worstCampaign && worstCampaign !== bestCampaign) {
      lines.push(`Most expensive: "${worstCampaign.ad_name}" — CPA ${(worstCampaign.metaCpa ?? 0).toFixed(0)} PLN.`)
    }
    if (zeroAttribution.length > 0) {
      lines.push(`Zero-attribution: ${zeroAttribution.map(e => `"${e.ad_name}"`).join(', ')} — spending ${zeroAttribution.reduce((s, e) => s + e.spend, 0).toFixed(0)} PLN with 0 Meta purchases.`)
    }
    if (totPurch === 0 && totSpend > 0) {
      lines.push(`Meta has spend rows but reports zero purchases. This is zero-attribution, not missing data.`)
      lines.push(`Ranked by spend: ${filtered.slice(0, 3).map(e => `"${e.ad_name}" (${e.spend.toFixed(0)} PLN)`).join(', ')}.`)
    }
    if (totPurch > 0) {
      lines.push(`Total: ${totSpend.toFixed(0)} PLN spend, ${totPurch} Meta purchases, avg CPA ${(totals.metaCpa ?? 0).toFixed(0)} PLN.`)
    }
  }

  return {
    requestedDate: requestedDate || today,
    usedDate,
    isStale,
    scope,
    rowCount: filtered.length,
    allRowCount: allEntries.length,
    campaigns: filtered,
    totals,
    bestCampaign,
    worstCampaign,
    zeroAttribution,
    diagnosisText: lines.join('\n'),
  }
}

// ── Async fetcher (backend, service role) ─────────────────────────────────────
// Uses /.netlify/functions/campaign-data so the anon key RLS restriction on
// meta_ads_daily does not affect Campaigns page.

export interface CampaignFetchResult {
  /** Grouped per creative. Every group carries the LAST date of the window. */
  rows: MetaAdDaily[]
  /**
   * Ungrouped, one row per ad per day, with real dates.
   *
   * Anything that filters by day must use this. `rows` cannot answer a
   * question about a particular date, because the grouping threw the dates
   * away and stamped them all with the window's last one.
   */
  dailyRows: MetaAdDaily[]
  /** The blended / excluded split of this range's campaign spend. Null in single-day mode. */
  spendSplit?: AdSpendSplit | null
  metaRangeReach?: import('./metaFunnel').RangeReachMap | null
  metaRangeReachError?: string | null
  usedDate: string
  requestedDate: string
  aggregateMetaSpendExists: boolean
  aggregateLatestDate: string | null
  aggregateSpendTotal: number
  sourceMismatch: boolean
  sourceMismatchExplanation: string | null
  fetchError: string | null  // null = success or empty; non-null = network/auth error
  datesPresent?: string[]     // real dates in the data (range mode) — fixes header mismatch
  rangeFrom?: string
  rangeTo?: string
}

// Pass { from, to } (Warsaw YYYY-MM-DD) to aggregate a range per creative; omit
// for the legacy today/latest single-day behaviour.
export async function fetchCampaignRows(range?: { from: string; to: string }): Promise<CampaignFetchResult> {
  const today = businessToday()
  const empty: CampaignFetchResult = {
    rows: [], dailyRows: [], usedDate: '', requestedDate: today,
    aggregateMetaSpendExists: false, aggregateLatestDate: null,
    aggregateSpendTotal: 0, sourceMismatch: false, sourceMismatchExplanation: null,
    fetchError: null,
  }

  try {
    const base = range
      ? `/.netlify/functions/campaign-data?from=${range.from}&to=${range.to}`
      : '/.netlify/functions/campaign-data'
    const res = await stanleyFetch(bustUrl(base), {
      headers: { Accept: 'application/json', 'Cache-Control': 'no-store' },
    })
    if (!res.ok) {
      const errMsg = `HTTP ${res.status}`
      console.warn('campaign-data HTTP error:', errMsg)
      return { ...empty, fetchError: errMsg }
    }
    const json = await res.json() as {
      ok: boolean
      rows: MetaAdDaily[]
      usedDate: string
      requestedDate: string
      aggregateMetaSpendExists: boolean
      aggregateLatestDate: string | null
      aggregateSpendTotal: number
      sourceMismatch: boolean
      sourceMismatchExplanation: string | null
      dailyRows?: MetaAdDaily[]
      spendSplit?: AdSpendSplit | null
  metaRangeReach?: import('./metaFunnel').RangeReachMap | null
  metaRangeReachError?: string | null
      datesPresent?: string[]
      rangeFrom?: string
      rangeTo?: string
      errors?: { meta_ads_daily?: string | null; v_daily_wix_meta_performance?: string | null }
    }
    if (!json.ok) {
      console.warn('campaign-data returned ok=false')
      return { ...empty, fetchError: 'Backend returned ok: false' }
    }
    // Surface a silent DB error (e.g. column not found in meta_ads_daily)
    const dbError = json.errors?.meta_ads_daily ?? null
    if (dbError) {
      console.warn('campaign-data meta_ads_daily error:', dbError)
    }
    return {
      rows:                      json.rows ?? [],
      dailyRows:                 json.dailyRows ?? [],
      metaRangeReach:            json.metaRangeReach ?? null,
      metaRangeReachError:       json.metaRangeReachError ?? null,
      spendSplit:                json.spendSplit ?? null,
      usedDate:                  json.usedDate ?? '',
      requestedDate:             json.requestedDate ?? today,
      aggregateMetaSpendExists:  json.aggregateMetaSpendExists ?? false,
      aggregateLatestDate:       json.aggregateLatestDate ?? null,
      aggregateSpendTotal:       json.aggregateSpendTotal ?? 0,
      sourceMismatch:            json.sourceMismatch ?? false,
      sourceMismatchExplanation: json.sourceMismatchExplanation ?? null,
      datesPresent:              json.datesPresent,
      rangeFrom:                 json.rangeFrom,
      rangeTo:                   json.rangeTo,
      fetchError:                (json.rows ?? []).length === 0 && dbError ? dbError : null,
    }
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : String(e)
    console.warn('fetchCampaignRows backend error:', errMsg)
    return { ...empty, fetchError: errMsg }
  }
}
