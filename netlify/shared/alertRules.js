// ═══════════════════════════════════════════════════════════════════════════════
// alertRules — the ONE place that decides what is red.
//
// A GOAL and an ALARM are different things and this module keeps them apart:
//
//   GOAL   how far through a target we are. 18 PP a day, 100 000 PLN a month (strategic goal since 2026-11-24).
//          Always a progress bar, never red, never the word "alarm". A target
//          you are 40% of the way through at 10 a.m. is not a fault.
//
//   ALARM  something is wrong. Only alarms may be red, and every one of them is
//          measured over WHOLE Warsaw days — never a partial day, never a
//          linear hourly pace, never a single day's CPA.
//
// WHY THE SPLIT
// ---------------------------------------------------------------------------
// The old Goal Progress bar prorated the daily PP target by hours elapsed
// (18 × hours/24) and then coloured the result. At 09:00 with three orders in
// it printed "check technicals — abnormally low", which is not a finding: it is
// the arithmetic of a day that has not happened yet. Every alarm here needs at
// least one complete day before it can fire, and most need seven.
//
// Thresholds come from the measured distribution of daily paid orders since
// 2026-06-11 (the first day `orders` has rows for) — see the "Cele vs alarmy"
// section of the operational brain for the figures behind each one.
// ═══════════════════════════════════════════════════════════════════════════════
import { creativeAlarmRows, CREATIVE_ALARM_NOTE } from './adSpend.js'


// ── constants ────────────────────────────────────────────────────────────────

/** Progress targets. NOT alarm thresholds — these never colour anything red. */
export const GOALS = {
  /** Pakiet Pamięciowy orders per FULL day. */
  PP_ORDERS_PER_DAY: 18,
  /**
   * PLN per calendar month, prorated to the range being shown. The strategic goal (stanley-wiedza/strategia.md) since
   * 2026-11-24, before that 30 000. A progress goal only: no alarm threshold depends on it.
   */
  MONTHLY_REVENUE: 100000,
}

