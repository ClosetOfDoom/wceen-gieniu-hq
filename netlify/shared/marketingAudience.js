// marketingAudience.js — the ONE recipient filter of every production marketing mail (Cogni, webinars, Stanley's manual
// sends, retries, queues). Filip 2026-12-02: a concrete address qualifies only with a current, unambiguous
// subscriptionStatus SUBSCRIBED and no deliverability block. No data, UNKNOWN or conflicting data → skipped.
// Policy: MARKETING_POLICY (VALID, INACTIVE, NOT_SET) for EVERY production stream — Cogni, webinars, WSZTP offers,
// Stanley (Filip 2026-12-02: "the most important offers — Cogni, WSZTP, webinars — always go to as many addresses as
// possible"). STRICT_POLICY (VALID only) stays for callers that ask for it. BOUNCED / SPAM_COMPLAINT never pass.
// A label, a purchase or the contact merely existing never replaces the subscription status; consents are never changed
// here to make a contact pass.
//
// Deliverability: BOUNCED and SPAM_COMPLAINT are blocks; NOT_SET = not mailed yet; INACTIVE is Wix's own
// deliverability flag for an address that got ≥5 campaigns and opened / clicked none of them — Wix "strongly advises
// removing" these before a campaign (Help Center, Email Marketing contact statuses). It is NOT an unsubscribe and not
// the label KLIENT-NIEAKTYWNY: those contacts stay subscribed and ARE mailed (Filip 2026-12-02); statuses never change here.
//
// Why a module of its own (2026-12-02): on 1.12 a one-off send went to 6198 contacts incl. 617/630 NOT_SET (no
// marketing consent) and ~3000 SUBSCRIBED+INACTIVE through a path that skipped the webinar guard; the Wix account was
// suspended the next day. Now the Wix client itself refuses to publish to any contact list that this module did not
// build (assertSendable in webinarMailWix.publishCampaign), so no path — automat, Stanley, a retry or a script that
// uses the client — can send to a list that did not pass this filter.

import { WEBINAR_MAIL_CONFIG } from './webinarMailConfig.js'

/** VALID only — kept for callers that ask for it explicitly. */
export const STRICT_POLICY = Object.freeze({ deliverability: Object.freeze(['VALID']) })
/** Every production marketing send: the whole subscribed base minus bounces and spam complaints (Filip 2026-12-02). */
export const MARKETING_POLICY = Object.freeze({ deliverability: Object.freeze(['VALID', 'INACTIVE', 'NOT_SET']) })
const BLOCKED = new Set(['BOUNCED', 'SPAM_COMPLAINT'])

/** Why a contact does / does not qualify. → { ok: true } | { ok: false, reason } */
export function marketingEligibility(contact, policy = MARKETING_POLICY) {
  const pe = contact?.primaryEmail ?? {}
  const email = String(pe.email ?? '').trim()
  if (!contact?.id) return { ok: false, reason: 'NO_CONTACT_ID' }
  if (!email || !email.includes('@')) return { ok: false, reason: 'NO_EMAIL' }
  if (pe.subscriptionStatus !== 'SUBSCRIBED') return { ok: false, reason: `SUBSCRIPTION_${pe.subscriptionStatus ?? 'NO_DATA'}` }
  // NOT_SET is accepted ONLY as an explicit deliverability value next to subscriptionStatus SUBSCRIBED (checked above);
  // a missing deliverability field is "no data" → skipped. NOT_SET as the SUBSCRIPTION status is always out (above).
  const del = pe.deliverabilityStatus
  if (del === undefined || del === null || del === '') return { ok: false, reason: 'DELIVERABILITY_NO_DATA' }
  // A bounce or a spam complaint is out under every policy.
  if (BLOCKED.has(del) || !policy.deliverability.includes(del)) return { ok: false, reason: `DELIVERABILITY_${del}` }
  // The primary e-mail in the contact's own e-mail list must be the same address (otherwise the data contradict).
  const items = contact.info?.emails?.items
  if (Array.isArray(items) && items.length) {
    const primary = items.find((i) => i.primary) ?? null
    if (primary && String(primary.email ?? '').trim().toLowerCase() !== email.toLowerCase()) return { ok: false, reason: 'CONFLICTING_PRIMARY_EMAIL' }
  }
  return { ok: true }
}

