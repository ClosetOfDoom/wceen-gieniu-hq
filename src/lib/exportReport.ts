// exportReport — the ONE place that turns the Command Center's in-memory state
// into the Markdown report the COPY button puts on the clipboard.
//
// It runs no queries. Every number it prints is handed in from the exact same
// variables the KPI cards render from, so a figure in the report that disagrees
// with the figure on screen is a bug in this file, never a different data path.
//
// Where a number does not exist, the report says so by name. It never fills a
// gap with a zero, an average or an estimate: an empty section is worth more
// than a guessed one, because the whole point of the export is to hand another
// analyst something they can trust without re-deriving it.

import { buildFunnel, testVsMain, TEST_VS_MAIN, type FunnelLine, type RangeReachMap } from './metaFunnel'
import type { DailyPerformance, MetaAdDaily } from '../services/data'
import type { ProfitData } from './profitData'
import type { GoalResult } from './goalProgress'
import type { TimeRange } from './timeRange'
import { RANGE_LABELS } from './timeRange'
import { metaCoverage, metaCoverageSentences, type MetaCoverageRow } from './metaCoverage'
import { classifyCampaignScope } from './campaignDiagnosis'
import {
  adScopeOf, isExcludedFromWixBlended, excludedSpendLines, totalSpendOf, CREATIVE_ALARM_NOTE,
} from './adSpend'
import { fmtPln, fmtNum, fmtRoas } from '../utils/format'
import type { AlertResult, TodayContext } from './alerts'
import type { OrderWindow } from './orderWindow'
import type { DailySeriesDay } from './ordersData'
import { PRODUCTS, isExcludedFromBlended } from '../../netlify/shared/productCatalog.js'

export interface ReportGoals {
  pp: GoalResult
  revenue: GoalResult
  cpa: GoalResult
  roas: GoalResult
  /** PP orders counted in the range, or null when profit-data is unavailable. */
  ppOrders: number | null
  /** The paced PP target the bar prints. */
  ppTarget: number
  /** Revenue target for the range, prorated the same way the bar prorates it. */
  revenueTarget: number
}

export interface ReportInput {
  range: TimeRange
  from: string
  to: string
  /** Human sublabel already resolved by rangeSubLabel(). */
  rangeSub: string
  buildHash: string
  /** ISO timestamp. Passed in rather than read from the clock, so tests are fixed. */
  generatedAt: string

  /** The aggregated row the KPI cards read (displayPerf). */
  perf: DailyPerformance | null
  /** Same shape for the previous period of equal length. */
  prevPerf: DailyPerformance | null
  /** One row per day inside [from, to] — the Revenue Trend series. */
  dailyRows: DailyPerformance[]

  /** Range-scoped profit endpoint payload. */
  profit: ProfitData | null
  /** CPA and ROAS exactly as the cards show them (blended, WSZTP excluded). */
  cpa: number | null
  /** CPA PP = spend of the PP campaigns ÷ PP orders (src/lib/ppCpa.ts); the CPA thresholds judge this one. */
  cpaPp?: number | null
  /** Spend of the PP campaigns in the range. */
  ppSpend?: number | null
  roas: number | null

  /** Per-ad Meta rows for the range, as loaded for the campaign inspector. */
  campaignRows: MetaAdDaily[]
  /** Ungrouped per-ad-per-day rows (campaign-data dailyRows): what the meta_purchases note is computed from. */
  campaignDailyRows?: MetaCoverageRow[]
  /** Set when the campaign fetch itself failed, so "no rows" can be explained. */
  campaignError?: string | null
  /** Reach / frequency of the WHOLE range per ad set and ad (Meta, no time_increment). Null = not fetched. */
  metaRangeReach?: RangeReachMap | null
  /** Why the range reach is missing (e.g. no Meta token on the server). */
  metaRangeReachError?: string | null

  goals: ReportGoals
  /** Every alarm verdict, from the one rules module. */
  alerts?: AlertResult[]
  /** Where the in-progress day sits. Context only — never an alarm. */
  todayContext?: TodayContext | null
  /** The one order counter's verdict for this range — same numbers as the cards. */
  orderWindow?: OrderWindow | null
  /**
   * orders-data's per-day series (Warsaw days; no emptied carts, admin grants, lead magnets or test orders below the floor).
   * DZIEŃ PO DNIU takes its orders and revenue from here, never from v_daily_wix_meta_performance, which counts every
   * paid row (0 zł and 1 zł included) on the UTC day.
   */
  ordersSeries?: readonly DailySeriesDay[]
}

// ── formatting ───────────────────────────────────────────────────────────────
// fmtPln / fmtNum / fmtRoas are the SAME functions the KPI cards render with
// (src/utils/format.ts), so a figure here is byte-identical to the figure on
// screen. Only the missing-value marker differs: the cards show a dash, which
// is a visual convention; a report has to say BRAK out loud.

const money = (n: number | null | undefined): string => (n == null ? 'BRAK' : fmtPln(n))
const int = (n: number | null | undefined): string => (n == null ? 'BRAK' : fmtNum(Math.round(Number(n))))
const roasFmt = (n: number | null | undefined): string => (n == null ? 'BRAK' : fmtRoas(n))
const pct = (n: number): string => `${(n * 100).toFixed(1)}%`

