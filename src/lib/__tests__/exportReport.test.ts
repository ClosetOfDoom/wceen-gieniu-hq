// Tests for the clipboard report.
//
// The report's whole value is that another analyst can trust it without
// re-deriving anything. So these tests are mostly about what it must NOT do:
// never print a zero where a number is missing, never merge a deliberate
// exclusion into a gap, never silently drop a day.

import { describe, it, expect } from 'vitest'
import { buildReport, type ReportInput } from '../exportReport'
import type { DailyPerformance, MetaAdDaily } from '../../services/data'
import type { ProfitData } from '../profitData'

const day = (date: string, o: number, rev: number, spend: number): DailyPerformance => ({
  date,
  wix_orders: o,
  wix_revenue: rev,
  meta_spend: spend,
  real_cpa: o > 0 ? spend / o : null,
  real_roas: spend > 0 ? rev / spend : null,
  impressions: 1000, clicks: 50, link_clicks: 20, ads_count: 2,
})

const profit = (over: Partial<ProfitData> = {}): ProfitData => ({
  ok: true,
  timestamp: '2026-09-22T10:00:00.000Z',
  dateWarsaw: '2026-09-22',
  ordersCount: 10,
  revenue: 1190,
  adSpend: 400,
  adSpendSource: 'v_daily_wix_meta_performance',
  knownMargin: 700,
  unknownRevenue: 0,
  unknownOrdersCount: 0,
  marginBeforeAds: 700,
  estimatedProfitAfterAds: 300,
  estimatedProfitPerOrder: 30,
  productBreakdown: [
    { productKey: 'memory_pack', displayName: 'Pakiet Pamięciowy', scope: 'memory',
      catalogPrice: 119, orders: 10, units: 10, revenue: 1190, contributionMargin: 70, marginTotal: 700 },
  ],
  unmappedOrders: [],
  sourceTable: 'orders',
  ...over,
})

const GOALS: ReportInput['goals'] = {
  pp:      { pct: 100, status: 'green',   note: 'cel osiągnięty — 10/10' },
  revenue: { pct: 90,  status: 'neutral', note: '1,000 PLN oczek. · 90% prorata' },
  cpa:     { pct: 100, status: 'green',   note: 'CPA 40.00 zł z 7 pełnych dób' },
  roas:    { pct: 99,  status: 'green',   note: 'ROAS 2.98x z 7 pełnych dób' },
  ppOrders: 10,
  ppTarget: 10,
  revenueTarget: 1000,
}

function input(over: Partial<ReportInput> = {}): ReportInput {
  return {
    range: 'today',
    from: '2026-09-22',
    to: '2026-09-22',
    rangeSub: '2026-09-22 · w toku',
    buildHash: 'abc1234',
    generatedAt: '2026-09-22T10:00:00.000Z',
    perf: day('2026-09-22', 10, 1190, 400),
    prevPerf: day('2026-09-21', 8, 952, 380),
    dailyRows: [day('2026-09-22', 10, 1190, 400)],
    profit: profit(),
    cpa: 40,
    roas: 2.975,
    campaignRows: [
      { date: '2026-09-22', campaign_name: 'PP-KONWERSJE', ad_name: 'PP-ad-1', spend: 300 },
      { date: '2026-09-22', campaign_name: '3T-TRIPWIRE',  ad_name: '3T-ad-1', spend: 100 },
    ] as MetaAdDaily[],
    campaignError: null,
    goals: GOALS,
    ...over,
  }
}

describe('header', () => {
  it('names the range, the span, whether it is closed, and the build', () => {
    const r = buildReport(input())
    expect(r).toContain('# STANLEY HQ — RAPORT DZIŚ')
    expect(r).toContain('Zakres: 2026-09-22 – 2026-09-22 (1 dzień, w toku)')
    expect(r).toContain('Wygenerowano: 2026-09-22T10:00:00.000Z')
    expect(r).toContain('Build: abc1234')
  })

  it('marks a closed range as pełny and an accumulating one as w toku', () => {
    expect(buildReport(input({ range: 'yesterday', from: '2026-09-21', to: '2026-09-21' })))
      .toContain('(1 dzień, pełny)')
    expect(buildReport(input({ range: 'week', from: '2026-09-15', to: '2026-09-21' })))
      .toContain('(7 dni, pełny)')
    expect(buildReport(input({ range: 'month', from: '2026-09-01', to: '2026-09-22' })))
      .toContain('(22 dni, w toku)')
  })

  it('always carries the data rules and the targets', () => {
    const r = buildReport(input())
    expect(r).toContain('## ZASADY DANYCH')
    expect(r).toContain('atrybucja per reklama jest NIEMOŻLIWA')
    expect(r).toContain('## PROGI I CELE')
    expect(r).toContain('ROAS: ≥2,0x zdrowy')
  })
})