const PROOFS = new WeakMap() // proof → Set of eligible contact ids
const SENDABLE = new WeakSet() // audiences built by audienceFrom / testAudienceFor

/**
 * Screens contacts. The same address on several contacts must qualify on ALL of them (one unsubscribed or bounced copy
 * = conflicting data → every copy is skipped). → { eligible: contact[], skipped: { reason: n }, proof }
 * `proof` is opaque: audienceFrom(proof, ids) accepts only ids that passed here.
 */
export function screenContacts(contacts, policy = MARKETING_POLICY) {
  const verdict = new Map()
  const byEmail = new Map()
  for (const c of contacts ?? []) {
    const v = marketingEligibility(c, policy)
    verdict.set(c, v)
    const e = String(c?.primaryEmail?.email ?? '').trim().toLowerCase()
    if (e) byEmail.set(e, [...(byEmail.get(e) ?? []), c])
  }
  for (const list of byEmail.values()) {
    if (list.length > 1 && list.some((c) => !verdict.get(c).ok)) for (const c of list) if (verdict.get(c).ok) verdict.set(c, { ok: false, reason: 'CONFLICTING_DUPLICATE_ADDRESS' })
  }
  // One mail per ADDRESS: when several qualifying contacts share an address (2026-12-02: 18 such addresses), only one
  // gets it — the one with the most labels (it carries the profile: Pro, account…), then the smallest id.
  for (const list of byEmail.values()) {
    const ok = list.filter((c) => verdict.get(c).ok)
    if (ok.length < 2) continue
    const labels = (c) => (c.info?.labelKeys?.items ?? []).length
    const keep = [...ok].sort((a, b) => labels(b) - labels(a) || String(a.id).localeCompare(String(b.id)))[0]
    for (const c of ok) if (c !== keep) verdict.set(c, { ok: false, reason: 'DUPLICATE_ADDRESS' })
  }
  const eligible = []
  const skipped = {}
  const seen = new Set()
  for (const [c, v] of verdict) {
    if (!v.ok) { skipped[v.reason] = (skipped[v.reason] ?? 0) + 1; continue }
    if (seen.has(c.id)) { skipped.DUPLICATE_CONTACT = (skipped.DUPLICATE_CONTACT ?? 0) + 1; continue }
    seen.add(c.id)
    eligible.push(c)
  }
  const proof = Object.freeze({ eligibleCount: eligible.length })
  PROOFS.set(proof, seen)
  return { eligible, skipped, proof }
}

/** A production audience { contactIds } — every id must have passed screenContacts (the given proof). */
export function audienceFrom(proof, ids) {
  const ok = PROOFS.get(proof)
  if (!ok) throw new Error('FILTR ODBIORCÓW: lista nie przeszła wspólnego filtra (brak dowodu)')
  const list = [...(ids ?? [])]
  if (!list.length) throw new Error('FILTR ODBIORCÓW: brak odbiorców')
  if (new Set(list).size !== list.length) throw new Error('FILTR ODBIORCÓW: powtórzony kontakt')
  const bad = list.filter((id) => !ok.has(id))
  if (bad.length) throw new Error(`FILTR ODBIORCÓW: ${bad.length} kontakt(ów) spoza wspólnego filtra (SUBSCRIBED, bez odbić i spamu)`)
  const audience = Object.freeze({ contactIds: Object.freeze(list) })
  SENDABLE.add(audience)
  return audience
}

/** The only non-production audience: exactly the configured test contact (Filip's test inbox). */
export function testAudienceFor(contactId, config = WEBINAR_MAIL_CONFIG) {
  if (!config?.testContactId || contactId !== config.testContactId) throw new Error('FILTR ODBIORCÓW: test tylko na skonfigurowany kontakt testowy')
  const audience = Object.freeze({ contactIds: Object.freeze([contactId]) })
  SENDABLE.add(audience)
  return audience
}

/** Hard stop in the Wix client: publishing is possible only to an audience built above. */
export function assertSendable(audience) {
  if (!SENDABLE.has(audience)) throw new Error('FILTR ODBIORCÓW: publikacja odrzucona — lista odbiorców nie pochodzi ze wspólnego filtra (SUBSCRIBED, bez odbić i spamu)')
  return true
}
