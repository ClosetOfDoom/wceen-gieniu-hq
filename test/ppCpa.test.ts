// CPA PP (Filip 2026-12-02): PP spend ÷ PP orders, beside the blended CPA; the CPA thresholds judge CPA PP.
import { describe, expect, it } from 'vitest'
import { ppSpendOf, cpaPpOf } from '../src/lib/ppCpa'
import { buildReport } from '../src/lib/exportReport'

const rows = [
  { campaign_name: 'PP-22.06.2026', ad_name: 'PP-COLD-NOWE-WIDEO [22.06.2026]', spend: 243.41 },
  { campaign_name: 'PP-22.06.2026', ad_name: 'PP-VID<2> [22.06.2026]', spend: 129.37 },
  { campaign_name: 'PP-22.06.2026', ad_name: 'PP-OFERTA-WIDEO', spend: 74.86 },
  { campaign_name: 'COGNI | ADV+ | SALES | PL | EVERGREEN', ad_name: 'S01 | STATIC | COLD | ZAKRESLACZ', spend: 152.34 },
  { campaign_name: '3T-TRIPWIRE', ad_name: '3T jezyki', spend: 50 },
]

describe('CPA PP', () => {
  it('counts only the PP campaigns: no Cogni, no language campaigns', () => {
    expect(ppSpendOf(rows)).toBeCloseTo(447.64, 2)
  })
  it('PP spend ÷ PP orders; no PP orders → none', () => {
    expect(cpaPpOf(rows, 6).cpa).toBeCloseTo(74.61, 2)
    expect(cpaPpOf(rows, 0).cpa).toBeNull()
    expect(cpaPpOf(null, 6)).toEqual({ spend: null, cpa: null })
  })
  it('the report shows CPA PP beside the blended one and says the thresholds judge it', () => {
    const r = buildReport({
      range: 'today', from: '2026-11-30', to: '2026-11-30', rangeSub: '', buildHash: 'x', generatedAt: 'x', perf: null, prevPerf: null, dailyRows: [],
      profit: null, cpa: 25.16, cpaPp: 37.7, ppSpend: 452.4, roas: null, campaignRows: [],
      goals: { pp: {} as never, revenue: {} as never, cpa: {} as never, roas: {} as never, ppOrders: 12, ppTarget: 18, revenueTarget: 1 },
    } as never)
    expect(r).toContain('| real CPA (blended) | 25.16 PLN |')
    expect(r).toContain('| CPA PP (wydatek PP ÷ zam. PP) | 37.70 PLN (452.40 PLN ÷ 12 zam. PP) | progi CPA odnoszą się do tej wartości |')
    expect(r).toContain('CPA PP = wydatek kampanii PP ÷ zamówienia PP')
  })
})