describe('day-by-day', () => {
  it('is omitted for a single day', () => {
    expect(buildReport(input({ range: 'today' }))).not.toContain('## DZIEŃ PO DNIU')
    expect(buildReport(input({ range: 'yesterday' }))).not.toContain('## DZIEŃ PO DNIU')
  })

  it('is present for WEEK with one line per day', () => {
    const rows = ['2026-09-15', '2026-09-16', '2026-09-17'].map((d, k) => day(d, 10 + k, 1000 + k, 400))
    const r = buildReport(input({ range: 'week', from: '2026-09-15', to: '2026-09-17', dailyRows: rows }))
    expect(r).toContain('## DZIEŃ PO DNIU')
    for (const d of ['2026-09-15', '2026-09-16', '2026-09-17']) expect(r).toContain(`| ${d} |`)
  })

  it('names a missing day instead of skipping it or printing zeros', () => {
    // 16th absent from the view entirely.
    const rows = [day('2026-09-15', 10, 1000, 400), day('2026-09-17', 12, 1200, 420)]
    const r = buildReport(input({ range: 'week', from: '2026-09-15', to: '2026-09-17', dailyRows: rows }))
    // Orders now come from the orders-data series (none given here) and spend from the view: both gaps are named.
    expect(r).toMatch(/\| 2026-09-16 \| BRAK DANYCH: orders-data \(seria dzienna\) \| BRAK \| BRAK DANYCH: v_daily_wix_meta_performance \|/)
    expect(r).toContain('- brak wiersza w v_daily_wix_meta_performance: 2026-09-16')
  })

  // 22–30.11.2026, real: the view counted 102 paid rows (UTC day, 0 zł and 1 zł included); the sales were 98.
  // 27.11: 1 admin grant; 28.11: 2 admin grants + 1 emptied cart; one order of 23.11 and one of 24.11 sat on the previous UTC day.
  it('takes orders and revenue from the one counter (Warsaw day, sales only), shows the non-sales apart', () => {
    const view: Array<[string, number, number, number]> = [
      // v_daily_wix_meta_performance as read on 2026-12-01 (orders, revenue, blended spend)
      ['2026-11-22', 15, 1780, 510.92], ['2026-11-23', 11, 1309, 468.44], ['2026-11-24', 12, 1428, 476.55], ['2026-11-25', 17, 2018, 454.95],
      ['2026-11-26', 11, 1309, 461.06], ['2026-11-27', 14, 1973, 448.12], ['2026-11-28', 10, 1695, 469.19], ['2026-11-29', 6, 1144, 507.96], ['2026-11-30', 6, 714, 666.66],
    ]
    const real: Array<[string, number, number, Record<string, number>]> = [
      ['2026-11-22', 14, 1661, {}], ['2026-11-23', 11, 1309, {}], ['2026-11-24', 13, 1547, {}], ['2026-11-25', 17, 2018, {}],
      ['2026-11-26', 11, 1309, {}], ['2026-11-27', 13, 1972, { admin_access: 1 }], ['2026-11-28', 7, 1693, { admin_access: 2, empty_cart: 1 }],
      ['2026-11-29', 6, 1144, {}], ['2026-11-30', 6, 714, {}],
    ]
    // Kurs "Jak się uczyć" (549 zł, mailing only): 27.11 ×1, 28.11 ×2, 29.11 ×1 — out of the ad orders like WSZTP.
    const course: Record<string, number> = { '2026-11-27': 1, '2026-11-28': 2, '2026-11-29': 1 }
    // Spend split as withSpendSplit hands it (meta_ads_daily after the 01.12 backfill): Cogni only on 30.11.
    const cogni: Record<string, number> = { '2026-11-30': 219.02 }
    const r = buildReport(input({
      range: 'week', from: '2026-11-22', to: '2026-11-30',
      dailyRows: view.map(([d, o, rev, spend]) => ({ ...day(d, o, rev, spend - (cogni[d] ?? 0)), spend_split: 'applied' as const, meta_spend_excluded: cogni[d] ?? 0 })),
      ordersSeries: real.map(([date, orders, revenue, nonSale]) => ({
        date, orders, revenue, missing: false, hourly: [], nonSale,
        products: course[date] ? { jsu_course: { orders: course[date], revenue: 549 * course[date] } } : {},
      })) as never,
    }))
    const sec = r.slice(r.indexOf('## DZIEŃ PO DNIU'), r.indexOf('##', r.indexOf('## DZIEŃ PO DNIU') + 3))
    console.log(sec)
    expect(sec).toMatch(/\| 2026-11-28 \| 5 \|.*\| 2 × Kurs Jak się uczyć \(1,098\.00 PLN\) \| 2 dostęp adm\., 1 pusty koszyk \|/)
    expect(sec).toMatch(/\| 2026-11-27 \| 12 \|.*\| 1 × Kurs Jak się uczyć \(549\.00 PLN\) \| 1 dostęp adm\. \|/)
    expect(sec).toMatch(/\| 2026-11-30 \| 6 \| 714\.00 PLN \| 447\.64 PLN \| 219\.02 PLN \| 74\.61 PLN \|/)
    expect(sec).toMatch(/\| 2026-11-22 \| 14 \|/)
    expect(sec).toMatch(/\| 2026-11-24 \| 13 \|/)
    const total = [...sec.matchAll(/^\| 2026-11-\d\d \| (\d+) \|/gm)].reduce((s, m) => s + Number(m[1]), 0)
    expect(total).toBe(94) // 98 sales − 4 courses
    expect(sec).toContain('Poza reklamami w zakresie: 4 zam., 2,196.00 PLN')
    expect(sec).not.toMatch(/\| 2026-11-28 \| 10 \|/)
  })
})

