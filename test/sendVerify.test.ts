// Durable send checks (Filip 2026-12-02): recorded, retried while transient, alarmed when failed / unresolved.
import { describe, expect, it } from 'vitest'
import { createECDH, createHmac, createDecipheriv, randomBytes } from 'node:crypto'
import { collectExpectations, classify, verifySends, listChecks, VERIFY_CONFIG } from '../netlify/shared/sendVerify.js'
import { encryptPayload } from '../netlify/shared/stanleyPush.js'
import { evaluateRecipients } from '../netlify/shared/webinarMail.js'
import { marketingEligibility } from '../netlify/shared/marketingAudience.js'

const SEND = '2026-12-03T18:15:00.000Z'
const at = (min: number) => new Date(Date.parse(SEND) + min * 60000)
const exp = { campaignId: 'c1', stream: 'cogni', label: 'cogni K hot', sendAt: SEND, expected: 1000, slot: 'K' }
const camp = (distributionStatus: string, visibilityStatus = 'PUBLISHED') => ({ campaignId: 'c1', distributionStatus, visibilityStatus })
const st = (delivered: number, bounced = 0, notSent = 0, complained = 0) => ({ delivered, bounced, notSent, complained, opened: 0, clicked: 0 })

const memStore = () => {
  const m = new Map<string, unknown>()
  return { m, get: async (k: string) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null), set: async (k: string, v: unknown) => { m.set(k, JSON.parse(JSON.stringify(v))) }, list: async (p: string) => [...m.keys()].filter((k) => k.startsWith(p)) }
}

describe('collectExpectations', () => {
  it('takes production webinar sends and every Cogni result with a Wix campaign; no tests, dry runs or old sends', () => {
    const now = at(30)
    const webinarLog = [
      { status: 'scheduled', campaignId: 'w1', sendAt: SEND, date: '2026-12-03', slot: 'czwartek', recipients: 5586, sender: { ok: true } },
      { status: 'test', campaignId: 'w2', sendAt: SEND, test: true },
      { status: 'scheduled', campaignId: 'w3', sendAt: SEND, dryRun: true },
      { status: 'scheduled', campaignId: 'w4', sendAt: '2026-11-20T06:00:00Z' },
      { status: 'failed', sendAt: SEND },
    ]
    const cogniRuns = [{ slot_key: 'K', send_at: SEND, status: 'published', detail: { results: [{ key: 'hot', status: 'accepted', wixCampaignId: 'k1', recipients: 1289 }, { key: 'x', status: 'skipped' }] } }]
    expect(collectExpectations({ webinarLog, cogniRuns, now }).map((e) => [e.campaignId, e.stream, e.expected])).toEqual([['w1', 'webinar', 5586], ['k1', 'cogni', 1289]])
  })
})

describe('classify', () => {
  it('published is not sent and sent is not delivered: transient states stay open, then final', () => {
    expect(classify(exp, null, null, at(5)).state).toBe('waiting')
    expect(classify(exp, camp('SCHEDULED'), null, at(20))).toMatchObject({ state: 'scheduled', final: false, alarm: null })
    expect(classify(exp, camp('SENDING'), st(10), at(20))).toMatchObject({ state: 'sending', final: false })
    expect(classify(exp, camp('DISTRIBUTED'), st(500), at(40))).toMatchObject({ state: 'counting', final: false })
    expect(classify(exp, camp('DISTRIBUTED'), st(880, 15, 10), at(60))).toMatchObject({ state: 'delivered', final: true, alarm: null })
  })
  it('Wix unreadable → retried; after the resolve time → red "unresolved"', () => {
    expect(classify(exp, null, null, at(30))).toMatchObject({ state: 'unreadable', alarm: null })
    expect(classify(exp, null, null, at(VERIFY_CONFIG.resolveMin + 1)).alarm).toMatchObject({ severity: 'red', code: 'WYSYLKA_NIEROZSTRZYGNIETA' })
    expect(classify(exp, camp('SENDING'), st(100), at(VERIFY_CONFIG.resolveMin + 1))).toMatchObject({ state: 'unresolved', final: false })
  })
  it('a campaign back in DRAFT (account suspended) or rejected → red, final', () => {
    expect(classify(exp, camp('DRAFT', 'DRAFT'), null, at(20)).alarm).toMatchObject({ severity: 'red', code: 'WYSYLKA_AWARIA' })
    expect(classify(exp, camp('REJECTED'), null, at(20))).toMatchObject({ state: 'failed', final: true })
  })
  it('delivered with many bounces or spam complaints → informational amber', () => {
    expect(classify(exp, camp('DISTRIBUTED'), st(800, 100, 0, 1), at(60)).alarm).toMatchObject({ severity: 'amber', code: 'WYSYLKA_UWAGA' })
  })
})