// ── WHY THESE NUMBERS ARE STATIC ─────────────────────────────────────────────
//
// Every threshold below is a FIXED number, re-derived by hand. None of them is
// recomputed from a rolling window at runtime, and that is deliberate: a
// percentile taken from the trailing window falls as sales fall, so a slow
// decline would keep redefining "normal" downwards and never trip anything.
// An alarm that moves with the thing it is watching is not an alarm.
//
// Re-deriving them is a manual decision, once a quarter, from
// `npm run alerts` — which prints the distribution these came from.
//
// MEASURED 2026-10-03 · 114 full Warsaw days · orders paid and > 5 PLN ·
// from 2026-06-11 (the first day `orders` has any row for):
//   daily       p10 7 · p25 9 · median 12 · p75 15 · max 28
//   rolling 7   p10 65 · p25 72 · median 84.5 · min 51 · max 155
export const ALERT_RULES = {
  /** An order below this is a test, not a sale. 12 such rows since 2026-06-11. */
  ORDER_MIN_AMOUNT_PLN: 5,

  /**
   * 1 — two consecutive full days at or under this many orders.
   *
   * Kept at 5, NOT raised to the measured p10 of 7. This is a tail cut, not a
   * percentile: at 5 the rule has never once seen two days in a row, which is
   * what makes a pair worth waking up for.
   *
   * RE-MEASURED 2026-10-20 · 130 full days · after the 15-20.08
   * de-duplication. The verdict is unchanged, and so is the threshold:
   *   ≤4 →  2 days,  0 consecutive pairs
   *   ≤5 →  5 days,  0 pairs   ← here
   *   ≤6 →  6 days,  0 pairs
   *   ≤7 → 14 days,  2 pairs (20-21.06, 21-22.06 — an ordinary quiet stretch)
   *   ≤8 → 22 days,  6 pairs
   * Raising it to 7 would still fire on a normal late-June week. The
   * de-duplication could not have moved this one either way: every day it
   * touched had 11 or more orders left after the copies were removed, nowhere
   * near a threshold of 5. Over those 130 days the rule fires 0 times.
   */
  DAILY_LOW: { maxOrders: 5, consecutiveDays: 2 },

  /**
   * 2 — the trailing 7 FULL days.
   * amberBelow = p25 of the rolling-7 distribution, redBelow = p10.
   *
   * MEASURED 2026-10-20 · 124 windows · 130 full Warsaw days (2026-06-12 →
   * 2026-10-19) · orders above ORDER_MIN_AMOUNT_PLN · AFTER the 15-20.08
   * de-duplication (supabase/migrations/20261020_dedup_august_duplicates.sql).
   *   p25 = 75  ·  p10 = 66
   *
   * THE DE-DUPLICATION CHANGED NOTHING HERE, and that is worth writing down so
   * nobody recomputes it hoping otherwise. The 67 phantom rows sat on six
   * August days that ran 22-28 orders against a median of 12 — the TOP of the
   * distribution. p10 and p25 are read off the BOTTOM, where those windows
   * never were. Run over the series as it stood on the day the old thresholds
   * were set (to 2026-10-02, 107 windows), with and without the copies:
   *   z kopiami   p25 72 · p10 64
   *   bez kopii   p25 72 · p10 64      ← identical
   *
   * So the move from 72/65 to 75/66 is not a correction. It is sixteen more
   * days of trading since 2026-10-03, and p25 tracking a business that grew.
   * Leaving 72 in place would have meant amber firing on less than a quarter
   * of windows, which is not what a p25 threshold is for.
   *
   * CONSEQUENCE, counted over the same 130 days with the real rule:
   *   72/65 → 26 days in alarm
   *   75/66 → 30 days in alarm  (23.1%, which is what p25 means)
   *
   * scripts/reconcile-wix-export.mjs, step 11b, reproduces all of the above.
   */
  ROLLING_7: { windowDays: 7, amberBelow: 75, redBelow: 66, redStreakDays: 3 },

  /** 3 — CPA and ROAS are only ever coloured on 7 full days. */
  CPA:  { windowDays: 7, green: 40, amber: 50, doNotScale: 60 },
  ROAS: { windowDays: 7, healthy: 2.0, watch: 1.5 },

  /**
   * 4 — the biggest spender of the last 7 full days, below its CTR floor for
   * 3 consecutive full days.
   *
   * meta_ads_daily.ctr exists but the ingest deliberately does not write it
   * (src/lib/meta/insights.ts), so CTR is computed here. link_clicks is the
   * meaningful numerator for a landing-page funnel — it is action_type
   * 'link_click', i.e. people who actually went to the page — so the floor is
   * the link-click one. The all-clicks floor is kept for the case where only
   * `clicks` is populated.
   */
  CREATIVE_CTR: { windowDays: 7, consecutiveDays: 3, linkClickPct: 1.3, allClickPct: 3.3 },

  /** 5 — needs a range-level reach. See frequencyAlert(). */
  FREQUENCY: { max: 2.0 },

  /** 6 — needs checkout initiations. See clickToCheckoutAlert(). */
  CLICK_TO_CHECKOUT: { minPct: 12, consecutiveDays: 2 },

  /** How far back the in-progress day is compared against. */
  TODAY_PERCENTILE_WINDOW_DAYS: 120,
}

/** An order that counts: paid, a real product, above the test-order floor. */
export function countsAsOrder(amount) {
  return Number(amount) > ALERT_RULES.ORDER_MIN_AMOUNT_PLN
}

// ── A STATE IS NOT AN EVENT ─────────────────────────────────────────────────
//
// The one place that decides which alarms are allowed to interrupt somebody.
// Not a condition repeated in the panel, the digest and Stanley's context —
// those three would drift, and the drift would show up as the dashboard and
// Stanley disagreeing about whether anything is wrong.
//
// AMBER IS A STATE. amberBelow is p25 of the rolling-7 distribution, so by
// construction it is true about a quarter of the time — measured 23.1% over
// the 130 days to 2026-10-19. Something that is true 30 days out of 130 is a
// description of where the business sits, not news. Shown as colour on the
// tile and as a row in the table, it is useful. Written into the day's
// summary, or said out loud by Stanley, it is noise that trains people to
// stop reading the summary — and then the red that matters arrives into a
// habit of ignoring it.
//
// RED IS AN EVENT. p10 of the same distribution, three days running for the
// rolling rule, or two consecutive days at or under 5 orders. Those are rare
// and worth saying out loud.
//
// Changing which severities interrupt is a one-line change HERE. Nothing in
// the UI gets its own opinion.
export const NOTIFYING_SEVERITIES = ['red']

