// "REKLAMY META (piksel, nie Wix)" and "TEST vs ZESTAW GŁÓWNY" on the REAL meta_ads_daily rows of 2026-11-24 – 2026-11-30
// (read from Supabase on 2026-12-01 after the backfill) and the real range reach from Meta, checked against the Ads Manager
// export Filip gave. Tolerance: spend ±1%, event counts ±2.
import { describe, expect, it } from 'vitest'
import { buildFunnel, testVsMain, TEST_VS_MAIN, type FunnelRow, type FunnelLine } from '../src/lib/metaFunnel'
import { metaPixelSection, testVsMainSection } from '../src/lib/exportReport'

type Raw = [string, string, string, string, string, string, number, number, number, number | null, number | null, number | null, number, boolean]
const DB: Raw[] = [
  ['2026-11-24', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283120607', 'PP-COLD-NOWE-WIDEO [22.06.2026]', 317.37, 6274, 130, 57, 14, 20, 6, true],
  ['2026-11-24', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283140607', 'PP-VID<2> [22.06.2026]', 76.39, 1493, 27, 14, 2, 7, 1, true],
  ['2026-11-24', '120247857229080607', '120251074888700607', 'PP-29.10.2026', '120251075135060607', 'PP-OFERTA-WIDEO', 82.79, 1571, 36, 10, 3, 3, 1, true],
  ['2026-11-25', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283120607', 'PP-COLD-NOWE-WIDEO [22.06.2026]', 279.81, 4564, 109, 49, 15, 17, 5, true],
  ['2026-11-25', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283140607', 'PP-VID<2> [22.06.2026]', 93.39, 1486, 42, 21, 2, 8, 3, true],
  ['2026-11-25', '120247857229080607', '120251074888700607', 'PP-29.10.2026', '120251075135060607', 'PP-OFERTA-WIDEO', 81.75, 1201, 23, 5, 3, 4, 1, true],
  ['2026-11-26', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283120607', 'PP-COLD-NOWE-WIDEO [22.06.2026]', 249.01, 4045, 94, 48, 11, 15, 4, true],
  ['2026-11-26', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283140607', 'PP-VID<2> [22.06.2026]', 127.3, 1951, 55, 32, 7, 18, 3, true],
  ['2026-11-26', '120247857229080607', '120251074888700607', 'PP-29.10.2026', '120251075135060607', 'PP-OFERTA-WIDEO', 84.75, 1145, 38, 15, 3, 5, 0, true],
  ['2026-11-27', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283120607', 'PP-COLD-NOWE-WIDEO [22.06.2026]', 260.48, 3626, 82, 44, 16, 12, 3, true],
  ['2026-11-27', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283140607', 'PP-VID<2> [22.06.2026]', 104.57, 1412, 24, 8, 3, 2, 1, true],
  ['2026-11-27', '120247857229080607', '120251074888700607', 'PP-29.10.2026', '120251075135060607', 'PP-OFERTA-WIDEO', 83.07, 1045, 30, 8, 3, 13, 2, true],
  ['2026-11-28', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283120607', 'PP-COLD-NOWE-WIDEO [22.06.2026]', 307.16, 4410, 104, 36, 13, 6, 3, true],
  ['2026-11-28', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283140607', 'PP-VID<2> [22.06.2026]', 96.78, 1508, 26, 13, 3, 4, 2, true],
  ['2026-11-28', '120247857229080607', '120251074888700607', 'PP-29.10.2026', '120251075135060607', 'PP-OFERTA-WIDEO', 65.25, 952, 18, 3, 1, 0, 0, true],
  ['2026-11-29', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283120607', 'PP-COLD-NOWE-WIDEO [22.06.2026]', 305.02, 4955, 133, 59, 13, 3, 1, true],
  ['2026-11-29', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283140607', 'PP-VID<2> [22.06.2026]', 118.94, 1994, 60, 39, 6, 2, 0, true],
  ['2026-11-29', '120247857229080607', '120251074888700607', 'PP-29.10.2026', '120251075135060607', 'PP-OFERTA-WIDEO', 84, 1169, 24, 10, 5, 8, 1, true],
  // Make wrote these Cogni rows with the date shifted by one day (Meta has them on 30.11 only): not confirmed → skipped.
  ['2026-11-29', '120251648545070607', '120251648545080607', 'PL | BROAD | 18+ | PURCHASE', '120251648545060607', 'S01 | STATIC | COLD | ZAKRESLACZ', 152.11, 1639, 36, null, null, null, 0, false],
  ['2026-11-29', '120251648545070607', '120251648545080607', 'PL | BROAD | 18+ | PURCHASE', '120251648625390607', 'V01 | VIDEO | COLD | KOLOR', 51.78, 635, 22, null, null, null, 0, false],
  ['2026-11-29', '120251648545070607', '120251648545080607', 'PL | BROAD | 18+ | PURCHASE', '120251648627270607', 'H02 | STATIC | HOT | WARTOSC', 14.89, 161, 5, null, null, null, 0, false],
  ['2026-11-30', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283120607', 'PP-COLD-NOWE-WIDEO [22.06.2026]', 243.41, 4180, 81, 38, 7, 3, 1, true],
  ['2026-11-30', '120247857229080607', '120247857229110607', 'PP-22.06.2026', '120247857283140607', 'PP-VID<2> [22.06.2026]', 129.37, 1802, 34, 15, 5, 5, 1, true],
  ['2026-11-30', '120247857229080607', '120251074888700607', 'PP-29.10.2026', '120251075135060607', 'PP-OFERTA-WIDEO', 74.86, 1071, 21, 6, 0, 0, 1, true],
  ['2026-11-30', '120251648545070607', '120251648545080607', 'PL | BROAD | 18+ | PURCHASE', '120251648545060607', 'S01 | STATIC | COLD | ZAKRESLACZ', 152.34, 1641, 37, 7, 0, 0, 0, true],
  ['2026-11-30', '120251648545070607', '120251648545080607', 'PL | BROAD | 18+ | PURCHASE', '120251648625390607', 'V01 | VIDEO | COLD | KOLOR', 51.79, 636, 22, 3, 0, 0, 0, true],
  ['2026-11-30', '120251648545070607', '120251648545080607', 'PL | BROAD | 18+ | PURCHASE', '120251648627270607', 'H02 | STATIC | HOT | WARTOSC', 14.89, 161, 5, 0, 0, 0, 0, true],
]
const rows: FunnelRow[] = DB.map(([date, campaign_id, adset_id, adset_name, ad_id, ad_name, spend, impressions, link_clicks, landing_page_views, add_to_cart, initiate_checkout, meta_purchases, ok]) =>
  ({ date, campaign_id, adset_id, adset_name, ad_id, ad_name, spend, impressions, link_clicks, landing_page_views, add_to_cart, initiate_checkout, meta_purchases, meta_synced_at: ok ? '2026-12-01T10:55:07Z' : null }))
// Range reach from Meta (no time_increment), fetched 2026-12-01.
const REACH = {
  adsets: { '120247857229110607': { reach: 30024, frequency: 1.455502 }, '120251074888700607': { reach: 4298, frequency: 1.897161 }, '120251648545080607': { reach: 1531, frequency: 1.592423 } },
  ads: { '120247857283120607': { reach: 26156, frequency: 1.225493 }, '120247857283140607': { reach: 7194, frequency: 1.618849 }, '120251075135060607': { reach: 4298, frequency: 1.897161 } },
}
// Ads Manager export, 2026-11-24 – 2026-11-30: spend, link clicks, landing page views, checkouts, purchases.
const ADS_MANAGER: Record<string, [number, number, number, number, number]> = {
  'PP-COLD-NOWE-WIDEO [22.06.2026]': [1962.26, 733, 331, 76, 23],
  'PP-VID<2> [22.06.2026]': [746.74, 268, 142, 46, 11],
  'PP-OFERTA-WIDEO': [556.47, 190, 57, 33, 6],
}

describe('report vs the Ads Manager export (24–30.11)', () => {
  const f = buildFunnel(rows, REACH)
  it.each(Object.entries(ADS_MANAGER))('%s within tolerance', (name, [spend, clicks, lpv, ic, purchases]) => {
    const ad = f.ads.find((a) => a.name === name) as FunnelLine
    expect(Math.abs(ad.spend - spend) / spend).toBeLessThanOrEqual(0.01)
    for (const [got, want] of [[ad.linkClicks, clicks], [ad.landingPageViews, lpv], [ad.initiateCheckout, ic], [ad.purchases, purchases]]) expect(Math.abs(got - want)).toBeLessThanOrEqual(2)
    // exact in fact: the ingest uses the account's attribution setting
    expect([Number(ad.spend.toFixed(2)), ad.linkClicks, ad.landingPageViews, ad.initiateCheckout, ad.purchases]).toEqual([spend, clicks, lpv, ic, purchases])
  })
  it('Make-only rows are skipped (Cogni spend is not doubled), range frequency comes from Meta', () => {
    expect(f.skipped).toBe(3)
    expect(f.ads.find((a) => a.name.startsWith('S01'))!.spend).toBeCloseTo(152.34, 2)
    expect(f.adsets.find((a) => a.id === '120247857229110607')!.frequency).toBe(1.455502)
  })
  it('derived columns: % to landing page = LPV ÷ link clicks, % to checkout = checkouts ÷ LPV, costs = spend ÷ count', () => {
    const ad = f.ads.find((a) => a.name === 'PP-COLD-NOWE-WIDEO [22.06.2026]')!
    expect(ad.lpvRate).toBeCloseTo(331 / 733, 6)
    expect(ad.checkoutRate).toBeCloseTo(76 / 331, 6)
    expect(ad.costPerCheckout).toBeCloseTo(1962.26 / 76, 6)
    expect(ad.costPerPurchase).toBeCloseTo(1962.26 / 23, 6)
  })
})

describe('TEST vs ZESTAW GŁÓWNY', () => {
  it('compares the ad sets by id; flag only when ≥15% cheaper on BOTH costs', () => {
    const t = testVsMain(buildFunnel(rows, null).adsets)
    expect(t.main?.id).toBe(TEST_VS_MAIN.mainAdsetId)
    expect(t.test?.id).toBe(TEST_VS_MAIN.testAdsetId)
    // main: 2709.00 PLN / 122 checkouts / 34 purchases; test: 556.47 / 33 / 6
    expect(t.main!.costPerCheckout).toBeCloseTo(2709 / 122, 4)
    expect(t.test!.costPerCheckout).toBeCloseTo(556.47 / 33, 4)
    expect(t.checkoutDiff!).toBeLessThan(-0.15) // test cheaper per checkout
    expect(t.purchaseDiff!).toBeGreaterThan(0) // but dearer per purchase
    expect(t.cheaper).toBe(false)
  })
  it('a renamed ad set is still found by id; both costs ≥15% lower gives the flag', () => {
    const renamed = rows.map((r) => (r.adset_id === TEST_VS_MAIN.testAdsetId ? { ...r, adset_name: 'cokolwiek', meta_purchases: (r.meta_purchases ?? 0) * 3 } : r))
    const t = testVsMain(buildFunnel(renamed, null).adsets)
    expect(t.test?.name).toBe('cokolwiek')
    expect(t.cheaper).toBe(true)
  })
})

describe('the report text', () => {
  it('prints both sections (real output below)', () => {
    const text = [metaPixelSection({ from: '2026-11-24', to: '2026-11-30', campaignDailyRows: rows as never, metaRangeReach: REACH as never }), '', testVsMainSection({ campaignDailyRows: rows as never })].join('\n')
    console.log(text)
    expect(text).toContain('## REKLAMY META (piksel, nie Wix)')
    expect(text).toContain('NIE zamówienia z Wixa')
    expect(text).toContain('Brak flagi TEST TAŃSZY')
    expect(text).not.toMatch(/ROAS: |CPA: /)
  })
})

describe('KLIK_DO_KASY counts only full days', async () => {
  const { clickToCheckoutAlert } = await import('../netlify/shared/alertRules.js')
  const r = (date: string, ad: string, clicks: number, ic: number | null) => ({ date, campaign_name: 'PP-22.06.2026', ad_name: ad, ad_id: ad, spend: 50, link_clicks: clicks, initiate_checkout: ic })
  it('the real week computes (data full on every day of the PP ads)', () => {
    const a = clickToCheckoutAlert(rows.filter((x) => x.meta_synced_at).map((x) => ({ ...x, campaign_name: 'PP-22.06.2026' })) as never)
    expect(a.values?.refusal).not.toBe(true)
  })
  it('a day where one row with clicks has no initiate_checkout is left out, not counted low', () => {
    const a = clickToCheckoutAlert([r('2026-11-28', 'A', 100, 5), r('2026-11-29', 'A', 100, 5), r('2026-11-29', 'B', 100, null), r('2026-11-30', 'A', 100, 30)] as never)
    // 29.11 is partial: without the rule it would read 5/200 = 2.5% and, with 28.11, fire a two-day alarm
    expect(a.severity).not.toBe('red')
  })
  it('no full day at all: refuses and names the partial days', () => {
    const a = clickToCheckoutAlert([r('2026-11-29', 'A', 100, 5), r('2026-11-29', 'B', 100, null)] as never)
    expect(a.values?.refusal).toBe(true)
    expect(a.message).toContain('2026-11-29')
  })
})
