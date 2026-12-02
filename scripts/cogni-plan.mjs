// Dry run of the Cogni campaign on the REAL Wix contacts: who gets what in the next N days, nothing is written or sent.
//   node scripts/cogni-plan.mjs [days=14] [fromISO]
// Needs WIX_API_KEY and WIX_SITE_ID (env or .env). The ledger starts empty and is filled slot by slot as the plan
// goes; the webinar mails are the Tue / Thu 07:00 sends to the subscribed & valid contacts. At the end every contact's
// whole sequence is checked against the combined rules (12 h apart, ≤ 6 in 7 local dates, ≤ 4 Cogni).
import { readFileSync } from 'node:fs'
import { loadCogniPackage, makeRouter, buildSlots, planSlot, fetchAllContacts, normalizeContact } from '../netlify/shared/cogniCampaign.js'
import { COGNI_CONFIG } from '../netlify/shared/cogniConfig.js'
import { warsawLocalToUtc } from '../netlify/shared/webinarMail.js'

for (const f of ['.env.local', '.env']) { try { for (const l of readFileSync(f, 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*(WIX_API_KEY|WIX_SITE_ID)\s*=\s*"?([^"]*)"?\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2] } } catch {} }

const days = Number(process.argv[2] ?? 14)
const from = process.argv[3] ? new Date(process.argv[3]) : new Date()
const to = new Date(from.getTime() + days * 86400000)
const pkg = await loadCogniPackage()
const router = makeRouter(pkg)
const slots = buildSlots(pkg).filter((s) => Date.parse(s.effective) > from.getTime() && Date.parse(s.effective) <= to.getTime())
const contacts = await fetchAllContacts({ apiKey: process.env.WIX_API_KEY, siteId: process.env.WIX_SITE_ID })
const tz = COGNI_CONFIG.timezone
const fmt = (iso) => new Intl.DateTimeFormat('pl-PL', { timeZone: tz, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))

// webinar mails Tue / Thu 07:00 in the period (and the week before, for the 7-date window)
const webinarSends = []
for (let t = from.getTime() - 8 * 86400000; t <= to.getTime() + 86400000; t += 86400000) {
  const d = new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(new Date(t))
  const wd = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short' }).format(new Date(t))
  if (wd === 'Tue' || wd === 'Thu') webinarSends.push({ at: warsawLocalToUtc(d, '07:00').toISOString(), audience: 'subscribed_valid' })
}

const ledger = []
const perContact = new Map()
console.log(`contacts: ${contacts.length}; slots ${fmt(from.toISOString())} → ${fmt(to.toISOString())}: ${slots.length}`)
for (const slot of slots) {
  const plan = planSlot({ pkg, router, slot, contacts, ledgerRows: ledger, webinarSends })
  const total = plan.groups.reduce((n, g) => n + g.contactIds.length, 0)
  console.log(`\n${fmt(plan.sendAt)} ${slot.logical_id} · ${slot.from_name} · ${total} recipients in ${plan.groups.length} campaigns`)
  for (const g of plan.groups) console.log(`   ${String(g.contactIds.length).padStart(5)}  ${g.profile_id.padEnd(15)} ${g.variant.padEnd(8)} "${g.subject}"`)
  const sk = Object.entries(plan.skipped).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')
  console.log(`   skipped: ${sk}`)
  for (const g of plan.groups) for (const id of g.contactIds) {
    ledger.push({ identity: id, logical_id: g.logical_id, campaign_id: g.campaign_id, stream: 'cogni', at: plan.sendAt, status: 'accepted' })
    const list = perContact.get(id) ?? []; list.push({ at: plan.sendAt, kind: 'campaign' }); perContact.set(id, list)
  }
}

// whole-sequence check per contact, webinar mails included
let violations = 0
const ld = (iso) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(new Date(iso))
for (const raw of contacts) {
  const c = normalizeContact(raw)
  const list = [...(perContact.get(c.canonicalId) ?? [])]
  if (!list.length) continue
  if (c.emailMarketingStatus === 'SUBSCRIBED' && c.deliverability === 'VALID') for (const w of webinarSends) if (Date.parse(w.at) >= from.getTime() && Date.parse(w.at) <= to.getTime()) list.push({ at: w.at, kind: 'webinar' })
  list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  for (let i = 1; i < list.length; i++) if (Date.parse(list[i].at) - Date.parse(list[i - 1].at) < 12 * 3600000) { violations++; if (violations < 5) console.log('GAP', c.canonicalId, list[i - 1], list[i]) }
  for (const x of list) {
    const end = ld(x.at); const start = new Date(Date.parse(`${end}T12:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10)
    const win = list.filter((y) => ld(y.at) >= start && ld(y.at) <= end)
    if (win.length > 6 || win.filter((y) => y.kind === 'campaign').length > 4) { violations++; if (violations < 5) console.log('LIMIT', c.canonicalId, end, win.length) }
  }
}
console.log(`\ncollision check (12 h apart, ≤6 in 7 local dates, ≤4 Cogni), webinar mails included: ${violations === 0 ? 'NO COLLISIONS' : violations + ' violations'}`)
