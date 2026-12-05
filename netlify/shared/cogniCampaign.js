// cogniCampaign.js — the Cogni campaign engine (3.12.2026 – 30.06.2027), on the existing Wix publication API.
//
// The package (cogni-campaign/package.json.gz, from COGNI_STANLEY_CALOSC_GRUDZIEN_2026_CZERWIEC_2027.html) carries every
// mail (1380 active variants for 109 slots), the router (router_js) and the label registry. This file:
//   1. loads the package and runs its router in an isolated vm context (the router is pure: no API, no writes);
//   2. per slot, ~45 min before its EFFECTIVE send time (cogniConfig.js: Mon / Wed 19:15 → 19:00), reads every Wix
//      contact fresh (labels, subscription, deliverability), routes each one to ONE variant of the slot, applies the
//      package's own per-stream rules (via the router, on the Cogni ledger) and Filip's combined rules (12 h gap,
//      6 in 7 local dates, webinar mails counted), and groups the contacts by variant;
//   3. claims the slot once, reserves contact|logical_id in the shared ledger (in_flight), and publishes one Wix
//      campaign per variant (sender name of the slot, subject A, preheader, the chosen html / fallback_html) to exactly
//      those contactIds, sendAt = the slot time; then marks the ledger rows accepted (or checks Wix before retrying).
// Archived (SUPERSEDED_DO_NOT_SEND) records are never loaded into a slot; the router also rejects them.

import { readFile } from 'node:fs/promises'
import { audienceFrom, screenContacts } from './marketingAudience.js'
import { stripInternalComments } from './htmlSanitize.js'
import { LIMIT_STREAMS } from './marketingHistory.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import vm from 'node:vm'
import { COGNI_CONFIG, effectiveSendAt } from './cogniConfig.js'
import { unresolvedTags, ensureSenderName } from './webinarMail.js'
import { hasRelevantFutureTurnus } from './cogniLive.js'
import { applySupplements } from './cogniSupplements.js'

// ── package ─────────────────────────────────────────────────────────────────

let cachedPackage = null

export async function loadCogniPackage(config = COGNI_CONFIG) {
  if (cachedPackage) return cachedPackage
  const here = path.dirname(fileURLToPath(import.meta.url))
  let lastError = null
  for (const root of [process.cwd(), path.resolve(here, '..', '..'), process.env.LAMBDA_TASK_ROOT].filter(Boolean)) {
    let pkg
    try {
      const gz = await readFile(path.join(root, config.packageFile))
      pkg = JSON.parse(zlib.gunzipSync(gz).toString('utf8'))
    } catch (e) { lastError = e; continue }
    // Durable additions (cogni-campaign/supplements.json, separate so a package re-import keeps them). A file that is
    // present but unreadable is an error: silently sending without the additions would cut the target profiles off.
    let supplements = null
    try { supplements = JSON.parse(await readFile(path.join(root, config.supplementsFile), 'utf8')) } catch (e) { if (e.code !== 'ENOENT') throw new Error(`Cogni supplements unreadable (${config.supplementsFile}): ${e.message}`) }
    cachedPackage = supplements ? applySupplements(pkg, supplements) : pkg
    return cachedPackage
  }
  throw new Error(`Cogni package not found (${config.packageFile}): ${lastError?.code ?? lastError?.message}`)
}

/** The package's combined router (CogniAllRouter), run in its own vm context. */
export function makeRouter(pkg) {
  const ctx = vm.createContext({})
  vm.runInContext(pkg.router_js, ctx, { timeout: 2000 })
  if (!ctx.CogniAllRouter?.dispatch) throw new Error('Cogni router did not load (CogniAllRouter.dispatch missing)')
  return ctx.CogniAllRouter
}

/** Active slots: { logical_id, send_at, effective, from_name, era_id, byProfile: { profile_id: message } }. */
export function buildSlots(pkg, config = COGNI_CONFIG) {
  const slots = new Map()
  for (const m of pkg.messages) {
    if (m.active === false || m.status === 'SUPERSEDED_DO_NOT_SEND') continue
    const s = slots.get(m.logical_id) ?? { logical_id: m.logical_id, send_at: m.send_at, effective: effectiveSendAt(m.send_at, config), from_name: m.from_name, era_id: m.era_id, byProfile: {} }
    if (s.byProfile[m.profile_id]) throw new Error(`two active variants for ${m.logical_id} / ${m.profile_id}`)
    s.byProfile[m.profile_id] = m
    slots.set(m.logical_id, s)
  }
  return [...slots.values()].sort((a, b) => Date.parse(a.effective) - Date.parse(b.effective))
}