/** Signed delta against the previous period. "—" when there is nothing to compare. */
function delta(cur: number | null | undefined, prev: number | null | undefined, fmt: (n: number) => string): string {
  if (cur == null || prev == null) return '—'
  const d = cur - prev
  const sign = d > 0 ? '+' : d < 0 ? '−' : '±'
  const rel = prev !== 0 ? ` (${sign}${Math.abs((d / prev) * 100).toFixed(0)}%)` : ''
  return `${sign}${fmt(Math.abs(d))}${rel}`
}

const dayCount = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000) + 1

/** TODAY and MONTH are still accumulating; YESTERDAY and WEEK are closed. */
const isInProgress = (range: TimeRange): boolean => range === 'today' || range === 'month'

/** Every Warsaw date in [from, to] inclusive. */
function datesBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += 86400000) {
    out.push(new Date(t).toISOString().slice(0, 10))
  }
  return out
}

// ── sections ─────────────────────────────────────────────────────────────────

const rules = (i: ReportInput): string => `## ZASADY DANYCH (czytaj przed analizą)
- Wix = jedyne źródło prawdy transakcyjnej. Liczby Meta pochodzą z piksela
  i mierzą co innego: inne okno atrybucji, view-through, brak UTM. Nie są
  z definicji zaniżone — po prostu nie liczą tego samego.
- Zamówienia nie niosą UTM → atrybucja per reklama jest NIEMOŻLIWA.
  Wszystkie CPA i ROAS są blended: wydatek scope'ów niewyłączonych ÷ całość.
- Cogni: przychód wyłącznie w Stripe, poza zasięgiem Stanleya. Wydatek kampanii
  COGNI-* NIE jest mianownikiem dla zamówień Wix — CPA, ROAS i est. profit są
  liczone bez niego, a jego kwota jest podana osobno. Luka, której nie da się
  zamknąć z tej bazy: brak przychodu Stripe.
- meta_purchases i initiate_checkout to liczby Meta (pixel): bez UTM,
  niełączalne z zamówieniem Wix. Wskaźnik trendu w jednym lejku — nigdy
  atrybucja i nigdy mianownik konwersji liczonej przeciw Wixowi.
- ${metaPurchasesNote(i.campaignDailyRows)}
- reach NIE jest addytywny: suma dobowych zasięgów to nie zasięg zakresu.
- Marże są szacunkowe, z katalogu produktów, nie z faktur.
- Dane brakujące są nazwane wprost. Nie uzupełniaj ich estymacją.`

const TARGETS = `## PROGI I CELE
- PP (Pakiet Pamięciowy): ≥18 zam./dzień zielony, 14–17 żółty, <14 czerwony
- Cel przychodu: 100 000 zł/mies. (cel strategiczny, prorata do długości zakresu; cel, nie alarm)
- CPA PP: <40 target, >50 alarm, >60 nie skalować (CPA PP = wydatek kampanii PP ÷ zamówienia PP, wiersz w PODSUMOWANIU; nie blended)
- CPA językowe: 20–25 target
- ROAS: ≥2,0x zdrowy
- Budżet: max +15–20% naraz, jedna zmiana na tydzień`

/**
 * What was kept out of the blended figures for this range, said once.
 *
 * Read from the range's aggregated perf row, which carries what splitAdSpend()
 * returned — this file decides nothing about what Cogni is. When the split could
 * not be fetched the report says the split is UNKNOWN instead of printing a
 * range with no exclusions as though there had been none.
 */
function exclusionInfo(i: ReportInput): {
  excluded: number
  lines: string[]
  unknown: boolean
} {
  const p = i.perf
  if (p?.spend_split === 'unavailable') return { excluded: 0, lines: [], unknown: true }
  const campaigns = p?.meta_spend_excluded_campaigns ?? []
  const lines = campaigns.length > 0
    ? excludedSpendLines({ excludedCampaigns: campaigns } as never)
    // The perf row carried no split — fall back to profit-data's own lines,
    // which come from the same function over the same rows.
    : (i.profit?.ok ? (i.profit.adSpendExcludedLines ?? []) : [])
  return { excluded: p?.meta_spend_excluded ?? i.profit?.adSpendExcluded ?? 0, lines, unknown: false }
}

