// metaFunnel.ts — the Meta pixel funnel per ad set and per ad for a date range, and the "TEST vs ZESTAW GŁÓWNY" block.
//
// Everything here is META'S OWN PIXEL COUNT (meta_ads_daily, written by the Meta Insights ingest): never Wix orders,
// never combined with the Wix CPA / ROAS. Only rows the ingest confirmed (meta_synced_at set) are summed: rows the Make
// scenario wrote on its own carry no funnel columns and, for some campaigns, a date shifted by one day.
// Reach / frequency of the range come from a separate Meta request without time_increment (never a sum of days).

export interface FunnelRow {
  date: string
  campaign_id?: string | null
  adset_id?: string | null
  adset_name?: string | null
  ad_id?: string | null
  ad_name?: string | null
  spend?: number | string | null
  impressions?: number | null
  link_clicks?: number | null
  landing_page_views?: number | null
  add_to_cart?: number | null
  initiate_checkout?: number | null
  meta_purchases?: number | null
  meta_synced_at?: string | null
}

export interface RangeReachMap {
  adsets: Record<string, { reach: number | null; frequency: number | null }>
  ads: Record<string, { reach: number | null; frequency: number | null }>
}

export interface FunnelLine {
  id: string
  name: string
  adsetName?: string
  spend: number
  impressions: number
  linkClicks: number
  landingPageViews: number
  addToCart: number
  initiateCheckout: number
  purchases: number
  cpm: number | null
  ctr: number | null
  costPerLinkClick: number | null
  lpvRate: number | null
  costPerCheckout: number | null
  checkoutRate: number | null
  costPerPurchase: number | null
  reach: number | null
  frequency: number | null
}

const div = (a: number, b: number): number | null => (b > 0 ? a / b : null)

function finish(id: string, name: string, s: Omit<FunnelLine, 'id' | 'name' | 'cpm' | 'ctr' | 'costPerLinkClick' | 'lpvRate' | 'costPerCheckout' | 'checkoutRate' | 'costPerPurchase' | 'reach' | 'frequency'>, r?: { reach: number | null; frequency: number | null }): FunnelLine {
  return {
    id, name, ...s,
    cpm: s.impressions > 0 ? (s.spend / s.impressions) * 1000 : null,
    ctr: div(s.linkClicks, s.impressions),
    costPerLinkClick: div(s.spend, s.linkClicks),
    lpvRate: div(s.landingPageViews, s.linkClicks),
    costPerCheckout: div(s.spend, s.initiateCheckout),
    checkoutRate: div(s.initiateCheckout, s.landingPageViews),
    costPerPurchase: div(s.spend, s.purchases),
    reach: r?.reach ?? null,
    frequency: r?.frequency ?? null,
  }
}

/** Ad sets and ads with spend in the range, from ingest-confirmed rows. `skipped` = rows left out (not confirmed by Meta). */
export function buildFunnel(rows: readonly FunnelRow[], reach: RangeReachMap | null): { adsets: FunnelLine[]; ads: FunnelLine[]; skipped: number } {
  const confirmed = rows.filter((r) => r.meta_synced_at)
  const skipped = rows.filter((r) => !r.meta_synced_at && Number(r.spend) > 0).length
  type Acc = { name: string; adsetName?: string; spend: number; impressions: number; linkClicks: number; landingPageViews: number; addToCart: number; initiateCheckout: number; purchases: number }
  const add = (m: Map<string, Acc>, key: string, name: string, r: FunnelRow, adsetName?: string) => {
    const a = m.get(key) ?? { name, adsetName, spend: 0, impressions: 0, linkClicks: 0, landingPageViews: 0, addToCart: 0, initiateCheckout: 0, purchases: 0 }
    a.spend += Number(r.spend) || 0
    a.impressions += Number(r.impressions) || 0
    a.linkClicks += Number(r.link_clicks) || 0
    a.landingPageViews += Number(r.landing_page_views) || 0
    a.addToCart += Number(r.add_to_cart) || 0
    a.initiateCheckout += Number(r.initiate_checkout) || 0
    a.purchases += Number(r.meta_purchases) || 0
    m.set(key, a)
  }
  const adsets = new Map<string, Acc>()
  const ads = new Map<string, Acc>()
  for (const r of confirmed) {
    if (r.adset_id) add(adsets, r.adset_id, r.adset_name ?? r.adset_id, r)
    if (r.ad_id) add(ads, r.ad_id, r.ad_name ?? r.ad_id, r, r.adset_name ?? undefined)
  }
  const out = (m: Map<string, Acc>, kind: 'adsets' | 'ads') => [...m.entries()]
    .filter(([, a]) => a.spend > 0)
    .map(([id, a]) => {
      const { name, ...sums } = a
      return finish(id, name, sums, reach?.[kind]?.[id])
    })
    .sort((a, b) => b.spend - a.spend)
  return { adsets: out(adsets, 'adsets'), ads: out(ads, 'ads'), skipped }
}

/** Campaign PP-22.06.2026: the test ad set against the main one. Recognised by id, never by name. */
export const TEST_VS_MAIN = Object.freeze({
  campaignId: '120247857229080607',
  campaignName: 'PP-22.06.2026',
  mainAdsetId: '120247857229110607',
  testAdsetId: '120251074888700607',
  /** "TEST TAŃSZY" only when the test is at least this much cheaper on BOTH costs. */
  cheaperBy: 0.15,
})

export interface TestVsMain {
  main: FunnelLine | null
  test: FunnelLine | null
  checkoutDiff: number | null
  purchaseDiff: number | null
  cheaper: boolean
}

export function testVsMain(adsets: readonly FunnelLine[]): TestVsMain {
  const main = adsets.find((a) => a.id === TEST_VS_MAIN.mainAdsetId) ?? null
  const test = adsets.find((a) => a.id === TEST_VS_MAIN.testAdsetId) ?? null
  const diff = (t: number | null | undefined, m: number | null | undefined) => (t != null && m != null && m > 0 ? (t - m) / m : null)
  const checkoutDiff = diff(test?.costPerCheckout, main?.costPerCheckout)
  const purchaseDiff = diff(test?.costPerPurchase, main?.costPerPurchase)
  const cheaper = checkoutDiff != null && purchaseDiff != null && checkoutDiff <= -TEST_VS_MAIN.cheaperBy && purchaseDiff <= -TEST_VS_MAIN.cheaperBy
  return { main, test, checkoutDiff, purchaseDiff, cheaper }
}