/** Slots whose effective send time is between `latest` and `earliest` minutes from now (the publish window). */
export function dueSlots(slots, now = new Date(), config = COGNI_CONFIG) {
  const { earliest, latest } = config.publishWindowMinutes
  return slots.filter((s) => {
    const mins = (Date.parse(s.effective) - now.getTime()) / 60000
    return mins >= latest && mins <= earliest
  })
}

// ── contacts ────────────────────────────────────────────────────────────────

/** Wix contact → the router's adapter schema. Billing / booking are not integrated yet: verified:false (router: UNKNOWN). */
export function normalizeContact(c, config = COGNI_CONFIG, bookings = null) {
  const pe = c.primaryEmail ?? {}
  const sub = pe.subscriptionStatus
  const del = pe.deliverabilityStatus
  return {
    canonicalId: c.id,
    email: pe.email ?? c.info?.emails?.items?.[0]?.email ?? '',
    emailMarketingStatus: sub === 'SUBSCRIBED' ? 'SUBSCRIBED' : sub === 'UNSUBSCRIBED' ? 'UNSUBSCRIBED' : 'UNKNOWN',
    labels: c.info?.labelKeys?.items ?? [],
    hardBounced: del === 'BOUNCED',
    spamComplaint: del === 'SPAM_COMPLAINT',
    suppressed: del === 'BOUNCED' || del === 'SPAM_COMPLAINT', // the shared filter has already left these out
    deliverability: del ?? null,
    billing: { verified: false },
    booking: bookings?.get(String(pe.email ?? '').trim().toLowerCase()) ?? { verified: false },
  }
}

/**
 * The live flags for ONE slot: the Cogni phase reads the Cogni price (cogni.center), the WSZTP phase the WSZTP offer
 * (wceen.com/wsztp) plus whether a turnus is still ahead on the slot's date. The two phases use the same flag name
 * (priceVerified) for different prices, so they are never merged.
 */
export function liveForSlot(slot, reads = {}, config = COGNI_CONFIG) {
  const base = { ...config.live }
  if (slot.era_id === 'wsztp') {
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(new Date(slot.effective))
    const o = reads.wsztpOffer ?? {}
    return { ...base, ...(o.offerVerified ? { offerVerified: true, bonusMonths: o.bonusMonths, bonusExtraCharge: o.bonusExtraCharge, turnusDatesMatch: o.turnusDatesMatch } : {}), ...(o.priceVerified ? { priceVerified: true, totalPrice: o.totalPrice, deposit: o.deposit, balance: o.balance } : {}), hasRelevantFutureTurnus: hasRelevantFutureTurnus(day) }
  }
  const p = reads.cogniPricing ?? {}
  return { ...base, ...(p.priceVerified ? { priceVerified: true, annualPrice: p.annualPrice, monthlyPrice: p.monthlyPrice } : {}) }
}

/** Every Wix contact (FULL fieldset: labels + primary e-mail statuses), paged. */
export async function fetchAllContacts({ apiKey, siteId, fetchImpl = fetch }) {
  const out = []
  let total = null
  for (let offset = 0, page = 0; page < 60; page++) {
    const res = await fetchImpl('https://www.wixapis.com/contacts/v4/contacts/query', {
      method: 'POST',
      headers: { Authorization: apiKey, 'wix-site-id': siteId, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: { sort: [{ fieldName: 'createdDate', order: 'ASC' }], paging: { limit: 1000, offset }, fieldsets: ['FULL'] } }),
    })
    const j = await res.json()
    if (!res.ok) throw new Error(`Wix contacts query HTTP ${res.status}`)
    total ??= j.pagingMetadata?.total ?? null
    const batch = j.contacts ?? []
    out.push(...batch)
    offset += batch.length
    if (!j.pagingMetadata?.hasNext || batch.length === 0) break
  }
  if (Number.isInteger(total) && out.length !== total) throw new Error(`contact list incomplete: ${out.length} of ${total}`)
  return out
}