describe('products — a gap and a decision are different states', () => {
  it('prints the product table with price, units, margin and scope', () => {
    const r = buildReport(input())
    expect(r).toContain('| produkt | cena | szt. | przychód | marża/szt. | marża razem | scope |')
    expect(r).toContain('| Pakiet Pamięciowy | 119.00 PLN | 10 | 1,190.00 PLN | 70.00 PLN | 700.00 PLN | memory |')
  })

  it('prints the REALISED per-unit margin so szt. × marża/szt. = marża razem', () => {
    // One Językozak AI sold at 312.30 instead of the catalog 347: the margin is
    // 312.30 − 27 unit cost = 285.30, not the catalog 320. A reader multiplying
    // the printed per-unit figure must land on the printed total.
    const r = buildReport(input({
      profit: profit({
        productBreakdown: [
          { productKey: 'jzk_ai', displayName: 'Językozak AI', scope: 'language',
            catalogPrice: 347, orders: 1, units: 1, revenue: 312.3,
            contributionMargin: 320, marginTotal: 285.3 },
        ],
      }),
    }))
    expect(r).toContain('| Językozak AI | 347.00 PLN | 1 | 312.30 PLN | 285.30 PLN | 285.30 PLN | language |')
    // …and the catalog figure is stated rather than dropped.
    expect(r).toContain('Marża zrealizowana ≠ katalogowa:')
    expect(r).toContain('Językozak AI: zrealizowana 285.30 PLN/szt. vs katalogowa 320.00 PLN/szt.')
  })

  it('reports unmapped orders WITH the field the match broke on', () => {
    const r = buildReport(input({
      profit: profit({
        noMarginOrdersCount: 2, noMarginRevenue: 274,
        noMarginFields: ['amount (137 PLN not in PRICE_TO_PRODUCTS)'],
      }),
    }))
    expect(r).toContain('- NIEZMAPOWANE: 2 zamówień, 274.00 PLN, marża pominięta, '
      + 'brakujące pole: amount (137 PLN not in PRICE_TO_PRODUCTS)')
  })

  it('puts a WSZTP order in WYKLUCZONE, not in NIEZMAPOWANE', () => {
    const r = buildReport(input({
      profit: profit({
        excludedOrdersCount: 1, excludedRevenue: 3450,
        noMarginOrdersCount: 0, noMarginRevenue: 0, noMarginFields: [],
      }),
      // CPA and ROAS are handed in already blended, i.e. computed without WSZTP.
      cpa: 40, roas: 2.975,
    }))
    expect(r).toContain('- WYKLUCZONE (WSZTP, poza blended): 1 zamówień, 3,450.00 PLN')
    expect(r).toContain('- NIEZMAPOWANE: brak')
    // The excluded revenue must not leak into the blended figures.
    expect(r).not.toContain('3,450.00 PLN |')
    expect(r).toContain('| real ROAS (blended) | 2.98x |')
  })

  it('says the endpoint is missing rather than printing an empty product table', () => {
    const r = buildReport(input({ profit: null }))
    expect(r).toContain('BRAK DANYCH: /.netlify/functions/profit-data')
    expect(r).toContain('- profit-data niedostępne')
  })
})