describe('verifySends', () => {
  it('records every pass, retries until final, notifies each alarm once, reports the resolution', async () => {
    const store = memStore()
    const sent: Array<{ code: string; severity: string }> = []
    let state: { c: ReturnType<typeof camp> | null; s: ReturnType<typeof st> | null } = { c: camp('SENDING'), s: st(100) }
    const wix = { getCampaign: async () => state.c, campaignStats: async () => ({ c1: state.s }) }
    const deps = { wix, store, notify: async (a: { code: string; severity: string }) => { sent.push(a) }, ledgerCounts: async () => ({ duplicates: 0 }) }
    await verifySends({ expectations: [exp], deps, now: at(20) })
    await verifySends({ expectations: [exp], deps, now: at(200) })
    await verifySends({ expectations: [exp], deps, now: at(210) })
    expect(sent.map((a) => a.code)).toEqual(['WYSYLKA_NIEROZSTRZYGNIETA'])
    state = { c: camp('DISTRIBUTED'), s: st(950, 20, 5) }
    await verifySends({ expectations: [exp], deps, now: at(220) })
    expect(sent.map((a) => a.code)).toEqual(['WYSYLKA_NIEROZSTRZYGNIETA', 'WYSYLKA_ROZSTRZYGNIETA'])
    const rec = await store.get('check/c1') as { state: string; attempts: number; history: unknown[]; final: boolean }
    expect(rec).toMatchObject({ state: 'delivered', final: true, attempts: 4 })
    expect(rec.history).toHaveLength(4)
    // settled more than an hour ago → no more Wix reads
    let reads = 0
    await verifySends({ expectations: [exp], deps: { ...deps, wix: { getCampaign: async () => { reads++; return null }, campaignStats: async () => ({}) } }, now: at(300) })
    expect(reads).toBe(0)
    expect((await listChecks(store)).map((r) => r.state)).toEqual(['delivered'])
  })
  it('duplicate ledger rows of a Cogni slot → red alarm', async () => {
    const sent: string[] = []
    await verifySends({ expectations: [exp], deps: { wix: { getCampaign: async () => camp('DISTRIBUTED'), campaignStats: async () => ({ c1: st(990) }) }, store: memStore(), notify: async (a: { code: string }) => { sent.push(a.code) }, ledgerCounts: async () => ({ duplicates: 2 }) }, now: at(60) })
    expect(sent).toEqual(['WYSYLKA_DUPLIKATY'])
  })
})

describe('push with text (RFC 8291 aes128gcm)', () => {
  it('the browser side can decrypt it', () => {
    const ua = createECDH('prime256v1'); ua.generateKeys()
    const auth = randomBytes(16)
    const sub = { endpoint: 'https://push.example/x', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } }
    const msg = JSON.stringify({ title: 'ALARM: WYSYLKA_BRAK', body: 'Cogni slot did not go out' })
    const enc = encryptPayload(sub, msg)
    const salt = enc.subarray(0, 16); const idlen = enc[20]; const asPub = enc.subarray(21, 21 + idlen); const ct = enc.subarray(21 + idlen)
    const hk = (s: Buffer, ikm: Buffer, info: Buffer, n: number) => createHmac('sha256', createHmac('sha256', s).update(ikm).digest()).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, n)
    const ikm = hk(auth, ua.computeSecret(asPub), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]), 32)
    const d = createDecipheriv('aes-128-gcm', hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12))
    d.setAuthTag(ct.subarray(ct.length - 16))
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()])
    expect(plain[plain.length - 1]).toBe(2)
    expect(plain.subarray(0, -1).toString('utf8')).toBe(msg)
  })
})

describe('Filip 2026-12-02 corrections', () => {
  it('a rise of recipients over 110% is an informational warning, never a block', () => {
    const r = evaluateRecipients({ count: 9000, total: 9000, name: 'x' }, 5585)
    expect(r).toMatchObject({ id: 'ODBIORCY', ok: true, warn: true })
    expect(evaluateRecipients({ count: 0, total: 0 }, 5585).ok).toBe(false)
  })
  it('NOT_SET passes only as an explicit deliverability value of a SUBSCRIBED contact; a missing field is no data', () => {
    const c = (sub: unknown, del: unknown) => ({ id: 'x', primaryEmail: { email: 'a@example.test', subscriptionStatus: sub, deliverabilityStatus: del } })
    expect(marketingEligibility(c('SUBSCRIBED', 'NOT_SET'))).toEqual({ ok: true })
    expect(marketingEligibility(c('NOT_SET', 'VALID'))).toEqual({ ok: false, reason: 'SUBSCRIPTION_NOT_SET' })
    expect(marketingEligibility(c('NOT_SET', 'NOT_SET')).ok).toBe(false)
    expect(marketingEligibility(c('SUBSCRIBED', undefined))).toEqual({ ok: false, reason: 'DELIVERABILITY_NO_DATA' })
  })
})