/** Does this alarm get to interrupt somebody, or is it only a colour? */
export function isNotifying(a) {
  return NOTIFYING_SEVERITIES.includes(a?.severity)
}

// ── shapes ───────────────────────────────────────────────────────────────────
//
// `series` is always an array of FULL Warsaw days, oldest first:
//   { date: 'YYYY-MM-DD', orders: number, missing: boolean }
// `missing` means `orders` had no rows at all for that day — which is not the
// same as a day on which nobody bought anything, and is never treated as zero.

/** @returns {{severity:'red'|'amber'|'none', rule:string, message:string, values?:object}} */
const alert = (severity, rule, message, values) => ({ severity, rule, message, values })
const noAlert = (rule) => alert('none', rule, '')

const last = (series, n) => series.slice(Math.max(0, series.length - n))
const sumOrders = (window) => window.reduce((s, d) => s + d.orders, 0)
const hasMissing = (window) => window.some(d => d.missing)

// ── 1. two consecutive low full days ────────────────────────────────────────

export function dailyLowAlert(series) {
  const R = ALERT_RULES.DAILY_LOW
  const full = series.filter(d => !d.missing)
  for (let i = full.length - 1; i >= R.consecutiveDays - 1; i--) {
    const window = full.slice(i - R.consecutiveDays + 1, i + 1)
    if (window.every(d => d.orders <= R.maxOrders)) {
      const detail = window.map(d => `${d.date}: ${d.orders}`).join(', ')
      return alert('red', 'DOBOWY',
        `${R.consecutiveDays} kolejne pełne doby z ≤ ${R.maxOrders} zamówieniami (${detail})`,
        { days: window })
    }
  }
  return noAlert('DOBOWY')
}

// ── 2. the trailing seven full days ─────────────────────────────────────────

export function rolling7Alert(series) {
  const R = ALERT_RULES.ROLLING_7
  const window = last(series, R.windowDays)

  if (window.length < R.windowDays) {
    return alert('none', 'KROCZĄCY_7',
      `za mało pełnych dób na ocenę (${window.length}/${R.windowDays})`,
      { days: window.length })
  }
  if (hasMissing(window)) {
    const gaps = window.filter(d => d.missing).map(d => d.date)
    return alert('none', 'KROCZĄCY_7',
      `okno zawiera doby bez danych (${gaps.join(', ')}) — alarm nieliczony, patrz LUKA W DANYCH`,
      { gaps })
  }

  const total = sumOrders(window)

  // Red needs the window to have been under the red line for three days running,
  // so one quiet week does not go red on its own.
  let streak = 0
  for (let end = series.length; end >= R.windowDays; end--) {
    const w = series.slice(end - R.windowDays, end)
    if (hasMissing(w)) break
    if (sumOrders(w) < R.redBelow) streak++
    else break
    if (streak >= R.redStreakDays) break
  }
  if (streak >= R.redStreakDays) {
    return alert('red', 'KROCZĄCY_7',
      `suma z ${R.windowDays} pełnych dób = ${total}, poniżej ${R.redBelow} przez ${streak} kolejne dni`,
      { total, streak })
  }
  if (total < R.amberBelow) {
    return alert('amber', 'KROCZĄCY_7',
      `suma z ${R.windowDays} pełnych dób = ${total}, poniżej ${R.amberBelow}`
      + (total < R.redBelow ? ` (poniżej ${R.redBelow} od ${streak} dni — czerwony przy ${R.redStreakDays})` : ''),
      { total, streak })
  }
  return alert('none', 'KROCZĄCY_7', `suma z ${R.windowDays} pełnych dób = ${total}`, { total })
}

// ── 3. CPA and ROAS, coloured only on seven full days ───────────────────────

/**
 * @param value     the figure for the range being displayed
 * @param rolling7  the same figure computed over the last 7 FULL days, or null
 * @param fullDays  how many FULL days the displayed range covers
 */