function summarySection(i: ReportInput): string {
  // Stated before the table, because a total that includes an unfinished day
  // is not comparable with one that does not.
  const partial = i.orderWindow?.partialDay
  const p = i.perf
  const prev = i.prevPerf
  const orders = p?.wix_orders ?? null
  const revenue = p?.wix_revenue ?? null
  // `meta_spend` on the range row is the BLENDED spend; the TOTAL is blended
  // plus what was kept out. The table shows the total and says how it divides.
  const excl = exclusionInfo(i)
  const spend = p ? totalSpendOf(p) : null
  const spendDetail = p && excl.excluded > 0
    ? ` (blended ${money(p.meta_spend)} + wyłączone ${money(excl.excluded)})`
    : p?.spend_split === 'unavailable' ? ' (podział blended / wyłączone NIEDOSTĘPNY)' : ''
  const profit = i.profit?.ok ? i.profit.estimatedProfitAfterAds : null
  const profitBasis = i.profit?.ok && i.profit.estimatedProfitBasis ? ` (${i.profit.estimatedProfitBasis})` : ''
  const prevOrders = prev?.wix_orders ?? null
  // AOV is revenue ÷ orders — stated only when both exist.
  const aov = revenue != null && orders != null && orders > 0 ? revenue / orders : null
  const prevAov = prev?.wix_revenue != null && prevOrders != null && prevOrders > 0
    ? prev.wix_revenue / prevOrders : null

  const rows: Array<[string, string, string]> = [
    ['zamówienia',  int(orders),      delta(orders, prevOrders, n => int(n))],
    ['przychód',    money(revenue),   delta(revenue, prev?.wix_revenue, n => money(n))],
    ['ad spend',    `${money(spend)}${spendDetail}`,
                    delta(spend, prev ? totalSpendOf(prev) : null, n => money(n))],
    // Est. profit for the previous period is not loaded (profit-data is fetched
    // for the selected range only), so it is not compared rather than compared
    // against a number that does not exist.
    ['est. profit' + profitBasis, money(profit),    'BRAK DANYCH: profit-data dla poprzedniego zakresu'],
    ['real CPA (blended)',  money(i.cpa),     delta(i.cpa, prev?.real_cpa, n => money(n))],
    ['CPA PP (wydatek PP ÷ zam. PP)', `${money(i.cpaPp)}${i.ppSpend != null && i.goals.ppOrders != null ? ` (${money(i.ppSpend)} ÷ ${int(i.goals.ppOrders)} zam. PP)` : ''}`, 'progi CPA odnoszą się do tej wartości'],
    ['real ROAS (blended)', roasFmt(i.roas),  delta(i.roas, prev?.real_roas, n => fmtRoas(n))],
    ['AOV',         money(aov),       delta(aov, prevAov, n => money(n))],
  ]

  return [
    '## PODSUMOWANIE',
    '',
    ...(partial
      ? [`_Ostatnia doba (${partial.date}) jest W TOKU — stan na `
         + `${String(partial.hour).padStart(2, '0')}:00, ${partial.orders} zam. `
         + 'Liczby poniżej ją zawierają._', '']
      : []),
    '| metryka | wartość | vs poprzedni zakres |',
    '| --- | --- | --- |',
    ...rows.map(([k, v, d]) => `| ${k} | ${v} | ${d} |`),
    // Spend that was kept out, by name. A range with no Cogni prints nothing
    // here; a range whose split is unknown says so rather than staying silent.
    ...(excl.lines.length > 0 ? ['', ...excl.lines.map(l => `- ${l}`)] : []),
    ...(excl.unknown
      ? ['', '- podział wydatku na blended / wyłączone NIEDOSTĘPNY (spend-split nie odpowiedział) — '
          + 'CPA i ROAS mogą zawierać wydatek Cogni; luka: brak przychodu Stripe w bazie']
      : []),
  ].join('\n')
}

