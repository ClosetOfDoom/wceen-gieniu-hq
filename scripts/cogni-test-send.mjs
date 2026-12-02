// Test send of a Cogni slot: for every profile of the slot the PACKAGE ROUTER picks the variant exactly as in
// production (a synthetic subscribed contact carrying the profile's label), and the chosen html / subject / preheader /
// sender goes through the TEST path (createAndPublish test: true → only the configured test contact).
// Nothing is written to marketing_ledger or marketing_slot_runs: production slots and recipient limits stay untouched.
//   node scripts/cogni-test-send.mjs <logical_id> [profile,profile] [GO] [REUSE=profile:wixCampaignId,...]
// REUSE publishes an EXISTING draft (DRAFT / NOT_STARTED, same subject) to the test contact instead of creating a new
// campaign, so a test that fell back to draft is resent without a duplicate.
import { readFileSync } from 'node:fs'
import { loadCogniPackage, makeRouter, buildSlots, planSlot, liveForSlot } from '../netlify/shared/cogniCampaign.js'
import { readCogniPricing, readWsztpOffer } from '../netlify/shared/cogniLive.js'
import { createAndPublish, ensureSenderName, testAudience, testSendAt } from '../netlify/shared/webinarMail.js'
import { WEBINAR_MAIL_CONFIG } from '../netlify/shared/webinarMailConfig.js'
import { createWixClient } from '../netlify/shared/webinarMailWix.js'

for (const f of ['.env.local', '.env']) { try { for (const l of readFileSync(f, 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*(WIX_API_KEY|WIX_SITE_ID)\s*=\s*"?([^"]*)"?\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2] } } catch {} }

const reuseArg = process.argv.find((a) => a.startsWith('REUSE='))
const reuse = new Map(reuseArg ? reuseArg.slice(6).split(',').map((x) => x.split(':')) : [])
const [logicalId, only, go] = [process.argv[2], process.argv[3] && !['GO'].includes(process.argv[3]) && !process.argv[3].startsWith('REUSE=') ? process.argv[3].split(',') : null, process.argv.includes('GO')]
const LABEL = {
  anulowany: 'custom.cogni-anulowany-N9UHd', hot: 'custom.pp-hot', konto_bez_pro: 'custom.cogni-konto-hU5ux',
  lead_test: 'custom.cogni-lead-z-testu-iuKCq', pro_miesieczny: 'custom.cogni-pro-miesieczny-YOFkN', pro_roczny: 'custom.cogni-pro-roczny-4EFEB',
  jezyki: 'custom.jezykozak', wsztp: 'custom.wsztp', pamiec: 'custom.pp-nabywcy', nieaktywny: 'custom.klient-nieaktywny', ogolny: 'custom.safe-tlAZB',
}
const pkg = await loadCogniPackage()
const slot = buildSlots(pkg).find((s) => s.logical_id === logicalId)
if (!slot) throw new Error(`no slot ${logicalId}`)
const profiles = (only ?? Object.keys(slot.byProfile)).filter((p) => slot.byProfile[p])
const contacts = profiles.map((p, i) => ({ id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, info: { labelKeys: { items: [LABEL[p]] } }, primaryEmail: { email: `test-${p}@example.test`, subscriptionStatus: 'SUBSCRIBED', deliverabilityStatus: 'VALID' } }))
const live = liveForSlot(slot, { cogniPricing: await readCogniPricing(), wsztpOffer: await readWsztpOffer() })
const plan = planSlot({ pkg, router: makeRouter(pkg), slot, contacts, live })
const wix = createWixClient({ apiKey: process.env.WIX_API_KEY, siteId: process.env.WIX_SITE_ID })
const sendAt = testSendAt(new Date()).toISOString()
const out = []
for (const g of plan.groups) {
  const row = { profile: g.profile_id, variant: g.variant, campaign_id: g.campaign_id, from: g.from_name, subject: g.subject, preheader: g.preheader }
  if (go && reuse.has(g.profile_id)) {
    const id = reuse.get(g.profile_id)
    const c = await wix.getCampaign(id)
    if (c.visibilityStatus !== 'DRAFT' || c.distributionStatus !== 'NOT_STARTED') throw new Error(`${id}: not a clean draft (${c.visibilityStatus}/${c.distributionStatus}) — reconcile first`)
    const sender = await ensureSenderName(wix, g.from_name)
    if (!sender.ok) throw new Error(`${id}: sender not set (${JSON.stringify(sender)})`)
    await wix.publishCampaign(id, { subject: g.subject, sendAt, audience: testAudience(WEBINAR_MAIL_CONFIG) })
    row.wixCampaignId = id; row.reused = true; row.sender = sender
  } else if (go) {
    const r = await createAndPublish({ wix, subject: g.subject, preheader: g.preheader, html: g.html, sendAt, audience: testAudience(WEBINAR_MAIL_CONFIG), fromName: g.from_name, test: true }, WEBINAR_MAIL_CONFIG)
    row.wixCampaignId = r.campaignId; row.sender = r.sender
  }
  out.push(row)
}
console.log(JSON.stringify({ slot: logicalId, live, sendAt: go ? sendAt : null, skipped: plan.skipped, tests: out }, null, 1))