export function cpaAlert(value, rolling7, fullDays) {
  return thresholdAlert('CPA', value, rolling7, fullDays, ALERT_RULES.CPA.windowDays, (v) => {
    const R = ALERT_RULES.CPA
    if (v > R.amber) return ['red', `CPA ${v.toFixed(2)} zł z 7 pełnych dób — powyżej ${R.amber}`]
    if (v >= R.green) return ['amber', `CPA ${v.toFixed(2)} zł z 7 pełnych dób — pasmo ${R.green}–${R.amber}`]
    return ['none', `CPA ${v.toFixed(2)} zł z 7 pełnych dób`]
  }, (v) => `${v.toFixed(2)} zł`)
}

export function roasAlert(value, rolling7, fullDays) {
  return thresholdAlert('ROAS', value, rolling7, fullDays, ALERT_RULES.ROAS.windowDays, (v) => {
    const R = ALERT_RULES.ROAS
    if (v < R.watch) return ['red', `ROAS ${v.toFixed(2)}x z 7 pełnych dób — poniżej ${R.watch}`]
    if (v < R.healthy) return ['amber', `ROAS ${v.toFixed(2)}x z 7 pełnych dób — pasmo ${R.watch}–${R.healthy}`]
    return ['none', `ROAS ${v.toFixed(2)}x z 7 pełnych dób`]
  }, (v) => `${v.toFixed(2)}x`)
}

function thresholdAlert(rule, value, rolling7, fullDays, need, grade, fmt) {
  // A range shorter than the window still shows its number — it just does not
  // get a colour, and it says what the colour WOULD be based on.
  if (fullDays < need) {
    const flag = rolling7 == null
      ? 'brak danych z 7 pełnych dób'
      : `flaga z 7 pełnych dób: ${fmt(rolling7)}`
    return alert('none', rule, `za krótki zakres na ocenę — ${flag}`,
      { value, rolling7, uncoloured: true })
  }
  if (rolling7 == null) {
    return alert('none', rule, 'brak danych z 7 pełnych dób', { value, uncoloured: true })
  }
  const [severity, message] = grade(rolling7)
  return alert(severity, rule, message, { value, rolling7 })
}

// ── 4. the top spender's CTR ────────────────────────────────────────────────

/**
 * @param adDays  per-ad, per-day rows for the last 7 full days:
 *                { date, ad_name, spend, impressions, clicks, link_clicks }
 */
function creativeCtrOn(adDays) {
  const R = ALERT_RULES.CREATIVE_CTR
  if (!adDays || adDays.length === 0) {
    return alert('none', 'KREACJA_CTR', 'brak wierszy meta_ads_daily dla okna 7 pełnych dób')
  }

  const spendByAd = new Map()
  for (const r of adDays) {
    const key = r.ad_name ?? r.ad_id ?? '—'
    spendByAd.set(key, (spendByAd.get(key) ?? 0) + (Number(r.spend) || 0))
  }
  const [topAd] = [...spendByAd.entries()].sort((a, b) => b[1] - a[1])[0] ?? []
  if (!topAd) return alert('none', 'KREACJA_CTR', 'brak reklamy z wydatkiem w oknie')

  // link_clicks is the numerator whenever the ingest populated it; the floor
  // moves with the numerator, because the two measure different things.
  const rows = adDays.filter(r => (r.ad_name ?? r.ad_id ?? '—') === topAd)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
  const usesLink = rows.some(r => Number(r.link_clicks) > 0)
  const floor = usesLink ? R.linkClickPct : R.allClickPct
  const basis = usesLink ? 'link_clicks' : 'clicks'

  const ctrOf = (r) => {
    const imp = Number(r.impressions) || 0
    const num = Number(usesLink ? r.link_clicks : r.clicks) || 0
    return imp > 0 ? (num / imp) * 100 : null
  }

  let streak = 0
  const below = []
  for (let i = rows.length - 1; i >= 0; i--) {
    const ctr = ctrOf(rows[i])
    if (ctr == null) break
    if (ctr < floor) { streak++; below.unshift({ date: rows[i].date, ctr }) } else break
  }
  if (streak >= R.consecutiveDays) {
    const detail = below.map(b => `${b.date}: ${b.ctr.toFixed(2)}%`).join(', ')
    return alert('red', 'KREACJA_CTR',
      `"${topAd}" — CTR (${basis}) poniżej ${floor}% przez ${streak} kolejne pełne doby (${detail})`,
      { ad: topAd, basis, floor, streak })
  }
  const latest = ctrOf(rows[rows.length - 1])
  return alert('none', 'KREACJA_CTR',
    `"${topAd}" — CTR (${basis}) ${latest == null ? 'brak' : latest.toFixed(2) + '%'}, próg ${floor}%`,
    { ad: topAd, basis, floor, streak })
}