function dailySection(i: ReportInput): string {
  // A single day needs no day-by-day table — it would repeat PODSUMOWANIE.
  if (i.range === 'today' || i.range === 'yesterday') return ''

  if (i.dailyRows.length === 0) {
    return ['## DZIEŃ PO DNIU', '', `BRAK DANYCH: v_daily_wix_meta_performance (${i.from} → ${i.to})`].join('\n')
  }

  const byDate = new Map(i.dailyRows.map(r => [r.date, r]))
  const days = datesBetween(i.from, i.to)
  // Orders and revenue: the ONE order counter (orders-data series, Warsaw day, sales only) — the same figures as the
  // cards. The view's wix_orders counted 0 zł carts and 1 zł admin grants, on the UTC day.
  const series = new Map((i.ordersSeries ?? []).map(s => [s.date, s]))
  const partial = i.orderWindow?.partialDay ?? null
  const seriesRevenueInRange = days.reduce((sum, d) => sum + (series.get(d)?.revenue ?? 0), 0)
  const outsideTotal = { orders: 0, revenue: 0 }
  let adTotal = 0
  const NON_SALE_PL: Record<string, string> = { admin_access: 'dostęp adm.', empty_cart: 'pusty koszyk', lead_magnet: 'gratis' }
  const lines = days.map(date => {
    const r = byDate.get(date)
    const s = series.get(date)
    let orders: number | null = null
    let revenue: number | null = null
    let note = ''
    let outside: Array<{ name: string; orders: number; revenue: number }> = []
    if (s && !s.missing) {
      outside = Object.entries(s.products ?? {})
        .filter(([key]) => isExcludedFromBlended(key))
        .map(([key, v]) => ({ name: (PRODUCTS as Record<string, { displayName: string }>)[key]?.displayName ?? key, orders: v.orders, revenue: v.revenue }))
      orders = s.orders - outside.reduce((n, x) => n + x.orders, 0)
      revenue = s.revenue - outside.reduce((n, x) => n + x.revenue, 0)
      for (const x of outside) { outsideTotal.orders += x.orders; outsideTotal.revenue += x.revenue }
    } else if (s?.missing) {
      note = 'BRAK DANYCH: orders (żadnego wiersza w dobie)'
    } else if (partial && partial.date === date && i.orderWindow) {
      orders = partial.orders
      revenue = Math.max(0, i.orderWindow.revenue - seriesRevenueInRange)
      note = `w toku (do ${String(partial.hour).padStart(2, '0')}:00)`
    } else {
      note = 'BRAK DANYCH: orders-data (seria dzienna)'
    }
    const ns = s?.nonSale ?? {}
    const nonSale = Object.entries(ns).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${NON_SALE_PL[k] ?? k}`)
    if ((s?.belowFloor?.orders ?? 0) > 0) nonSale.push(`${s!.belowFloor!.orders} poniżej 5 zł`)
    const spend = r ? r.meta_spend : null
    const cpa  = spend != null && orders != null && orders > 0 ? spend / orders : null
    const roas = spend != null && spend > 0 && revenue != null ? revenue / spend : null
    // Spend: the same split as PODSUMOWANIE (withSpendSplit): meta_spend is blended (PP/3T), Cogni sits in
    // meta_spend_excluded. When the split endpoint failed the column says so instead of printing a number.
    const excluded = !r ? 'BRAK' : r.spend_split !== 'applied' ? 'NIEZNANE (podział wydatków niedostępny)' : money(r.meta_spend_excluded ?? 0)
    if (revenue != null) adTotal += revenue
    const outsideTxt = outside.filter((x) => x.orders > 0).map((x) => `${x.orders} × ${x.name} (${money(x.revenue)})`).join(', ')
    return `| ${date} | ${orders == null ? note : int(orders)} | ${revenue == null ? 'BRAK' : money(revenue)} | ${spend == null ? 'BRAK DANYCH: v_daily_wix_meta_performance' : money(spend)} | ${excluded} | ${money(cpa)} | ${roasFmt(roas)} | ${outsideTxt || '—'} | ${nonSale.length ? nonSale.join(', ') : '—'}${orders != null && note ? ` (${note})` : ''} |`
  })

  return [
    '## DZIEŃ PO DNIU',
    '',
    '| data | zam. | przychód | ad spend (blended) | wyłączone | CPA | ROAS | poza reklamami | poza sprzedażą (nie liczone) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...lines,
    '',
    `Poza reklamami w zakresie: ${int(outsideTotal.orders)} zam., ${money(outsideTotal.revenue)} (WSZTP i Kurs Jak się uczyć — sprzedaż poza lejkiem reklam, bez CPA i ROAS). Przychód całkowity: ${money(adTotal + outsideTotal.revenue)} = ${money(adTotal)} z reklam + ${money(outsideTotal.revenue)} poza reklamami.`,
    'Zamówienia i przychód: doba polska, ten sam licznik co karty (orders-data). Puste koszyki (0 zł), dostępy administracyjne (1 zł) i zamówienia poniżej 5 zł nie są zamówieniami — stoją w ostatniej kolumnie.',
  ].join('\n')
}

/**
 * What meta_purchases holds in THIS range, read from the range's daily rows (metaCoverage) — not assumed.
 * Without rows (fetch failed or not passed) it says that it cannot tell, instead of guessing either way.
 */
export function metaPurchasesNote(dailyRows?: readonly MetaCoverageRow[] | null): string {
  if (!dailyRows || dailyRows.length === 0) {
    return 'meta_purchases: brak wierszy meta_ads_daily dla tego zakresu — stanu kolumny nie da się odczytać. '
      + 'Nie licz z niej CPA, ROAS ani konwersji.'
  }
  return `meta_purchases (stan bazy): ${metaCoverageSentences(metaCoverage(dailyRows)).join(' ')} `
    + 'Zero w dobie z wydatkiem nie musi znaczyć zera zakupów; liczba Meta to piksel, nie Wix.'
}

function productsSection(i: ReportInput): string {
  const head = ['## PRODUKTY', '']
  if (!i.profit?.ok) {
    return [...head, 'BRAK DANYCH: /.netlify/functions/profit-data (endpoint nie odpowiedział)'].join('\n')
  }

  const d = i.profit
  const breakdown = d.productBreakdown ?? []

  // marża/szt. is the REALISED margin — marginTotal ÷ units — so the row's own
  // arithmetic closes. Printing the catalog margin here instead would invite the
  // reader to multiply it by the unit count and land on a different total: an
  // order sold below the catalog price earns amount − unit cost, not the catalog
  // figure. Where the two differ, the catalog margin is stated underneath rather
  // than quietly dropped.
  const discounted: string[] = []
  const unknownMargin = d.unknownMarginBreakdown ?? []
  const table = breakdown.length === 0 && unknownMargin.length === 0
    ? ['(brak zmapowanych zamówień w tym zakresie)']
    : [
        '| produkt | cena | szt. | przychód | marża/szt. | marża razem | scope |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        ...breakdown.map(p => {
          const units = p.units ?? p.orders
          const perUnit = units > 0 ? p.marginTotal / units : null
          if (p.contributionMargin != null && perUnit != null
              && Math.abs(perUnit - p.contributionMargin) > 0.005) {
            discounted.push(`  - ${p.displayName}: zrealizowana ${money(perUnit)}/szt. `
              + `vs katalogowa ${money(p.contributionMargin)}/szt. — sprzedaż poza ceną katalogową`)
          }
          return `| ${p.displayName} | ${p.catalogPrice != null ? money(p.catalogPrice) : 'BRAK'} `
            + `| ${int(units)} | ${money(p.revenue)} `
            + `| ${money(perUnit)} `
            + `| ${money(p.marginTotal)} | ${p.scope ?? 'BRAK'} |`
        }),
        // Recognised products whose margin nobody knows. They belong in this
        // table — the sale happened, the revenue is real — but with the gap
        // named where the margin would be. Printing 0,00 PLN there would read
        // as "this product earns nothing", which is a different claim.
        ...unknownMargin.map(p =>
          `| ${p.displayName} | ${p.catalogPrice != null ? money(p.catalogPrice) : 'BRAK'} `
          + `| ${int(p.units || p.orders)} | ${money(p.revenue)} `
          + `| MARŻA NIEZNANA | MARŻA NIEZNANA | ${p.scope ?? 'BRAK'} |`),
      ]

  // Two DIFFERENT states, never merged: a gap somebody has to close, and a
  // decision already taken. See netlify/shared/productCatalog.js.
  const noMargin = d.noMarginOrdersCount ?? 0
  const fields = d.noMarginFields ?? []
  const unmapped = noMargin > 0
    ? `- NIEZMAPOWANE: ${int(noMargin)} zamówień, ${money(d.noMarginRevenue)}, marża pominięta, `
      + `brakujące pole: ${fields.length > 0 ? fields.join(' | ') : 'BRAK DANYCH: profit-data.noMarginFields'}`
    : '- NIEZMAPOWANE: brak'

  const excl = d.excludedOrdersCount ?? 0
  const excluded = excl > 0
    ? `- WYKLUCZONE (WSZTP, poza blended): ${int(excl)} zamówień, ${money(d.excludedRevenue)}`
    : '- WYKLUCZONE (WSZTP, poza blended): brak'

  // A third state, and the reason it gets its own line: these were being
  // reported as "odcięte progiem", which says a sale nearly happened. Nothing
  // nearly happened — somebody was let into a course they had already paid for
  // elsewhere. No amount is printed, because assigning one (even the catalog
  // price of the course) would turn an opened door into revenue.
  // Rows that were never sales, one line each. Counts only: assigning a value
  // — even the catalog price of what was in the cart — would turn a
  // non-event into revenue. Two of these used to be charged 49 PLN of unit
  // cost each against zero revenue, which is the same mistake inverted.
  const nonSaleWhy: Record<string, string> = {
    empty_cart:   'pozycja odznaczona w formularzu Wix, nic nie wysłano, zero kosztu',
    lead_magnet:  'darmowe pobranie',
    admin_access: 'ręczne nadania dostępu dla osób, które zapłaciły poza sklepem',
  }
  const nonSaleRows = (d.nonSaleBreakdown ?? []).filter(c => c.orders > 0)
  const nonSale = nonSaleRows.length > 0
    ? nonSaleRows.map(c => `- ${c.label.toUpperCase()}: ${int(c.orders)} szt. `
        + `— ${nonSaleWhy[c.category] ?? 'nie sprzedaż'}. Poza przychodem, marżą, CPA i ROAS.`)
    : ['- NIE-SPRZEDAŻ (koszyki 0 zł, lead magnety, dostęp administracyjny): brak']

  // The gap is named by the product, so the reader knows what to go and ask
  // for rather than being told the shape of a bug.
  const gaps = unknownMargin.length > 0
    ? ['', 'MARŻA NIEZNANA — przychód liczony, marża pominięta:',
       ...unknownMargin.map(p => `  - ${p.displayName}: ${int(p.units || p.orders)} szt., `
         + `${money(p.revenue)} przychodu — ${p.marginUnknownReason}`)]
    : []

  const notes = discounted.length > 0
    ? ['', 'Marża zrealizowana ≠ katalogowa:', ...discounted]
    : []

  return [...head, ...table, ...gaps, ...notes, '', unmapped, excluded, ...nonSale].join('\n')
}

function discountsSection(i: ReportInput): string {
  const head = ['## RABATY I ODCHYLENIA', '']
  if (!i.profit?.ok) {
    return [...head, 'BRAK DANYCH: profit-data nie odpowiedziało'].join('\n')
  }
  const rows = i.profit.discounts ?? []
  if (rows.length === 0) {
    return [...head, 'Nic nie zeszło poniżej ceny katalogowej w tym zakresie.'].join('\n')
  }

  const shortfall = rows.reduce((s, r) => s + (r.listedTotal - r.paidTotal), 0)
  const marginLost = rows.filter(r => r.marginKnown).reduce((s, r) => s + (r.marginLost ?? 0), 0)
  const unknown = rows.filter(r => !r.marginKnown)

  // A discount takes its money straight off the margin: the unit cost does not
  // fall because the price did. So for a product whose margin is known, the
  // shortfall IS the margin lost. For one whose margin is not known, the
  // shortfall is still measurable and the margin behind it is not — reported
  // as a hole rather than folded into the total.
  const table = [
    '| produkt | cena kat. | szt. | zapłacono | ubytek | rabat | utrata marży |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(r => {
      const rates = Object.entries(r.rates)
        .sort((a, b) => b[1] - a[1])
        .map(([pct, n]) => `−${pct}%×${n}`)
        .join(' ')
      return `| ${r.displayName} | ${money(r.catalogPrice)} | ${int(r.units)} `
        + `| ${money(r.paidTotal)} | ${money(r.listedTotal - r.paidTotal)} | ${rates} `
        + `| ${r.marginKnown ? money(r.marginLost) : 'NIEZNANA'} |`
    }),
  ]

  const sums = [
    '',
    `Ubytek przychodu razem: ${money(shortfall)}`,
    `Utrata marży (tylko produkty ze znaną marżą): ${money(marginLost)}`,
  ]
  if (unknown.length > 0) {
    sums.push(`Utrata marży NIEPOLICZALNA dla: ${unknown.map(r => r.displayName).join(', ')} `
      + '— marża tych pozycji nie jest ustalona, więc ubytek marży nie jest znany.')
  }

  // The 10% code is visible in the data (45 from 50, 312,30 from 347). Its
  // name is not in the export, so it is described by its size, not guessed at.
  const tenPct = rows.filter(r => Object.keys(r.rates).includes('10'))
  if (tenPct.length > 0) {
    sums.push('', `Rabat −10% widoczny na: ${tenPct.map(r => r.displayName).join(', ')}. `
      + 'Eksport nie podaje nazwy kodu, więc rozpoznany po wysokości, nie po nazwie.')
  }

  return [...head, ...table, ...sums].join('\n')
}

function campaignsSection(i: ReportInput): string {
  const head = ['## KAMPANIE META', '']

  if (i.campaignError) {
    return [...head, `BRAK DANYCH: meta_ads_daily — campaign-data zwróciło błąd: ${i.campaignError}`].join('\n')
  }
  if (i.campaignRows.length === 0) {
    return [...head,
      `BRAK DANYCH: meta_ads_daily (campaign_name, spend) dla zakresu ${i.from} → ${i.to}`,
    ].join('\n')
  }

  // Per-ad rows roll up to campaigns. Scope reads the ad AND campaign name, the
  // same way the Campaigns panel classifies them.
  const byCampaign = new Map<string, { spend: number; scope: string }>()
  for (const r of i.campaignRows) {
    const name = r.campaign_name ?? r.campaign_id ?? 'BRAK DANYCH: campaign_name'
    // A campaign that is outside the blended figures says so; the rest keep the
    // keyword scope the panel has always used.
    const scope = isExcludedFromWixBlended(adScopeOf(r.campaign_name, r.ad_name))
      ? adScopeOf(r.campaign_name, r.ad_name)
      : classifyCampaignScope(`${r.ad_name ?? ''} ${r.campaign_name ?? ''}`)
    const prev = byCampaign.get(name)
    byCampaign.set(name, {
      spend: (prev?.spend ?? 0) + (r.spend ?? 0),
      // A campaign whose ads disagree on scope keeps the first non-ALL verdict.
      scope: prev && prev.scope !== 'ALL' ? prev.scope : scope,
    })
  }

  const total = [...byCampaign.values()].reduce((s, c) => s + c.spend, 0)
  const SCOPE_LABEL: Record<string, string> = {
    JSU: 'PP-', JZK: '3T-', ALL: 'unknown',
    cogni: 'cogni (poza blended)',
  }

  const rows = [...byCampaign.entries()]
    .sort((a, b) => b[1].spend - a[1].spend)
    .map(([name, c]) =>
      `| ${name} | ${money(c.spend)} | ${total > 0 ? pct(c.spend / total) : 'BRAK'} | ${SCOPE_LABEL[c.scope] ?? c.scope} |`)

  return [...head,
    '| kampania | wydatek | udział % | scope (PP-/3T-/cogni/unknown) |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    `Razem: ${money(total)} w ${rows.length} kampaniach.`,
  ].join('\n')
}

const money2 = (n: number | null | undefined): string => (n == null ? 'BRAK' : `${n.toFixed(2).replace('.', ',')} zł`)
const pctOrNone = (n: number | null): string => (n == null ? 'BRAK' : pct(n))
const freqFmt = (n: number | null): string => (n == null ? 'BRAK' : n.toFixed(2).replace('.', ','))

function funnelTable(lines: readonly FunnelLine[], withAdset: boolean): string[] {
  const head = '| ' + (withAdset ? 'reklama | zestaw' : 'zestaw reklam') + ' | wydatek | CPM | częstotliwość | CTR linku | koszt kliknięcia linku | kliknięcia linku | wyświetlenia strony docelowej | % wejść na stronę | dodania do koszyka | wejścia do kasy | koszt wejścia do kasy | % do kasy | zakupy Meta | koszt zakupu Meta |'
  const cols = head.split('|').length - 2
  return [head, '|' + ' --- |'.repeat(cols), ...lines.map((l) => '| ' + [
    // Names like "PL | BROAD | 18+" would split the table: their pipes are escaped.
    ...(withAdset ? [l.name, l.adsetName ?? 'BRAK'] : [l.name]).map((n) => n.replace(/\|/g, '\\|')),
    money2(l.spend), money2(l.cpm), freqFmt(l.frequency), pctOrNone(l.ctr), money2(l.costPerLinkClick), int(l.linkClicks),
    int(l.landingPageViews), pctOrNone(l.lpvRate), int(l.addToCart), int(l.initiateCheckout), money2(l.costPerCheckout),
    pctOrNone(l.checkoutRate), int(l.purchases), money2(l.costPerPurchase),
  ].join(' | ') + ' |')]
}

/** Meta pixel funnel per ad set and per ad. Never joined with the Wix CPA / ROAS above. */
export function metaPixelSection(i: Pick<ReportInput, 'from' | 'to' | 'campaignDailyRows' | 'campaignError' | 'metaRangeReach' | 'metaRangeReachError'>): string {
  const head = [
    '## REKLAMY META (piksel, nie Wix)',
    '',
    'Liczby piksela Meta z Meta Insights API (okno atrybucji konta, jak w Ads Managerze), NIE zamówienia z Wixa. Zakupy Meta i koszt zakupu Meta nie są CPA ani ROAS z Wixa i nie wolno ich z nimi łączyć ani porównywać jako jednej miary.',
    '',
  ]
  if (i.campaignError) return [...head, `BRAK DANYCH: meta_ads_daily — campaign-data zwróciło błąd: ${i.campaignError}`].join('\n')
  const f = buildFunnel((i.campaignDailyRows ?? []) as never, i.metaRangeReach ?? null)
  if (f.adsets.length === 0) return [...head, `BRAK DANYCH: meta_ads_daily bez wierszy potwierdzonych przez Meta Insights (meta_synced_at) dla ${i.from} → ${i.to}`].join('\n')
  const notes: string[] = []
  if (!i.metaRangeReach) notes.push(`Częstotliwość: BRAK DANYCH (zasięg zakresu z Meta${i.metaRangeReachError ? `: ${i.metaRangeReachError}` : ''}). Zasięgu nie sumuję po dobach.`)
  else notes.push('Częstotliwość = wyświetlenia ÷ zasięg całego zakresu (osobne zapytanie do Meta, bez sumowania dób).')
  if (f.skipped > 0) notes.push(`Pominięto ${f.skipped} wierszy z wydatkiem zapisanych przez Make, których Meta nie potwierdza dla tej doby.`)
  return [...head,
    '### Zestawy reklam', '', ...funnelTable(f.adsets, false), '',
    '### Reklamy', '', ...funnelTable(f.ads, true), '',
    ...notes,
  ].join('\n')
}

/** Campaign PP-22.06.2026: test ad set vs the main one in the same range. */
export function testVsMainSection(i: Pick<ReportInput, 'campaignDailyRows'>): string {
  const t = testVsMain(buildFunnel((i.campaignDailyRows ?? []) as never, null).adsets)
  const head = [`## TEST vs ZESTAW GŁÓWNY (kampania ${TEST_VS_MAIN.campaignName}, piksel Meta)`, '']
  if (!t.main || !t.test) {
    return [...head, `BRAK DANYCH: w zakresie brak wydatku ${!t.main ? `zestawu głównego (id ${TEST_VS_MAIN.mainAdsetId})` : ''}${!t.main && !t.test ? ' i ' : ''}${!t.test ? `zestawu testowego (id ${TEST_VS_MAIN.testAdsetId})` : ''}`].join('\n')
  }
  const d = (n: number | null) => (n == null ? 'BRAK' : `${n > 0 ? '+' : ''}${(n * 100).toFixed(1)}%`)
  return [...head,
    '| | zestaw | wydatek | koszt wejścia do kasy | koszt zakupu Meta |',
    '| --- | --- | --- | --- | --- |',
    `| główny | ${t.main.name} | ${money2(t.main.spend)} | ${money2(t.main.costPerCheckout)} | ${money2(t.main.costPerPurchase)} |`,
    `| test | ${t.test.name} | ${money2(t.test.spend)} | ${money2(t.test.costPerCheckout)} | ${money2(t.test.costPerPurchase)} |`,
    `| różnica (test vs główny) | | | ${d(t.checkoutDiff)} | ${d(t.purchaseDiff)} |`,
    '',
    t.cheaper ? 'TEST TAŃSZY: test tańszy o co najmniej 15% jednocześnie na koszcie wejścia do kasy i koszcie zakupu Meta.'
      : 'Brak flagi TEST TAŃSZY (wymaga ≥15% taniej jednocześnie na obu kosztach).',
  ].join('\n')
}

// Progress only. No verdicts, no colours, no "behind pace" — a target one is
// part-way through is not a finding. Findings live in alarmsSection below.
function goalsSection(i: ReportInput): string {
  const g = i.goals
  const ppValue = g.ppOrders == null ? 'BRAK' : int(g.ppOrders)
  return [
    '## REALIZACJA CELÓW',
    '',
    '_Postęp względem celu. To NIE są alarmy — niepełny pasek nie znaczy, że coś jest nie tak._',
    '',
    `- PP orders: ${ppValue} / ${int(g.ppTarget)} — ${g.pp.note}`,
    `- przychód: ${money(i.perf?.wix_revenue)} / ${money(g.revenueTarget)} — ${g.revenue.note}`,
    `- CPA (blended${exclusionInfo(i).excluded > 0 ? ', bez Cogni' : ''}): ${money(i.cpa)} — ${g.cpa.note}`,
    `- ROAS (blended${exclusionInfo(i).excluded > 0 ? ', bez Cogni' : ''}): ${roasFmt(i.roas)} — ${g.roas.note}`,
  ].join('\n')
}

/** Anomalies, and only anomalies. Every one measured over whole Warsaw days. */
function alarmsSection(i: ReportInput): string {
  const head = ['## ALARMY', '']
  const all = i.alerts ?? []
  if (all.length === 0) {
    return [...head, 'BRAK DANYCH: orders-data.dailySeries — reguły alarmowe nie zostały policzone'].join('\n')
  }

  const active = all.filter(a => a.severity === 'red' || a.severity === 'amber')
  const refusals = all.filter(a => a.values?.refusal)

  const lines = active.length === 0
    ? ['brak aktywnych alarmów']
    : active.map(a => `- **${a.severity === 'red' ? 'CZERWONY' : 'ŻÓŁTY'}** · ${a.rule} — ${a.message}`)

  const ctx = i.todayContext
    ? ['', `DZIŚ (informacyjnie, nigdy kolor alarmu): ${i.todayContext.note}`]
    : []

  const cannotRun = refusals.length > 0
    ? ['', 'Reguły, których dane nie pozwalają policzyć:',
       ...refusals.map(a => `- ${a.rule} — ${a.message}`)]
    : []

  // Which rows the creative alarms did not read. Said every time, so a quiet
  // CTR line is never read as "all campaigns checked".
  const leftOut = all.find(a => a.rule === 'KREACJA_CTR')?.values?.leftOut as Record<string, number> | undefined
  const leftOutText = leftOut && Object.keys(leftOut).length > 0
    ? ` — pominięto wiersze: ${Object.entries(leftOut).map(([sc, n]) => `${sc} ${n}`).join(', ')}`
    : ''
  const creativeNote = ['', `${CREATIVE_ALARM_NOTE}${leftOutText}`]

  return [...head, ...lines, ...ctx, ...cannotRun, ...creativeNote].join('\n')
}

function gapsSection(i: ReportInput): string {
  const gaps: string[] = []

  // Days inside the range with no row in the daily view at all.
  const have = new Set(i.dailyRows.map(r => r.date))
  const missing = datesBetween(i.from, i.to).filter(d => !have.has(d))
  if (i.dailyRows.length > 0 && missing.length > 0) {
    gaps.push(`- brak wiersza w v_daily_wix_meta_performance: ${missing.join(', ')}`)
  }
  if (i.dailyRows.length === 0 && i.range !== 'today' && i.range !== 'yesterday') {
    gaps.push(`- brak jakichkolwiek wierszy dziennych dla ${i.from} → ${i.to}`)
  }

  // Days present but with zero Meta spend — ads off, or the ingest did not run.
  const noSpend = i.dailyRows.filter(r => (r.meta_spend ?? 0) === 0).map(r => r.date)
  if (noSpend.length > 0) {
    gaps.push(`- meta_spend = 0 (reklamy wyłączone albo ingest Meta nie zadziałał): ${noSpend.join(', ')}`)
  }

  if (i.campaignError) {
    gaps.push(`- campaign-data niedostępne: ${i.campaignError}`)
  } else if (i.campaignRows.length === 0) {
    gaps.push(`- brak wierszy per kampania (meta_ads_daily) w tym zakresie`)
  }

  if (i.profit?.ok) {
    const noMargin = i.profit.noMarginOrdersCount ?? 0
    if (noMargin > 0) {
      gaps.push(`- ${int(noMargin)} zamówień bez marży (${money(i.profit.noMarginRevenue)}), `
        + `pola: ${(i.profit.noMarginFields ?? []).join(' | ') || 'nieraportowane'}`)
    }
    const boundary = i.profit.dayBoundaryOrders ?? 0
    if (boundary > 0) {
      gaps.push(`- ${int(boundary)} zamówień z 00:00–01:59 czasu PL (latem; zimą do 00:59): `
        + 'mają w UTC datę dnia poprzedniego, więc widok dzienny liczy je o dzień wcześniej '
        + 'niż ten raport. Doba = Europe/Warsaw; widok tnie po UTC do czasu wgrania '
        + 'supabase/migrations/20260928_warsaw_business_day.sql')
    }
  } else {
    gaps.push('- profit-data niedostępne: brak marży, zysku, produktów i wykluczeń')
  }

  return ['## ZNANE DZIURY W DANYCH', '', ...(gaps.length > 0 ? gaps : ['brak'])].join('\n')
}

// ── the one entry point ──────────────────────────────────────────────────────

export function buildReport(i: ReportInput): string {
  const days = dayCount(i.from, i.to)
  const state = isInProgress(i.range) ? 'w toku' : 'pełny'

  const sections = [
    `# STANLEY HQ — RAPORT ${RANGE_LABELS[i.range]}`,
    `Zakres: ${i.from} – ${i.to} (${days} ${days === 1 ? 'dzień' : 'dni'}, ${state})`,
    `Wygenerowano: ${i.generatedAt}`,
    `Build: ${i.buildHash}`,
    '',
    rules(i),
    '',
    TARGETS,
    '',
    summarySection(i),
  ]

  const daily = dailySection(i)
  if (daily) sections.push('', daily)

  sections.push(
    '', productsSection(i),
    '', discountsSection(i),
    '', campaignsSection(i),
    '', metaPixelSection(i),
    '', testVsMainSection(i),
    '', goalsSection(i),
    '', alarmsSection(i),
    '', gapsSection(i),
  )

  return sections.join('\n') + '\n'
}