// ── the plan of one slot ────────────────────────────────────────────────────

/**
 * The package HTML carries internal comments (COGNI_AGENT_META with the goal, audience rule and agent instructions;
 * notes such as "WIX: pozostaw natywny…"). They reached the inbox in the 2026-12-02 test: removed before a campaign is
 * created. Outlook conditional comments (<!--[if …]>, <!--<![endif]-->) stay — the button for Outlook depends on them.
 */
export { stripInternalComments } from './htmlSanitize.js'


const BLOCKING = new Set(['accepted', 'in_flight', 'unknown'])
const localDate = (iso, tz) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(new Date(iso))
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

/**
 * Who gets which variant of `slot`.
 *   ledgerRows: marketing_ledger rows (all streams) of the last 8 days; webinarSends: [{ at, audience: 'subscribed_valid' }]
 * → { sendAt, groups: [{ key, campaign_id, logical_id, profile_id, variant, subject, preheader, from_name, html, contactIds }],
 *     routed: { profile: n }, skipped: { reason: n }, eligible }
 */
export function planSlot({ pkg, router, slot, contacts, ledgerRows = [], webinarSends = [], live = null, bookings = null, config = COGNI_CONFIG }) {
  const tz = config.timezone
  const sendAt = new Date(slot.effective).toISOString()
  const evalAt = new Date(Date.parse(slot.effective) + 1000).toISOString() // the router judges at the send time
  const registry = pkg.label_registry.labels
  const day = localDate(sendAt, tz)
  const windowStart = addDays(day, -6)
  const L = config.limits

  const byIdentity = new Map()
  for (const r of ledgerRows) {
    if (!BLOCKING.has(r.status)) continue
    // Only Cogni and webinar sends count in the limits (marketingHistory.js); wix_other is recorded, not counted.
    if (!LIMIT_STREAMS.has(r.stream)) continue
    const list = byIdentity.get(r.identity) ?? []
    list.push(r)
    byIdentity.set(r.identity, list)
  }

  const groups = new Map()
  const routed = {}
  const skipped = {}
  const skip = (reason) => { skipped[reason] = (skipped[reason] ?? 0) + 1 }
  let eligible = 0

  // The shared recipient filter first (Filip 2026-12-02): SUBSCRIBED + VALID, conflicting duplicates out. Labels,
  // purchases or the router never let a contact past it.
  const screen = screenContacts(contacts, config.audience)
  for (const [reason, n] of Object.entries(screen.skipped)) skipped[reason] = (skipped[reason] ?? 0) + n

  for (const raw of screen.eligible) {
    const c = normalizeContact(raw, config, bookings)
    const route = router.routeContact(c, registry, evalAt)
    if (!route.profile) { skip(route.reason); continue }
    const msg = slot.byProfile[route.profile]
    if (!msg) { skip(`NO_VARIANT_FOR_${route.profile}`); continue }
    eligible++
    const history = byIdentity.get(c.canonicalId) ?? []
    const cogniLedger = history.filter((r) => r.stream === config.stream).map((r) => ({ identity: r.identity, logical_id: r.logical_id, campaign_id: r.campaign_id, at: r.at, status: r.status }))
    const d = router.dispatch(c, { ...msg, send_at: slot.effective }, cogniLedger, evalAt, registry, live ?? config.live)
    if (!d.allowed) { skip(d.reason); continue }

    // Filip's combined rules: every marketing mail counts (Cogni ledger + webinar sends to the subscribed base).
    const webinar = c.emailMarketingStatus === 'SUBSCRIBED' && !c.suppressed ? webinarSends : []
    const all = [...history.map((r) => r.at), ...webinar.map((w) => w.at)]
    // Frequency limits only when enforced (OFF since Filip's correction of 2026-12-02; cogniConfig.limits.enforce).
    if (L.enforce && all.some((at) => Math.abs(Date.parse(at) - Date.parse(sendAt)) < L.minGapHours * 3600000)) { skip('MIN_12_HOURS'); continue }
    const inWindow = (at) => { const d0 = localDate(at, tz); return d0 >= windowStart && d0 <= day }
    const cogniCount = history.filter((r) => r.stream === config.stream && inWindow(r.at)).length
    const otherCount = history.filter((r) => r.stream !== config.stream && inWindow(r.at)).length + webinar.filter((w) => inWindow(w.at)).length
    if (L.enforce && cogniCount + 1 > L.maxCogniPerSevenLocalDates) { skip('FOUR_COGNI_IN_SEVEN_LOCAL_DATES'); continue }
    if (L.enforce && cogniCount + otherCount + 1 > L.maxPerSevenLocalDates) { skip('SIX_IN_SEVEN_LOCAL_DATES'); continue }

    routed[route.profile] = (routed[route.profile] ?? 0) + 1
    const key = `${msg.campaign_id}|${d.variant}`
    const g = groups.get(key) ?? { key, campaign_id: msg.campaign_id, logical_id: msg.logical_id, profile_id: msg.profile_id, variant: d.variant, subject: d.subject, preheader: d.preheader, from_name: d.from_name, html: stripInternalComments(d.html), contactIds: [] }
    g.contactIds.push(c.canonicalId)
    groups.set(key, g)
  }
  return { logical_id: slot.logical_id, sendAt, groups: [...groups.values()], routed, skipped, eligible, proof: screen.proof }
}

