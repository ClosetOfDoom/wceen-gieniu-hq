// DayDigest — today's numbers rendered in the chat panel WITHOUT waking Stanley.
//
// The panel used to show a duck, an empty "speak to receive the briefing" box, and
// a large dead gap above the input. The numbers were already loaded; they just
// needed rendering. This fills that gap with the four figures worth glancing at —
// orders, revenue, CPA, ROAS — each against the same figure from yesterday.
//
// Reads the daily-performance rows only. Nothing here computes, estimates or
// invents a number that the dashboard does not already show.

import type { DailyPerformance } from '../services/data'

interface Props {
  today: DailyPerformance | null
  yesterday: DailyPerformance | null
  /** Set when today's row hasn't landed yet and `today` is the latest available day. */
  stale?: boolean
  /** Date of the row actually shown (YYYY-MM-DD). */
  dateLabel?: string
  /** Orders today that earned no margin, so the profit figure is incomplete. */
  unmappedCount?: number
  /** The field(s) the product match broke on, straight from profit-data. */
  unmappedFields?: string[]
  /** Orders deliberately kept out of the blended figures (WSZTP). Not a gap. */
  excludedCount?: number
  excludedRevenue?: number
  /**
   * Orders today and at the SAME hour yesterday, from orders-data's per-hour
   * series. Comparing a morning against yesterday's finished day made every
   * morning look like a collapse; this compares like with like.
   */
  ordersToHour?: { today: number; yesterday: number; hour: number } | null
  /** Orders per hour (index = hour 0-23) for today and yesterday; drives the cumulative chart. */
  hourly?: { today: number[]; yesterday: number[]; hour: number } | null
}

const fmtInt = (n: number | null | undefined) =>
  n == null ? '—' : Math.round(n).toLocaleString('pl-PL')

const fmtPln = (n: number | null | undefined) =>
  n == null ? '—' : n.toLocaleString('pl-PL', { minimumFractionDigits: 0, maximumFractionDigits: 0 }) + ' zł'

const fmtRoas = (n: number | null | undefined) => (n == null ? '—' : n.toFixed(2) + '×')

// Percentage change vs yesterday. `lowerIsBetter` flips the colour only — the
// arrow always points the way the number actually moved.
function delta(
  cur: number | null | undefined,
  prev: number | null | undefined,
  lowerIsBetter = false,
): { text: string; color: string } | null {
  if (cur == null || prev == null || prev === 0) return null
  const pct = ((cur - prev) / Math.abs(prev)) * 100
  if (!Number.isFinite(pct)) return null
  const up = pct >= 0
  const good = lowerIsBetter ? !up : up
  const flat = Math.abs(pct) < 1
  return {
    text: `${up ? '▲' : '▼'} ${Math.abs(pct).toFixed(0)}%`,
    color: flat ? 'var(--muted2)' : good ? 'var(--emerald)' : 'var(--orange)',
  }
}

