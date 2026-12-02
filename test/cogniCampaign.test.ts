// The Cogni campaign engine on the real package (cogni-campaign/package.json.gz) with synthetic contacts and fakes.
import { describe, expect, it, vi } from 'vitest'
import { loadCogniPackage, makeRouter, buildSlots, dueSlots, planSlot, executeSlot, normalizeContact } from '../netlify/shared/cogniCampaign.js'
import { COGNI_CONFIG, effectiveSendAt } from '../netlify/shared/cogniConfig.js'

const pkg = await loadCogniPackage()
const router = makeRouter(pkg)
const slots = buildSlots(pkg)
const slot = (id: string) => slots.find((s) => s.logical_id === id)!
let n = 0
const contact = (labels: string[], over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  info: { labelKeys: { items: labels } },
  primaryEmail: { email: `c${n}@example.test`, subscriptionStatus: 'SUBSCRIBED', deliverabilityStatus: 'VALID', ...over },
})
const HOT = 'custom.pp-hot'
const KONTO = 'custom.cogni-konto-hU5ux'
const GRANT = 'custom.cogni-grant-DXkVE'

describe('the package', () => {
  it('109 slots 3.12.2026–30.06.2027, 1380 active variants in the package + 22 durable supplements (11 sale slots × ogolny, nieaktywny), archive never loaded', () => {
    expect(slots).toHaveLength(109)
    expect(slots.reduce((k, s) => k + Object.keys(s.byProfile).length, 0)).toBe(1380 + 22)
    expect(slots[0].logical_id).toBe('C90_20261203_kickoff')
    expect(slots.at(-1)!.send_at.slice(0, 10)).toBe('2027-06-30')
    expect(slots.some((s) => Object.values(s.byProfile).some((m: { status?: string }) => m.status === 'SUPERSEDED_DO_NOT_SEND'))).toBe(false)
  })
  it('Filip 2026-12-02: Mon / Wed 19:15 → 19:00 (DST-aware offsets kept); Fri 19:15, Sun 10:00 and the 3.12 start stay', () => {
    expect(effectiveSendAt('2026-12-07T19:15:00+01:00')).toBe('2026-12-07T19:00:00+01:00') // Monday
    expect(effectiveSendAt('2027-04-07T19:15:00+02:00')).toBe('2027-04-07T19:00:00+02:00') // Wednesday, summer time
    expect(effectiveSendAt('2026-12-03T19:15:00+01:00')).toBe('2026-12-03T19:15:00+01:00') // the start, Thursday
    expect(effectiveSendAt('2027-03-05T19:15:00+01:00')).toBe('2027-03-05T19:15:00+01:00') // Friday
    expect(effectiveSendAt('2026-12-06T10:00:00+01:00')).toBe('2026-12-06T10:00:00+01:00') // Sunday
    const monWed = slots.filter((s) => ['Mon', 'Wed'].includes(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', weekday: 'short' }).format(new Date(s.effective))))
    expect(monWed.length).toBeGreaterThan(40)
    expect(monWed.every((s) => /T19:00:00/.test(s.effective))).toBe(true)
  })
  it('due = 32–60 minutes before the effective time, past slots never', () => {
    const k = slot('C90_20261203_kickoff')
    expect(dueSlots(slots, new Date(Date.parse(k.effective) - 45 * 60000)).map((s) => s.logical_id)).toEqual(['C90_20261203_kickoff'])
    expect(dueSlots(slots, new Date(Date.parse(k.effective) - 20 * 60000))).toEqual([])
    expect(dueSlots(slots, new Date(Date.parse(k.effective) - 3 * 3600000))).toEqual([])
  })
})

describe('the plan of a slot', () => {
  it('one variant per contact by fresh profile; grant, unsubscribed, bounced and spam are out', () => {
    const cs = [contact([HOT]), contact([KONTO, HOT]), contact([HOT, GRANT]), contact([HOT], { subscriptionStatus: 'UNSUBSCRIBED' }), contact([HOT], { deliverabilityStatus: 'BOUNCED' }), contact([HOT], { deliverabilityStatus: 'SPAM_COMPLAINT' })]
    const p = planSlot({ pkg, router, slot: slot('C90_20261203_kickoff'), contacts: cs })
    expect(p.groups.map((g) => [g.profile_id, g.contactIds.length]).sort()).toEqual([['hot', 1], ['konto_bez_pro', 1]])
    expect(p.skipped).toMatchObject({ STAFF_GRANT_EXCLUDED: 1, SUBSCRIPTION_UNSUBSCRIBED: 1, DELIVERABILITY_BOUNCED: 1, DELIVERABILITY_SPAM_COMPLAINT: 1 }) // the shared filter skips them before the router
    const g = p.groups[0]
    expect(g.from_name).toBe('Cogniś z Cogni')
    expect(g.html).toMatch(/<html/i)
  })
  it('frequency limits are OFF by default (correction 2026-12-02); when enforced, 12 h and 6-in-7 still work', () => {
    const E = { ...COGNI_CONFIG, limits: { ...COGNI_CONFIG.limits, enforce: true } }
    const c = contact([HOT])
    const s = slot('C90_20261206_general') // Sunday 6.12 10:00
    const near = [{ at: '2026-12-06T08:00:00.000Z', audience: 'subscribed_valid' }] // 09:00 same morning
    expect(planSlot({ pkg, router, slot: s, contacts: [c], webinarSends: near, config: E }).skipped).toMatchObject({ MIN_12_HOURS: 1 })
    expect(planSlot({ pkg, router, slot: s, contacts: [c], webinarSends: near }).groups).toHaveLength(1) // default: not blocked
    const inactive = contact([HOT], { deliverabilityStatus: 'INACTIVE' }) // in the audience of Cogni AND the webinars (2026-12-02)
    expect(planSlot({ pkg, router, slot: s, contacts: [inactive], webinarSends: near }).groups).toHaveLength(1)
    expect(planSlot({ pkg, router, slot: s, contacts: [inactive], webinarSends: near, config: E }).skipped).toMatchObject({ MIN_12_HOURS: 1 })
    const ledgerRows = ['2026-12-01T18:15:00Z', '2026-12-02T18:15:00Z', '2026-12-03T18:15:00Z', '2026-12-04T18:15:00Z'].map((at, i) => ({ identity: c.id, logical_id: `X${i}`, campaign_id: `X${i}`, stream: 'webinar', at, status: 'accepted' }))
    const webinar = [{ at: '2026-12-01T06:00:00.000Z', audience: 'subscribed_valid' }, { at: '2026-12-03T06:00:00.000Z', audience: 'subscribed_valid' }]
    expect(planSlot({ pkg, router, slot: s, contacts: [c], ledgerRows, webinarSends: webinar, config: E }).skipped).toMatchObject({ SIX_IN_SEVEN_LOCAL_DATES: 1 })
    expect(planSlot({ pkg, router, slot: s, contacts: [c], ledgerRows: ledgerRows.slice(0, 3), webinarSends: webinar, config: E }).groups).toHaveLength(1)
  })
  it('a contact already in the ledger for this logical message is not sent again', () => {
    const c = contact([HOT])
    const s = slot('C90_20261203_kickoff')
    const p = planSlot({ pkg, router, slot: s, contacts: [c], ledgerRows: [{ identity: c.id, logical_id: s.logical_id, campaign_id: 'x', stream: 'cogni', at: '2026-12-03T18:15:00Z', status: 'accepted' }] })
    expect(p.groups).toEqual([])
  })
  it('normalizes Wix contacts: labels, statuses; INACTIVE is not a suppression', () => {
    const c = normalizeContact(contact([HOT], { deliverabilityStatus: 'INACTIVE' }) as never)
    expect(c).toMatchObject({ emailMarketingStatus: 'SUBSCRIBED', labels: [HOT], suppressed: false, billing: { verified: false } })
  })
})

describe('publishing a slot', () => {
  const fakeLedger = () => {
    const rows = new Map<string, { status: string }>()
    const claimed = new Set<string>()
    return {
      rows,
      claimSlot: vi.fn(async (k: string) => { if (claimed.has(k)) return false; claimed.add(k); return true }),
      finishSlot: vi.fn(async () => {}),
      reserve: vi.fn(async (rs: Array<{ identity: string; logical_id: string }>) => rs.filter((r) => { const k = `${r.identity}|${r.logical_id}`; if (rows.has(k)) return false; rows.set(k, { status: 'in_flight' }); return true }).map((r) => r.identity)),
      mark: vi.fn(async () => {}),
      rowsSince: vi.fn(async () => []),
    }
  }
  const fakeWix = (failPublish = false) => {
    let name = 'Filip Dąbrowski'
    return {
      getSenderName: vi.fn(async () => name),
      getSenderDetails: vi.fn(async () => ({ fromName: name, fromEmail: 'x@wceen.com' })),
      setSenderName: vi.fn(async (n: string) => { name = n }),
      createCampaign: vi.fn(async () => `camp-${Math.random().toString(36).slice(2, 7)}`),
      publishCampaign: vi.fn(async () => { if (failPublish) throw new Error('HTTP 502') }),
      getCampaign: vi.fn(async () => ({ visibilityStatus: 'PUBLISHED', distributionStatus: 'SCHEDULED' })),
    }
  }
  it('claims the slot once, one campaign per variant to exactly its contacts, sender of the slot LEFT SET (Wix reads it at send time)', async () => {
    const plan = planSlot({ pkg, router, slot: slot('C90_20261203_kickoff'), contacts: [contact([HOT]), contact([HOT]), contact([KONTO])] })
    const ledger = fakeLedger(); const wix = fakeWix()
    const r = await executeSlot({ plan, deps: { wix: wix as never, ledger: ledger as never } })
    expect(r.status).toBe('published')
    expect(wix.publishCampaign).toHaveBeenCalledTimes(2)
    expect(wix.publishCampaign.mock.calls.map((c) => (c[1] as { audience: { contactIds: string[] } }).audience.contactIds.length).sort()).toEqual([1, 2])
    expect(wix.setSenderName.mock.calls.map((c) => c[0])).toContain('Cogniś z Cogni')
    expect(await wix.getSenderName()).toBe('Cogniś z Cogni')
    expect((await executeSlot({ plan, deps: { wix: wix as never, ledger: ledger as never } })).status).toBe('skipped') // claimed already
  })
  it('an uncertain publish is checked on Wix before deciding (here: Wix has it → accepted, no resend)', async () => {
    const plan = planSlot({ pkg, router, slot: slot('C90_20261203_kickoff'), contacts: [contact([HOT])] })
    const ledger = fakeLedger(); const wix = fakeWix(true)
    const r = await executeSlot({ plan, deps: { wix: wix as never, ledger: ledger as never } })
    expect(wix.getCampaign).toHaveBeenCalled()
    expect(r.results![0].status).toBe('accepted')
  })
})

describe('sender name lock (Wix takes the name at SEND time — proven 2026-12-02)', async () => {
  const { ensureSenderName } = await import('../netlify/shared/webinarMail.js')
  const wixWith = (name: string, campaigns: Array<{ distributionStatus: string }>) => {
    let n = name
    return { getSenderName: vi.fn(async () => n), setSenderName: vi.fn(async (x: string) => { n = x }), listRecentCampaigns: vi.fn(async () => campaigns) }
  }
  it('does not change the name while another campaign is SCHEDULED (it would go out under the new name)', async () => {
    const w = wixWith('Filip Dąbrowski', [{ distributionStatus: 'SCHEDULED' }])
    const r = await ensureSenderName(w as never, 'Cogniś z Cogni')
    expect(r).toMatchObject({ ok: false, locked: true })
    expect(w.setSenderName).not.toHaveBeenCalled()
  })
  it('changes it when nothing is pending; the same name is always fine', async () => {
    const w = wixWith('Filip Dąbrowski', [{ distributionStatus: 'DISTRIBUTED' }])
    expect(await ensureSenderName(w as never, 'Cogniś z Cogni')).toMatchObject({ ok: true })
    const same = wixWith('Cogniś z Cogni', [{ distributionStatus: 'SCHEDULED' }])
    expect(await ensureSenderName(same as never, 'Cogniś z Cogni')).toMatchObject({ ok: true })
  })
})