// ── the ledger (Supabase REST, service role) ────────────────────────────────

export function ledgerClient({ url, serviceKey, fetchImpl = fetch }) {
  const h = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' }
  const call = async (pathAndQuery, init = {}) => {
    const res = await fetchImpl(`${url}/rest/v1/${pathAndQuery}`, { ...init, headers: { ...h, ...(init.headers ?? {}) } })
    const text = await res.text()
    if (!res.ok) throw new Error(`Supabase ${res.status}: ${text.slice(0, 200)}`)
    return text ? JSON.parse(text) : null
  }
  return {
    /** Rows with at ≥ since (all streams), paged. */
    async rowsSince(since) {
      const out = []
      for (let from = 0; ; from += 1000) {
        const rows = await call(`marketing_ledger?select=identity,logical_id,campaign_id,stream,at,status&at=gte.${encodeURIComponent(since)}&order=identity`, { headers: { Range: `${from}-${from + 999}` } })
        out.push(...rows)
        if (rows.length < 1000) break
      }
      return out
    },
    /** Claim a slot once. → true when this call claimed it. */
    async claimSlot(slotKey, stream, sendAt) {
      const rows = await call('marketing_slot_runs?on_conflict=slot_key', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify([{ slot_key: slotKey, stream, send_at: sendAt, status: 'claimed' }]) })
      return rows.length === 1
    },
    async finishSlot(slotKey, status, detail) {
      await call(`marketing_slot_runs?slot_key=eq.${encodeURIComponent(slotKey)}`, { method: 'PATCH', body: JSON.stringify({ status, detail, updated_at: new Date().toISOString() }) })
    },
    /** Reserve identity|logical_id (in_flight). → the identities actually reserved (a duplicate is skipped, not resent). */
    async reserve(rows) {
      const got = []
      for (let i = 0; i < rows.length; i += 1000) {
        const r = await call('marketing_ledger?on_conflict=identity,logical_id', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify(rows.slice(i, i + 1000)) })
        got.push(...r.map((x) => x.identity))
      }
      return got
    },
    /** Is any row of this Wix campaign in the ledger (a recorded send, or a Cogni campaign)? */
    async hasWixCampaign(wixCampaignId) {
      const rows = await call(`marketing_ledger?select=identity&wix_campaign_id=eq.${encodeURIComponent(wixCampaignId)}&limit=1`)
      return rows.length > 0
    },
    async mark(logicalId, campaignId, variant, fromStatus, patch) {
      await call(`marketing_ledger?logical_id=eq.${encodeURIComponent(logicalId)}&campaign_id=eq.${encodeURIComponent(campaignId)}&variant=eq.${variant}&status=eq.${fromStatus}`, { method: 'PATCH', body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }) })
    },
  }
}

// ── publishing one planned slot ─────────────────────────────────────────────

/**
 * deps = { wix (webinarMailWix client), ledger (ledgerClient) }. Claims the slot, then per group: reserve → sender name →
 * create → publish → accepted. A failed publish is checked on the Wix side before it is marked failed.
 */