describe('campaigns', () => {
  it('rolls ads up to campaigns with spend share and scope', () => {
    const r = buildReport(input())
    expect(r).toContain('| PP-KONWERSJE | 300.00 PLN | 75.0% | PP- |')
    expect(r).toContain('| 3T-TRIPWIRE | 100.00 PLN | 25.0% | 3T- |')
    expect(r).toContain('Razem: 400.00 PLN w 2 kampaniach.')
  })

  it('prints BRAK DANYCH rather than zeros when there are no Meta rows', () => {
    const r = buildReport(input({ campaignRows: [] }))
    expect(r).toContain('## KAMPANIE META')
    expect(r).toContain('BRAK DANYCH: meta_ads_daily (campaign_name, spend) dla zakresu 2026-09-22 → 2026-09-22')
    // The section exists and is honest — it is not silently dropped, and it
    // does not report 0,00 zł as if that were a measurement.
    expect(r).not.toContain('| kampania | wydatek |')
    expect(r).toContain('- brak wierszy per kampania (meta_ads_daily) w tym zakresie')
  })

  it('quotes the fetch error when campaign-data itself failed', () => {
    const r = buildReport(input({ campaignRows: [], campaignError: 'HTTP 500' }))
    expect(r).toContain('BRAK DANYCH: meta_ads_daily — campaign-data zwróciło błąd: HTTP 500')
  })

  it('classifies an unrecognised campaign as unknown, never as a funnel', () => {
    const r = buildReport(input({
      campaignRows: [{ date: '2026-09-22', campaign_name: 'Brand awareness', ad_name: 'x', spend: 50 }] as MetaAdDaily[],
    }))
    expect(r).toContain('| Brand awareness | 50.00 PLN | 100.0% | unknown |')
  })
})

describe('summary and goals', () => {
  it('compares against the previous period and marks what is not comparable', () => {
    const r = buildReport(input())
    expect(r).toContain('| zamówienia | 10 | +2 (+25%) |')
    expect(r).toContain('| przychód | 1,190.00 PLN | +238.00 PLN (+25%) |')
    // Profit for the previous period is never fetched, so it is NOT compared.
    expect(r).toContain('| est. profit | 300.00 PLN | BRAK DANYCH: profit-data dla poprzedniego zakresu |')
  })

  it('computes AOV only when both revenue and orders exist', () => {
    expect(buildReport(input())).toContain('| AOV | 119.00 PLN |')
    const noPerf = buildReport(input({ perf: null, prevPerf: null }))
    expect(noPerf).toContain('| AOV | BRAK |')
    expect(noPerf).toContain('| zamówienia | BRAK |')
  })

  it('states every goal with its value, target and status', () => {
    const r = buildReport(input())
    expect(r).toContain('- PP orders: 10 / 10 — cel osiągnięty — 10/10')
    expect(r).toContain('- przychód: 1,190.00 PLN / 1,000.00 PLN — ')
    expect(r).toContain('- CPA (blended): 40.00 PLN — ')
    expect(r).toContain('- ROAS (blended): 2.98x — ')
    // The goals block must not carry a verdict at all any more.
    expect(r.split('## ALARMY')[0]).not.toMatch(/on pace|behind pace|abnormally low/i)
  })
})

