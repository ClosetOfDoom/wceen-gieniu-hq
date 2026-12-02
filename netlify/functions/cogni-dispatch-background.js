// Netlify Background Function: cogni-dispatch-background — plans and publishes ONE Cogni slot (up to 15 minutes).
//
// POST { logical_id } with the Stanley token (sent by cogni-dispatch). Fresh Wix contacts → the package router →
// Filip's combined rules (Cogni ledger + webinar sends from the webinar-mail log) → one Wix campaign per variant to
// exactly its contacts, sendAt = the slot time. The slot and every contact|logical_id are reserved in Supabase first.

import { loadCogniPackage, makeRouter, buildSlots, planSlot, fetchAllContacts, ledgerClient, executeSlot } from '../shared/cogniCampaign.js'
import { COGNI_CONFIG } from '../shared/cogniConfig.js'
import { createWixClient } from '../shared/webinarMailWix.js'
import { createBlobStore } from '../shared/webinarMailStore.js'
import { isProductionSend } from '../shared/webinarMailStatus.js'
import { checkAccess } from '../shared/auth.js'

export default async function handler(req) {
  const headers = Object.fromEntries(req.headers.entries())
  if (checkAccess({ headers }) !== 'ok') { console.error('[cogni-dispatch-background] denied'); return }
  if (!COGNI_CONFIG.enabled || process.env.COGNI_PAUSE === '1') return
  let logicalId = null
  try {
    logicalId = (await req.json()).logical_id
    const pkg = await loadCogniPackage()
    const slot = buildSlots(pkg).find((s) => s.logical_id === logicalId)
    if (!slot) throw new Error(`no active slot ${logicalId}`)
    const mins = (Date.parse(slot.effective) - Date.now()) / 60000
    if (mins < 31) throw new Error(`slot ${logicalId} is ${Math.round(mins)} min away — too late for Wix (30 min); not caught up`)

    const ledger = ledgerClient({ url: process.env.SUPABASE_URL, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY })
    const wix = createWixClient({ apiKey: process.env.WIX_API_KEY, siteId: process.env.WIX_SITE_ID })
    const since = new Date(Date.parse(slot.effective) - 8 * 86400000).toISOString()
    const [contacts, ledgerRows, webinarLog] = await Promise.all([
      fetchAllContacts({ apiKey: process.env.WIX_API_KEY, siteId: process.env.WIX_SITE_ID }),
      ledger.rowsSince(since),
      createBlobStore().getLog().catch(() => []),
    ])
    // Webinar mails (the automat and manual sends) to the e-mail subscribers, within the 7-date window and up to 13 h after.
    const until = Date.parse(slot.effective) + 13 * 3600000
    const webinarSends = webinarLog.filter((e) => isProductionSend(e) && e.sendAt && Date.parse(e.sendAt) >= Date.parse(since) && Date.parse(e.sendAt) <= until).map((e) => ({ at: e.sendAt, audience: 'subscribed_valid' }))

    const plan = planSlot({ pkg, router: makeRouter(pkg), slot, contacts, ledgerRows, webinarSends })
    console.log('[cogni-dispatch-background] plan', JSON.stringify({ logical_id: logicalId, sendAt: plan.sendAt, groups: plan.groups.map((g) => [g.profile_id, g.variant, g.contactIds.length]), skipped: plan.skipped }))
    const out = await executeSlot({ plan, deps: { wix, ledger } })
    console.log('[cogni-dispatch-background] done', JSON.stringify({ logical_id: logicalId, status: out.status, results: out.results?.map((r) => [r.key, r.status, r.wixCampaignId, r.recipients, r.error]) }))
  } catch (e) {
    console.error('[cogni-dispatch-background] FAILED', logicalId, String(e?.message ?? e).slice(0, 400))
  }
}