export async function executeSlot({ plan, deps, config = COGNI_CONFIG }) {
  const { wix, ledger } = deps
  if (!(await ledger.claimSlot(plan.logical_id, config.stream, plan.sendAt))) return { status: 'skipped', reason: 'slot already claimed', logical_id: plan.logical_id }
  const results = []
  for (const g of plan.groups) {
    const left = unresolvedTags(g.html)
    if (left.length) { results.push({ key: g.key, status: 'failed', error: `raw tags: ${left.join(', ')}` }); continue }
    const reserved = await ledger.reserve(g.contactIds.map((id) => ({ identity: id, logical_id: g.logical_id, campaign_id: g.campaign_id, stream: config.stream, at: plan.sendAt, status: 'in_flight', variant: g.variant, profile_id: g.profile_id })))
    if (!reserved.length) { results.push({ key: g.key, status: 'skipped', reason: 'all already in the ledger' }); continue }
    let campaignId = null
    try {
      const sender = await ensureSenderName(wix, g.from_name)
      if (!sender.ok) throw new Error(`sender name not set: ${sender.error ?? 'read-back mismatch'}`)
      campaignId = await wix.createCampaign({ subject: g.subject, preheader: g.preheader, html: g.html })
      await wix.publishCampaign(campaignId, { subject: g.subject, sendAt: plan.sendAt, audience: audienceFrom(plan.proof, reserved) })
      await ledger.mark(g.logical_id, g.campaign_id, g.variant, 'in_flight', { status: 'accepted', wix_campaign_id: campaignId })
      results.push({ key: g.key, status: 'accepted', wixCampaignId: campaignId, recipients: reserved.length, subject: g.subject, from: g.from_name })
    } catch (e) {
      // Uncertain result: ask Wix before deciding (never resend blind).
      let status = 'failed'
      if (campaignId) {
        const c = await wix.getCampaign(campaignId).catch(() => null)
        status = !c ? 'unknown' : (c.visibilityStatus === 'PUBLISHED' || ['SCHEDULED', 'IN_DETECTION', 'SENDING', 'SENT', 'DISTRIBUTED'].includes(c.distributionStatus)) ? 'accepted' : 'failed'
      }
      await ledger.mark(g.logical_id, g.campaign_id, g.variant, 'in_flight', { status, wix_campaign_id: campaignId }).catch(() => {})
      results.push({ key: g.key, status, wixCampaignId: campaignId, error: String(e?.message ?? e).slice(0, 300) })
    }
  }
  // The slot's sender name stays set: Wix takes the name at SEND time (proven 2026-12-02), so restoring it here would
  // send the slot under the old name. The next stream sets its own name when nothing is pending.
  const summary = { status: results.every((r) => r.status !== 'failed' && r.status !== 'unknown') ? 'published' : 'partial', results, routed: plan.routed, skipped: plan.skipped }
  await ledger.finishSlot(plan.logical_id, summary.status, summary).catch(() => {})
  return { logical_id: plan.logical_id, sendAt: plan.sendAt, ...summary }
}

/**
 * The Cogni slots still ahead, for Stanley's "what mails are planned" answer: the next ones within `days`, how many follow,
 * and when the package ends. A slot is created in Wix only 32–60 minutes before it goes out (cogni-dispatch), so until then
 * it exists only here.
 */
export function upcomingCogniSlots(pkg, now = new Date(), days = 14, config = COGNI_CONFIG) {
  const ahead = buildSlots(pkg, config).filter((s) => Date.parse(s.effective) > now.getTime())
  const horizon = now.getTime() + days * 864e5
  const near = ahead.filter((s) => Date.parse(s.effective) <= horizon)
  return {
    upcoming: near.map((s) => {
      const msgs = Object.values(s.byProfile)
      return { logical_id: s.logical_id, effective: s.effective, from_name: msgs[0].from_name, slot: msgs[0].slot, era: s.era_id, subjects: [...new Set(msgs.map((m) => m.subject_a))], profiles: msgs.length }
    }),
    remaining: ahead.length,
    last: ahead.length ? ahead[ahead.length - 1].effective : null,
  }
}