/** Cumulative orders by hour: today (gold, up to now) against yesterday (grey, full day). Pure SVG, scales to the width. */
export function HourlyChart({ today, yesterday, hour }: { today: number[]; yesterday: number[]; hour: number }) {
  const cum = (a: number[], upto: number) => { let t = 0; return Array.from({ length: upto + 1 }, (_, h) => (t += a[h] ?? 0)) }
  const y = cum(yesterday, 23)
  const t = cum(today, Math.min(23, Math.max(0, hour)))
  const max = Math.max(1, ...y, ...t)
  const W = 300, H = 110, L = 22, B = 16, T = 8, R = 6
  const x = (h: number) => L + ((W - L - R) * h) / 23
  const yy = (v: number) => T + (H - T - B) * (1 - v / max)
  const path = (a: number[]) => a.map((v, h) => `${h === 0 ? 'M' : 'L'}${x(h).toFixed(1)},${yy(v).toFixed(1)}`).join(' ')
  const last = t.length - 1
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Cumulative orders by hour: ${t[last]} today, ${y[Math.min(last, 23)]} yesterday at the same hour`}
      style={{ width: '100%', height: 'auto', display: 'block', marginTop: 10 }}>
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line x1={L} x2={W - R} y1={yy(max * f)} y2={yy(max * f)} stroke="var(--border)" strokeWidth="1" />
          <text x={L - 4} y={yy(max * f) + 4} textAnchor="end" fontSize="11" fill="var(--muted)">{Math.round(max * f)}</text>
        </g>
      ))}
      {[0, 6, 12, 18, 23].map((h) => <text key={h} x={x(h)} y={H - 3} textAnchor="middle" fontSize="11" fill="var(--muted)">{h}h</text>)}
      <path d={path(y)} fill="none" stroke="var(--muted2)" strokeWidth="2" strokeDasharray="4 3" />
      <path d={path(t)} fill="none" stroke="var(--gold)" strokeWidth="2.5" />
      <circle cx={x(last)} cy={yy(t[last])} r="3.5" fill="var(--gold)" />
    </svg>
  )
}

function Row({
  label,
  value,
  d,
}: {
  label: string
  value: string
  d: { text: string; color: string } | null
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: 8,
        padding: '5px 0',
        borderBottom: '1px solid var(--border)',
      }}
    >
      <span
        style={{
          fontFamily: 'var(--font-sans)',
          fontSize: '0.66rem',
          fontWeight: 600,
          color: 'var(--text2)',
          textTransform: 'uppercase',
          letterSpacing: '0.08em',
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </span>
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, whiteSpace: 'nowrap' }}>
        <span
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: '0.95rem',
            fontWeight: 700,
            color: 'var(--text)',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {value}
        </span>
        <span
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: '0.64rem',
            color: d ? d.color : 'var(--muted2)',
            minWidth: 46,
            textAlign: 'right',
          }}
        >
          {d ? d.text : '—'}
        </span>
      </span>
    </div>
  )
}

export function DayDigest({
  today, yesterday, stale, dateLabel,
  unmappedCount = 0, unmappedFields = [],
  excludedCount = 0, excludedRevenue = 0,
  ordersToHour = null, hourly = null,
}: Props) {
  const hasAny = !!today
  // When the hour-for-hour figures are available the comparison says so,
  // because "vs wczoraj" against a finished day is not a fair read at 09:00.
  const cmp = ordersToHour
    ? `vs yesterday until ${String(ordersToHour.hour).padStart(2, '0')}:00`
    : yesterday ? 'vs yesterday (full day)' : 'no data from yesterday'

  return (
    <div
      className="panel-illuminate"
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderLeft: '3px solid var(--gold)',
        borderRadius: 4,
        padding: '12px 14px',
        marginBottom: 14,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 8,
        }}
      >
        <span
          style={{
            fontFamily: 'var(--font-serif)',
            fontSize: '0.72rem',
            color: 'var(--gold)',
            letterSpacing: '0.14em',
            textTransform: 'uppercase',
          }}
        >
          Today&apos;s numbers
        </span>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.62rem', color: 'var(--muted2)' }}>
          {cmp}
        </span>
      </div>

      {hasAny ? (
        <>
          <Row
            label="Orders"
            value={ordersToHour ? fmtInt(ordersToHour.today) : fmtInt(today?.wix_orders)}
            d={ordersToHour
              ? delta(ordersToHour.today, ordersToHour.yesterday)
              : delta(today?.wix_orders, yesterday?.wix_orders)}
          />
          <Row
            label="Revenue"
            value={fmtPln(today?.wix_revenue)}
            d={delta(today?.wix_revenue, yesterday?.wix_revenue)}
          />
          <Row
            label="CPA"
            value={today?.real_cpa != null ? fmtPln(today.real_cpa) : '—'}
            d={delta(today?.real_cpa, yesterday?.real_cpa, true)}
          />
          <Row
            label="ROAS"
            value={fmtRoas(today?.real_roas)}
            d={delta(today?.real_roas, yesterday?.real_roas)}
          />
          {unmappedCount > 0 && (
            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: '0.62rem',
                color: 'var(--orange)',
                marginTop: 7,
                lineHeight: 1.6,
              }}
            >
              {unmappedCount} {unmappedCount === 1 ? 'order' : 'orders'} unmapped, margin excluded, sir
              {unmappedFields.length > 0 && (
                <>
                  <br />
                  <span style={{ color: 'var(--muted2)' }}>
                    Not matched on: {unmappedFields.join(' · ')}
                  </span>
                </>
              )}
            </div>
          )}
          {excludedCount > 0 && (
            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: '0.62rem',
                color: 'var(--muted2)',
                marginTop: 7,
                lineHeight: 1.6,
              }}
            >
              {excludedCount} WSZTP {excludedCount === 1 ? 'order' : 'orders'} excluded from blended, sir
              <br />
              <span>
                {fmtPln(excludedRevenue)} is in revenue but left out of profit and CPA/ROAS on purpose, not a mapping gap
              </span>
            </div>
          )}
          {hourly && (
            <>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem', color: 'var(--text2)', marginTop: 12, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                <span>Orders by hour</span>
                <span style={{ color: 'var(--gold)' }}>— today</span>
                <span style={{ color: 'var(--muted)' }}>- - yesterday</span>
              </div>
              <HourlyChart {...hourly} />
            </>
          )}
          {stale && dateLabel && (
            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: '0.62rem',
                color: 'var(--amber)',
                marginTop: 7,
              }}
            >
              No data for today yet, showing {dateLabel}
            </div>
          )}
        </>
      ) : (
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.7rem', color: 'var(--muted)', padding: '4px 0' }}>
          No daily data.
        </div>
      )}
    </div>
  )
}