describe('known gaps', () => {
  it('says "brak" when there is nothing missing', () => {
    const r = buildReport(input())
    expect(r).toContain('## ZNANE DZIURY W DANYCH')
    expect(r).toMatch(/## ZNANE DZIURY W DANYCH\n\nbrak\n?$/)
  })

  it('flags days with no Meta spend', () => {
    const r = buildReport(input({
      range: 'week', from: '2026-09-15', to: '2026-09-16',
      dailyRows: [day('2026-09-15', 10, 1000, 0), day('2026-09-16', 11, 1100, 400)],
    }))
    expect(r).toContain('- meta_spend = 0 (reklamy wyłączone albo ingest Meta nie zadziałał): 2026-09-15')
  })

  it('flags the UTC-vs-Warsaw day boundary so the report and the view can be compared', () => {
    const r = buildReport(input({ profit: profit({ dayBoundaryOrders: 2 }) }))
    expect(r).toContain('- 2 zamówień z 00:00–01:59 czasu PL')
  })
})

describe('no invented numbers', () => {
  it('never prints a bare 0 for a metric that has no data at all', () => {
    const r = buildReport(input({
      perf: null, prevPerf: null, profit: null, campaignRows: [], cpa: null, roas: null,
      dailyRows: [],
    }))
    // Every missing figure is named, not zeroed.
    expect(r).toContain('| zamówienia | BRAK |')
    expect(r).toContain('| przychód | BRAK |')
    expect(r).toContain('| ad spend | BRAK |')
    expect(r).toContain('| real CPA (blended) | BRAK |')
    expect(r).toContain('| real ROAS (blended) | BRAK |')
    expect(r).not.toMatch(/\| (zamówienia|przychód|ad spend) \| 0/)
  })

  it('ends with a newline so the clipboard paste is clean', () => {
    expect(buildReport(input()).endsWith('\n')).toBe(true)
  })
})

describe('Cogni is outside the blended figures', () => {
  // The week 2026-11-06…12: PP spent 3 754,50 against 87 orders; Cogni another 953,91.
  const withCogni = () => {
    const perf = {
      ...day('2026-11-12', 87, 17400, 3754.5),
      real_cpa: 43.16, real_roas: 4.63,
      meta_spend_excluded: 953.91,
      meta_spend_excluded_campaigns: [{ campaign: 'COGNI-TEST-09.11', scope: 'cogni', spend: 953.91 }],
      spend_split: 'applied' as const,
    } as DailyPerformance
    return input({
      range: 'week', from: '2026-11-06', to: '2026-11-12',
      perf, prevPerf: null, dailyRows: [perf], cpa: 43.16, roas: 4.63,
      profit: profit({
        adSpend: 3754.5, adSpendTotal: 4708.41, adSpendExcluded: 953.91,
        adSpendSplitAvailable: true, estimatedProfitBasis: 'bez Cogni',
      } as Partial<ProfitData>),
      campaignRows: [
        { date: '2026-11-12', campaign_name: 'PP-22.06.2026',   ad_name: 'PP-ad-1', spend: 3754.5 },
        { date: '2026-11-12', campaign_name: 'COGNI-TEST-09.11', ad_name: 'c-1',     spend: 953.91 },
      ] as MetaAdDaily[],
    })
  }

  it('prints the WYKLUCZONE line with the amount and the reason', () => {
    const r = buildReport(withCogni())
    expect(r).toContain(
      'WYKLUCZONE z blended: COGNI-TEST-09.11 — 953,91 zł (przychód Cogni w Stripe, poza Stanleyem)')
  })

  it('shows total and split on the ad-spend row, CPA as blended, profit as "bez Cogni"', () => {
    const r = buildReport(withCogni())
    expect(r).toContain('| ad spend | 4,708.41 PLN (blended 3,754.50 PLN + wyłączone 953.91 PLN) |')
    expect(r).toContain('| real CPA (blended) | 43.16 PLN |')
    expect(r).toContain('| est. profit (bez Cogni) |')
  })

  it('labels the campaign scope "cogni (poza blended)"', () => {
    expect(buildReport(withCogni())).toContain('| COGNI-TEST-09.11 | 953.91 PLN |')
    expect(buildReport(withCogni())).toContain('cogni (poza blended)')
  })

  it('says nothing about Cogni when the range had none', () => {
    const r = buildReport(input())
    expect(r).not.toContain('WYKLUCZONE z blended')
    expect(r).not.toContain('bez Cogni')
  })

  it('says the split is unknown instead of printing a range with no exclusions', () => {
    const base = withCogni()
    const r = buildReport({
      ...base,
      perf: { ...base.perf!, spend_split: 'unavailable', meta_spend_excluded: undefined,
              meta_spend_excluded_campaigns: undefined },
    })
    expect(r).toContain('NIEDOSTĘPNY')
    expect(r).toContain('brak przychodu Stripe w bazie')
  })
})