// ── 5 and 6. rules that wait for their columns ──────────────────────────────
//
// The columns come from supabase/migrations/20261003_meta_reach_initiate_checkout.sql;
// historical rows stay NULL. Whether THIS window has values is read from the rows
// (coverage below), never assumed from a date. While it is zero, the rule refuses by name. They never return a green light they have
// not earned, and they never read NULL as 0.
//
// The refusal strings are shaped to pass validateRefusal() in
// src/lib/refusalGuard.ts: they name table.column and a real source.

/** Rows in the window that actually carry a value for `field`. */
function coverage(adDays, field) {
  const rows = adDays ?? []
  const withValue = rows.filter(r => r[field] != null)
  return { rows: rows.length, withValue: withValue.length, values: withValue }
}

/**
 * 5 — frequency > 2.0.
 *
 * Reach is NOT additive: summing the daily figures does not give the window's
 * reach, because the same person reached on two days counts once. So this
 * judges the worst SINGLE day rather than inventing a window-level reach —
 * and says that is what it is doing.
 */
function frequencyOn(adDays) {
  const { rows, withValue, values } = coverage(adDays, 'reach')
  if (withValue === 0) {
    return alert('none', 'CZĘSTOTLIWOŚĆ',
      'Nie mam tej danej. meta_ads_daily.reach jest puste dla całego okna '
      + `(${rows} wierszy, 0 z wartością) — ingest Meta Insights API nie zapisał jej dla żadnej doby tego okna. `
      + 'Zasięgu nie da się '
      + 'odtworzyć z innych kolumn: nie jest addytywny, więc suma dobowych reach '
      + 'to nie reach zakresu.',
      { refusal: true, table: 'meta_ads_daily', column: 'reach', rows, withValue })
  }

  const R = ALERT_RULES.FREQUENCY
  const perDay = values
    .filter(r => Number(r.reach) > 0)
    .map(r => ({ date: r.date, ad: r.ad_name ?? r.ad_id ?? '—',
                 freq: (Number(r.impressions) || 0) / Number(r.reach) }))
  if (perDay.length === 0) {
    return alert('none', 'CZĘSTOTLIWOŚĆ', 'reach obecny, ale zerowy we wszystkich wierszach okna',
      { rows, withValue })
  }
  const worst = perDay.reduce((a, b) => (b.freq > a.freq ? b : a))
  if (worst.freq > R.max) {
    return alert('red', 'CZĘSTOTLIWOŚĆ',
      `"${worst.ad}" — częstotliwość ${worst.freq.toFixed(2)} w dobie ${worst.date}, powyżej ${R.max}. `
      + 'Liczone per doba, nie dla okna: zasięg nie jest addytywny.',
      { ad: worst.ad, date: worst.date, frequency: worst.freq })
  }
  return alert('none', 'CZĘSTOTLIWOŚĆ',
    `najwyższa częstotliwość dobowa ${worst.freq.toFixed(2)} ("${worst.ad}", ${worst.date}), próg ${R.max}`,
    { frequency: worst.freq })
}

/**
 * 6 — click → checkout below 12% for two full days.
 *
 * initiate_checkout is META'S OWN pixel count: under-reported, no UTM, not
 * joinable to a Wix order. It is a trend signal inside one funnel, never
 * attribution, and the ratio below is deliberately Meta-internal
 * (checkout ÷ link clicks, both from Meta) so it is never silently read as a
 * conversion rate against Wix.
 */
