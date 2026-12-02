// The ONE recipient filter of every production marketing mail (Filip 2026-12-02). Regression of 1.12: a send to 6198
// contacts incl. NOT_SET (no consent) and SUBSCRIBED + INACTIVE went past the webinar guard; the Wix account was
// suspended the next day. Now only SUBSCRIBED without a bounce / spam complaint passes, and the Wix client refuses any other list.
import { describe, expect, it, vi } from 'vitest'
import { marketingEligibility, screenContacts, audienceFrom, testAudienceFor, assertSendable, STRICT_POLICY } from '../netlify/shared/marketingAudience.js'
import { createWixClient } from '../netlify/shared/webinarMailWix.js'
import { resolveProductionAudience, testAudience } from '../netlify/shared/webinarMail.js'
import { WEBINAR_MAIL_CONFIG } from '../netlify/shared/webinarMailConfig.js'
import { loadCogniPackage, makeRouter, buildSlots, planSlot, executeSlot, stripInternalComments } from '../netlify/shared/cogniCampaign.js'

let n = 0
const c = (sub: string | undefined, del: string | undefined, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  info: { labelKeys: { items: ['custom.pp-hot'] } },
  primaryEmail: { email: `m${n}@example.test`, subscriptionStatus: sub, deliverabilityStatus: del },
  ...over,
})

describe('who qualifies', () => {
  it('the whole subscribed base (VALID, INACTIVE, NOT_SET); no consent, unsubscribed, bounced, spam, no data → skipped', () => {
    expect(marketingEligibility(c('SUBSCRIBED', 'VALID'))).toEqual({ ok: true })
    expect(marketingEligibility(c('NOT_SET', 'VALID'))).toEqual({ ok: false, reason: 'SUBSCRIPTION_NOT_SET' }) // the 617/630 of 1.12
    expect(marketingEligibility(c('SUBSCRIBED', 'INACTIVE'))).toEqual({ ok: true }) // Filip 2026-12-02: subscribed → mailed
    expect(marketingEligibility(c('SUBSCRIBED', 'INACTIVE'), STRICT_POLICY)).toEqual({ ok: false, reason: 'DELIVERABILITY_INACTIVE' })
    expect(marketingEligibility(c('UNSUBSCRIBED', 'VALID')).ok).toBe(false)
    expect(marketingEligibility(c('PENDING', 'VALID')).ok).toBe(false)
    expect(marketingEligibility(c('SUBSCRIBED', 'BOUNCED')).ok).toBe(false)
    expect(marketingEligibility(c('SUBSCRIBED', 'SPAM_COMPLAINT')).ok).toBe(false)
    expect(marketingEligibility(c('SUBSCRIBED', 'NOT_SET'))).toEqual({ ok: true })
    expect(marketingEligibility(c('SUBSCRIBED', 'NOT_SET'), STRICT_POLICY)).toEqual({ ok: false, reason: 'DELIVERABILITY_NOT_SET' })
    expect(marketingEligibility(c(undefined, undefined))).toEqual({ ok: false, reason: 'SUBSCRIPTION_NO_DATA' })
    expect(marketingEligibility({ id: 'x', primaryEmail: { subscriptionStatus: 'SUBSCRIBED', deliverabilityStatus: 'VALID' } })).toEqual({ ok: false, reason: 'NO_EMAIL' })
  })
  it('a label or a purchase never replaces the status (customer labels on a NOT_SET contact)', () => {
    const buyer = c('NOT_SET', 'VALID', { info: { labelKeys: { items: ['custom.klienci', 'custom.pp-nabywcy'] } } })
    expect(marketingEligibility(buyer).ok).toBe(false)
  })
  it('conflicting data: the same address unsubscribed on another contact → both skipped; primary e-mail mismatch → skipped', () => {
    const a = c('SUBSCRIBED', 'VALID')
    const b = c('UNSUBSCRIBED', 'VALID', { primaryEmail: { email: a.primaryEmail.email.toUpperCase(), subscriptionStatus: 'UNSUBSCRIBED', deliverabilityStatus: 'VALID' } })
    const r = screenContacts([a, b])
    expect(r.eligible).toEqual([])
    expect(r.skipped).toMatchObject({ CONFLICTING_DUPLICATE_ADDRESS: 1, SUBSCRIPTION_UNSUBSCRIBED: 1 })
    const m = c('SUBSCRIBED', 'VALID', { info: { emails: { items: [{ email: 'other@example.test', primary: true }] } } })
    expect(marketingEligibility(m)).toEqual({ ok: false, reason: 'CONFLICTING_PRIMARY_EMAIL' })
  })
})

