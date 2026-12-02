// CPA PP — what one Pakiet Pamięciowy order costs in PP ads: spend of the PP campaigns ÷ PP orders.
//
// Filip 2026-12-02: the blended CPA divides ALL blended spend by ALL orders, language products included (Pakiet
// Językowy 3T, Językozak AI) although no language campaign runs — 25,16 zł against 37,7 zł for PP alone. The CPA
// thresholds (<40 target, >50 alarm, >60 do not scale) are PP thresholds, so they judge THIS value; blended stays
// beside it. PP campaigns = the PP / memory scope of the same classifier the KAMPANIE META section uses
// (classifyCampaignScope over ad + campaign name), Cogni and other excluded scopes never count.

import { classifyCampaignScope } from './campaignDiagnosis'
import { adScopeOf, isExcludedFromWixBlended } from './adSpend'

export interface AdSpendRow { campaign_name?: string | null; ad_name?: string | null; spend?: number | string | null }

/** Spend of the PP (memory funnel) campaigns in these rows. */
export function ppSpendOf(rows: readonly AdSpendRow[]): number {
  let total = 0
  for (const r of rows) {
    if (isExcludedFromWixBlended(adScopeOf(r.campaign_name ?? null, r.ad_name ?? null))) continue
    if (classifyCampaignScope(`${r.ad_name ?? ''} ${r.campaign_name ?? ''}`) !== 'JSU') continue
    total += Number(r.spend) || 0
  }
  return total
}

/** CPA PP = PP spend ÷ PP orders; null when either is unknown or there are no PP orders. */
export function cpaPpOf(rows: readonly AdSpendRow[] | null | undefined, ppOrders: number | null | undefined): { spend: number | null; cpa: number | null } {
  if (!rows) return { spend: null, cpa: null }
  const spend = ppSpendOf(rows)
  return { spend, cpa: ppOrders != null && ppOrders > 0 ? spend / ppOrders : null }
}