function clickToCheckoutOn(adDays) {
  const { rows, withValue } = coverage(adDays, 'initiate_checkout')
  if (withValue === 0) {
    return alert('none', 'KLIK_DO_KASY',
      'Nie mam tej danej. meta_ads_daily.initiate_checkout jest puste dla całego okna '
      + `(${rows} wierszy, 0 z wartością) — ingest Meta Insights API nie zapisał jej dla żadnej doby tego okna.`,
      { refusal: true, table: 'meta_ads_daily', column: 'initiate_checkout', rows, withValue })
  }

  const R = ALERT_RULES.CLICK_TO_CHECKOUT
  // A day counts only when its data is FULL: every row of that day with link clicks carries initiate_checkout.
  // A half-filled day (a Make row without the column next to ingest rows) would understate checkouts and fire falsely.
  const byDate = new Map()
  for (const r of adDays ?? []) {
    const e = byDate.get(r.date) ?? { clicks: 0, checkouts: 0, missing: 0 }
    const clicks = Number(r.link_clicks) || 0
    if (r.initiate_checkout == null) {
      if (clicks > 0) e.missing++
    } else {
      e.clicks += clicks
      e.checkouts += Number(r.initiate_checkout) || 0
    }
    byDate.set(r.date, e)
  }
  const partial = [...byDate.entries()].filter(([, e]) => e.missing > 0).map(([d]) => d).sort()
  const days = [...byDate.entries()]
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    .filter(([, e]) => e.missing === 0 && e.clicks > 0)
    .map(([date, e]) => ({ date, pct: (e.checkouts / e.clicks) * 100 }))
  if (days.length === 0) {
    return alert('none', 'KLIK_DO_KASY',
      `Nie mam pełnej doby: w każdej dobie okna część wierszy z kliknięciami nie ma initiate_checkout (${partial.join(', ')}).`,
      { refusal: true, table: 'meta_ads_daily', column: 'initiate_checkout', partialDays: partial })
  }

  let streak = 0
  const below = []
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].pct < R.minPct) { streak++; below.unshift(days[i]) } else break
  }
  if (streak >= R.consecutiveDays) {
    const detail = below.map(d => `${d.date}: ${d.pct.toFixed(1)}%`).join(', ')
    return alert('red', 'KLIK_DO_KASY',
      `klik → kasa poniżej ${R.minPct}% przez ${streak} pełne doby (${detail}). `
      + 'Liczba Meta (pixel, zaniżona, bez UTM) — wskaźnik trendu w jednym lejku, nie atrybucja.',
      { streak, days: below })
  }
  const latest = days[days.length - 1]
  return alert('none', 'KLIK_DO_KASY',
    latest
      ? `klik → kasa ${latest.pct.toFixed(1)}% (${latest.date}), próg ${R.minPct}% — liczba Meta, `
        + 'wskaźnik trendu, nie atrybucja'
      : 'brak dób z kliknięciami w oknie',
    { streak })
}

// ── data gaps ───────────────────────────────────────────────────────────────

/**
 * A full day with no rows at all in `orders` — a suspected stuck sync.
 *
 * `recordStartsOn` is the first day the table has ANY row for. Days before it
 * are prehistory, not failures: `orders` begins on 2026-06-11, and a window
 * reaching further back would otherwise report every earlier day as a stuck
 * sync — sixteen reds that mean nothing, which is the noise this module exists
 * to remove. A gap is a hole IN the record, not the absence of one.
 *
 * Left out, every missing day counts. That is the conservative default: a
 * caller that does not know where the record starts should not be guessing.
 */
export function dataGapAlerts(series, recordStartsOn = null) {
  const inRecord = recordStartsOn
    ? series.filter(d => d.date >= recordStartsOn)
    : series
  return inRecord.filter(d => d.missing).map(d => alert('red', 'LUKA_W_DANYCH',
    `orders: brak wierszy dla ${d.date} — sprawdź w Wix, czy to zero sprzedaży, czy zacięty sync Make`,
    { date: d.date }))
}

// ── the in-progress day: context, never a colour ────────────────────────────

/**
 * Where today sits against the same hour on recent days.
 *
 * Replaces "18 × hours/24", which assumed orders arrive at a constant rate and
 * therefore called every morning abnormal. This compares like with like: how
 * many orders had landed by this hour on each of the last N full days, and how
 * those days finished.
 *
 * @param ordersSoFar  orders today up to and including the current hour
 * @param hour         current Warsaw hour, 0-23
 * @param history      full days, each { date, hourly: number[24] }
 */