describe('only a filtered list can be published', () => {
  it('audienceFrom refuses an id that did not pass, and a list without proof', () => {
    const ok = c('SUBSCRIBED', 'VALID'); const no = c('NOT_SET', 'VALID')
    const { proof } = screenContacts([ok, no])
    expect(() => audienceFrom(proof, [ok.id, no.id])).toThrow(/FILTR ODBIORCÓW/)
    expect(() => audienceFrom({}, [ok.id])).toThrow(/brak dowodu/)
    expect(assertSendable(audienceFrom(proof, [ok.id]))).toBe(true)
  })
  it('the Wix client itself refuses a hand-made contact list (the 1.12 path) before any request', async () => {
    const fetchImpl = vi.fn()
    const wix = createWixClient({ apiKey: 'k', siteId: 's', fetchImpl: fetchImpl as never })
    await expect(wix.publishCampaign('c1', { subject: 's', sendAt: '2026-12-03T06:00:00Z', audience: { contactIds: ['00000000-0000-4000-8000-000000000001'] } })).rejects.toThrow(/FILTR ODBIORCÓW/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('a test goes only to the configured test contact', () => {
    expect(assertSendable(testAudience(WEBINAR_MAIL_CONFIG))).toBe(true)
    expect(() => testAudienceFor('00000000-0000-4000-8000-000000000999')).toThrow(/kontakt testowy/)
  })
  it('webinar automat / Stanley: the production audience comes from the filter (fails closed on a bad contact)', async () => {
    const good = [c('SUBSCRIBED', 'VALID'), c('SUBSCRIBED', 'VALID')]
    const { proof } = screenContacts(good)
    const r = await resolveProductionAudience({ listEmailSubscriberIds: async () => ({ ids: good.map((x) => x.id), total: 2, proof }) } as never)
    expect(assertSendable(r.audience)).toBe(true)
    await expect(resolveProductionAudience({ listEmailSubscriberIds: async () => ({ ids: [...good.map((x) => x.id), c('NOT_SET', 'VALID').id], total: 3, proof }) } as never)).rejects.toThrow(/FILTR ODBIORCÓW/)
  })
  it('Cogni (its policy): subscribed INACTIVE / never-mailed are in; no consent, bounce, spam out; the list passes the Wix guard', async () => {
    const pkg = await loadCogniPackage()
    const router = makeRouter(pkg)
    const slot = buildSlots(pkg).find((s) => s.logical_id === 'C90_20261203_kickoff')!
    const contacts = [c('SUBSCRIBED', 'VALID'), c('NOT_SET', 'VALID'), c('SUBSCRIBED', 'INACTIVE'), c('SUBSCRIBED', 'NOT_SET'), c('SUBSCRIBED', 'BOUNCED'), c('SUBSCRIBED', 'SPAM_COMPLAINT'), c('UNSUBSCRIBED', 'VALID')]
    const plan = planSlot({ pkg, router, slot, contacts })
    expect(plan.groups.flatMap((g: { contactIds: string[] }) => g.contactIds).sort()).toEqual([contacts[0].id, contacts[2].id, contacts[3].id].sort())
    expect(plan.skipped).toMatchObject({ SUBSCRIPTION_NOT_SET: 1, DELIVERABILITY_BOUNCED: 1, DELIVERABILITY_SPAM_COMPLAINT: 1, SUBSCRIPTION_UNSUBSCRIBED: 1 })
    const published: unknown[] = []
    const wix = {
      getSenderName: async () => 'Cogniś z Cogni', getSenderDetails: async () => ({ fromName: 'Cogniś z Cogni' }), setSenderName: async () => {}, listRecentCampaigns: async () => [],
      createCampaign: async () => 'camp-1', publishCampaign: async (_id: string, o: { audience: unknown }) => { assertSendable(o.audience); published.push(o.audience) }, getCampaign: async () => null,
    }
    const rows = new Set<string>()
    const ledger = { claimSlot: async () => true, finishSlot: async () => {}, mark: async () => {}, reserve: async (rs: Array<{ identity: string }>) => rs.filter((r) => !rows.has(r.identity) && rows.add(r.identity)).map((r) => r.identity) }
    const r = await executeSlot({ plan, deps: { wix: wix as never, ledger: ledger as never } })
    expect(r.status).toBe('published')
    expect(published).toHaveLength(1)
  })
})

describe('no internal metadata reaches the inbox (test 2026-12-02)', () => {
  it('COGNI_AGENT_META and plain comments are removed; Outlook conditional comments stay', () => {
    const h = '<head><!-- COGNI_AGENT_META {"goal":"x"} -->\n<!--[if mso]><xml>a</xml><![endif]--></head><td><!-- WIX: note --></td><!--[if !mso]><!--><a href="u">b</a><!--<![endif]-->'
    const out = stripInternalComments(h)
    expect(out).not.toMatch(/COGNI_AGENT_META|WIX: note/)
    expect(out).toContain('<!--[if mso]><xml>a</xml><![endif]-->')
    expect(out).toContain('<!--[if !mso]><!--><a href="u">b</a><!--<![endif]-->')
  })
  it('every planned group of every slot is free of internal comments', async () => {
    const pkg = await loadCogniPackage()
    const router = makeRouter(pkg)
    const slots = buildSlots(pkg).slice(0, 12)
    for (const slot of slots) {
      const contacts = Object.keys(slot.byProfile).map(() => c('SUBSCRIBED', 'VALID'))
      for (const g of planSlot({ pkg, router, slot, contacts }).groups) expect(g.html).not.toMatch(/COGNI_AGENT_META|<!--\s*WIX:/)
    }
  })
})

describe('the Wix client strips internal comments on every path (events, webinars, Stanley)', () => {
  it('STANLEY_META and COGNI_AGENT_META never reach Wix; conditional comments do', async () => {
    const bodies: string[] = []
    const fetchImpl = vi.fn(async (_u: string, init: RequestInit) => { bodies.push(String(init.body)); return new Response(JSON.stringify({ campaign: { campaignId: 'c1' } }), { status: 200 }) })
    const wix = createWixClient({ apiKey: 'k', siteId: 's', fetchImpl: fetchImpl as never })
    await wix.createCampaign({ subject: 's', html: '<!-- STANLEY_META {"a":1} --><!-- STANLEY: zachowaj --><!-- COGNI_AGENT_META {} --><!--[if mso]><v:roundrect>x</v:roundrect><![endif]--><!--[if !mso]><!--><a href="u">b</a><!--<![endif]-->' })
    const sent = JSON.parse(JSON.parse(bodies[0]).composer.composerDataJson).html
    expect(sent).not.toMatch(/_META|STANLEY:/)
    expect(sent).toBe('<!--[if mso]><v:roundrect>x</v:roundrect><![endif]--><!--[if !mso]><!--><a href="u">b</a><!--<![endif]-->')
  })
  it('a marker outside a comment fails closed (no campaign is created)', async () => {
    const fetchImpl = vi.fn()
    const wix = createWixClient({ apiKey: 'k', siteId: 's', fetchImpl: fetchImpl as never })
    await expect(wix.createCampaign({ subject: 's', html: '<p>STANLEY_META leaked</p>' })).rejects.toThrow(/wewnętrzny znacznik/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('one mail per address', () => {
  it('two qualifying contacts with the same address → one recipient, the one with more labels', () => {
    const a = c('SUBSCRIBED', 'VALID')
    const b = c('SUBSCRIBED', 'VALID', { info: { labelKeys: { items: ['custom.pp-hot', 'custom.cogni-pro-roczny-4EFEB'] } } })
    b.primaryEmail.email = a.primaryEmail.email.toUpperCase()
    const r = screenContacts([a, b])
    expect(r.eligible.map((x) => x.id)).toEqual([b.id])
    expect(r.skipped).toEqual({ DUPLICATE_ADDRESS: 1 })
  })
})
