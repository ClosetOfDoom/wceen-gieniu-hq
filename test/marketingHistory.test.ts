// One history in marketing_ledger (Filip 2026-12-02): webinar sends are recorded per contact from what Wix actually
// sent and count in the Cogni limits; hand-sent Wix campaigns are recorded but not counted (pending Filip's decision).
import { describe, expect, it } from 'vitest'
import { syncWixHistory, KNOWN_WEBINAR_CAMPAIGNS } from '../netlify/shared/marketingHistory.js'
import { loadCogniPackage, makeRouter, buildSlots, planSlot } from '../netlify/shared/cogniCampaign.js'
import { COGNI_CONFIG } from '../netlify/shared/cogniConfig.js'

const NOW = new Date('2026-12-03T17:00:00Z')
const fakeLedger = () => {
  const rows: Array<Record<string, unknown>> = []
  return {
    rows,
    hasWixCampaign: async (id: string) => rows.some((r) => r.wix_campaign_id === id),
    reserve: async (rs: Array<Record<string, unknown>>) => { const got: string[] = []; for (const r of rs) if (!rows.some((x) => x.identity === r.identity && x.logical_id === r.logical_id)) { rows.push(r); got.push(String(r.identity)) } return got },
  }
}
const camp = (id: string, at: string, status = 'DISTRIBUTED') => ({ campaignId: id, emailSubject: id, distributionStatus: status, dateScheduled: at, datePublished: at })

describe('syncWixHistory', () => {
  it('records each campaign once, per contact, with the right stream; skips tests, unfinished and future sends', async () => {
    const ledger = fakeLedger()
    const wix = {
      listPublishedCampaigns: async () => [camp('web-log', '2026-12-03T06:00:00Z'), camp(KNOWN_WEBINAR_CAMPAIGNS[1], '2026-12-01T16:33:00Z'), camp('manual', '2026-11-30T19:34:00Z'), camp('test', '2026-12-02T16:06:00Z'), camp('sending', '2026-12-03T16:50:00Z', 'SENDING'), camp('future', '2026-12-03T18:15:00Z', 'SCHEDULED')],
      campaignRecipients: async (id: string) => (id === 'test' ? ['T'] : ['a', 'b', 'a']),
    }
    const r = await syncWixHistory({ wix, ledger, since: '2026-11-25T18:15:00Z', webinarCampaignIds: ['web-log'], testContactId: 'T', now: NOW })
    expect(r.recorded.map((x) => [x.id, x.stream, x.rows])).toEqual([['web-log', 'webinar', 2], [KNOWN_WEBINAR_CAMPAIGNS[1], 'webinar', 2], ['manual', 'wix_other', 2]])
    expect(r.skipped.map((x) => x.id).sort()).toEqual(['future', 'sending', 'test'])
    const again = await syncWixHistory({ wix, ledger, since: '2026-11-25T18:15:00Z', webinarCampaignIds: ['web-log'], testContactId: 'T', now: NOW })
    expect(again.recorded).toEqual([])
    expect(ledger.rows).toHaveLength(6)
  })
})

describe('the Cogni limits read the shared history', () => {
  let n = 0
  const contact = () => ({ id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, info: { labelKeys: { items: ['custom.pp-hot'] } }, primaryEmail: { email: `h${n}@example.test`, subscriptionStatus: 'SUBSCRIBED', deliverabilityStatus: 'VALID' } })
  it('with limits enforced: a webinar row counts (12 h gap), a wix_other row does not; by default nothing blocks', async () => {
    const E = { ...COGNI_CONFIG, limits: { ...COGNI_CONFIG.limits, enforce: true } }
    const pkg = await loadCogniPackage()
    const slot = buildSlots(pkg).find((s) => s.logical_id === 'C90_20261203_kickoff')!
    const router = makeRouter(pkg)
    const c = contact()
    const row = (stream: string) => ({ identity: c.id, logical_id: 'WIX_x', campaign_id: 'x', stream, at: '2026-12-03T10:00:00Z', status: 'accepted' })
    expect(planSlot({ pkg, router, slot, contacts: [c], ledgerRows: [row('webinar')], config: E }).skipped).toMatchObject({ MIN_12_HOURS: 1 })
    expect(planSlot({ pkg, router, slot, contacts: [c], ledgerRows: [row('webinar')] }).groups).toHaveLength(1)
    expect(planSlot({ pkg, router, slot, contacts: [c], ledgerRows: [row('wix_other')], config: E }).groups).toHaveLength(1)
  })
})