export function todayContext(ordersSoFar, hour, history) {
  const N = ALERT_RULES.TODAY_PERCENTILE_WINDOW_DAYS
  const recent = last(history ?? [], N).filter(d => Array.isArray(d.hourly) && d.hourly.length === 24)
  if (recent.length === 0) {
    return { ordersSoFar, hour, comparableDays: 0, percentile: null, medianFinal: null,
      note: 'brak pełnych dób do porównania' }
  }

  const toHour = (d) => d.hourly.slice(0, hour + 1).reduce((s, n) => s + n, 0)
  const atThisHour = recent.map(d => ({ date: d.date, soFar: toHour(d), final: d.hourly.reduce((s, n) => s + n, 0) }))

  const notAhead = atThisHour.filter(d => d.soFar <= ordersSoFar)
  const percentile = Math.round((notAhead.length / atThisHour.length) * 100)

  // How days that were in the same place at this hour actually ended.
  const finals = notAhead.map(d => d.final).sort((a, b) => a - b)
  const medianFinal = finals.length === 0 ? null
    : finals.length % 2 ? finals[(finals.length - 1) / 2]
    : (finals[finals.length / 2 - 1] + finals[finals.length / 2]) / 2

  return {
    ordersSoFar, hour,
    comparableDays: atThisHour.length,
    percentile,
    medianFinal,
    note: medianFinal == null
      ? `${ordersSoFar} do godz. ${hour}:00 — niżej niż każda z ${atThisHour.length} ostatnich pełnych dób o tej porze`
      : `${ordersSoFar} do godz. ${hour}:00 — percentyl ${percentile} z ${atThisHour.length} pełnych dób; `
        + `doby, które o tej porze miały nie więcej, kończyły medianą ${medianFinal}`,
  }
}

// ── creative alarms read only campaigns that have thresholds ────────────────
//
// The three alarms below judge ad-day rows against ONE set of thresholds, and
// those were measured on PP. The filter is applied HERE, inside each exported
// alarm, so no caller can hand them Cogni rows by accident — evaluateAlerts()
// and a direct call behave the same. Which scopes are left out is decided in
// adSpend.js (creativeAlarmRows); this file names no campaign and no prefix.

function onCreativeScopes(rule, evaluate, adDays) {
  const { rows, leftOut } = creativeAlarmRows(adDays)
  const left = Object.keys(leftOut).length > 0
  if (rows.length === 0 && left) {
    const what = Object.entries(leftOut).map(([sc, n]) => `${sc} ${n}`).join(', ')
    return alert('none', rule,
      `wszystkie wiersze okna są poza progami (${what}) — ${CREATIVE_ALARM_NOTE}`,
      { leftOut })
  }
  const a = evaluate(rows)
  return left ? { ...a, values: { ...a.values, leftOut } } : a
}

export function creativeCtrAlert(adDays) {
  return onCreativeScopes('KREACJA_CTR', creativeCtrOn, adDays)
}
export function frequencyAlert(adDays) {
  return onCreativeScopes('CZĘSTOTLIWOŚĆ', frequencyOn, adDays)
}
export function clickToCheckoutAlert(adDays) {
  return onCreativeScopes('KLIK_DO_KASY', clickToCheckoutOn, adDays)
}

// ── everything at once ──────────────────────────────────────────────────────

/**
 * Every alarm, in one call. Only the entries with severity 'red' or 'amber'
 * are findings; the rest carry their measured value so a panel can show it
 * without re-deriving anything.
 */
export function evaluateAlerts({ series = [], cpa = null, cpaRolling7 = null, roas = null,
                                 roasRolling7 = null, fullDays = 0, adDays = [],
                                 recordStartsOn = null } = {}) {
  const all = [
    dailyLowAlert(series),
    rolling7Alert(series),
    cpaAlert(cpa, cpaRolling7, fullDays),
    roasAlert(roas, roasRolling7, fullDays),
    creativeCtrAlert(adDays),
    frequencyAlert(adDays),
    clickToCheckoutAlert(adDays),
    ...dataGapAlerts(series, recordStartsOn),
  ]
  return {
    all,
    // Everything that is not green. Drives COLOUR — tiles, table rows — and
    // nothing else, because amber lives in here.
    active: all.filter(a => a.severity === 'red' || a.severity === 'amber'),
    // Everything allowed to interrupt: the day's summary, Stanley's context,
    // "what needs attention". See NOTIFYING_SEVERITIES.
    notifying: all.filter(isNotifying),
    refusals: all.filter(a => a.values?.refusal),
    worst: all.some(a => a.severity === 'red') ? 'red'
         : all.some(a => a.severity === 'amber') ? 'amber' : 'none',
  }
}
