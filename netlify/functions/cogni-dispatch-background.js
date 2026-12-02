// Netlify Background Function: cogni-dispatch-background — plans and publishes ONE Cogni slot (up to 15 minutes).
//
// POST { logical_id } with the Stanley token (sent by cogni-dispatch). Fresh Wix contacts → the package router →
// Filip's combined rules (Cogni ledger + webinar sends from the webinar-mail log) → one Wix campaign per variant to
// exactly its contacts, sendAt = the slot time. The slot and every contact|logical_id are reserved in Supabase first.

import { loadCogniPackage, makeRouter, buildSlots, planSlot, fetchAllContacts, ledgerClient, executeSlot, liveForSlot } from '../shared/cogniCampaign.js'
import { syncWixHistory } from '../shared/marketingHistory.js'
import { WEBINAR_MAIL_CONFIG } from '../shared/webinarMailConfig.js'
import { readCogniPricing, readWsztpOffer, readWsztpBookings } from '../shared/cogniLive.js'
import { COGNI_CONFIG } from '../shared/cogniConfig.js'
import { createWixClient } from '../shared/webinarMailWix.js'
import { createBlobStore } from '../shared/webinarMailStore.js'
import { isProductionSend } from '../shared/webinarMailStatus.js'
import { withStanleyAuthV2 } from '../shared/auth.js'

export default withStanleyAuthV2(async (req) => {
  if (!COGNI_CONFIG.enabled || process.env.COGNI_PAUSE === '1') return
  let logicalId = null
  try {
    const body = await req.json()
    if (body.action === 'sync-history') {
      const ledger = ledgerClient({ url: process.env.SUPABASE_URL, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY })
      const wix = createWixClient({ apiKey: process.env.WIX_API_KEY, siteId: process.env.WIX_SITE_ID })
      const log = await createBlobStore().getLog()
      const h = await syncWixHistory({ wix, ledger, since: new Date(Date.now() - 8 * 86400000).toISOString(), webinarCampaignIds: log.filter((e) => isProductionSend(e) && e.campaignId).map((e) => e.campaignId), testContactId: WEBINAR_MAIL_CONFIG.testContactId })
      console.log('[cogni-dispatch-background] history sync', JSON.stringify({ recorded: h.recorded.map((r) => [r.id, r.stream, r.rows]), skipped: h.skipped.length }))
      return
    }
    logicalId = body.logical_id
    const pkg = await loadCogniPackage()
    const slot = buildSlots(pkg).find((s) => s.logical_id === logicalId)
    if (!slot) throw new Error(`no active slot ${logicalId}`)
    const mins = (Date.parse(slot.effective) - Date.now()) / 60000
    if (mins < 31) throw new Error(`slot ${logicalId} is ${Math.round(mins)} min away — too late for Wix (30 min); not caught up`)

    const ledger = ledgerClient({ url: process.env.SUPABASE_URL, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY })
    const wix = createWixClient({ apiKey: process.env.WIX_API_KEY, siteId: process.env.WIX_SITE_ID })
    // Wix Email Marketing must be ACTIVE (2026-12-02 the account was SUSPENDED and every campaign fell back to draft at
    // its send time). Not ACTIVE → the slot is NOT claimed, so the next tick inside the publish window tries again.
    const account = await wix.accountDetails().catch((e) => ({ status: 'ERROR ' + e.message }))
    if (account.status !== 'ACTIVE') throw new Error(`Wix Email Marketing account ${account.status}: slot ${logicalId} not claimed, retried by the next tick while in the window`)
    const since = new Date(Date.parse(slot.effective) - 8 * 86400000).toISOString()
    // One history (marketing_ledger): webinar sends (automat + Stanley) and hand-sent Wix campaigns are recorded per
    // contact from what Wix actually sent, before the plan reads the ledger (shown in the status; the frequency limits that
    // used it are OFF since 2026-12-02, so a failed sync no longer holds the slot).
    const webinarLog = await createBlobStore().getLog()
    const webinarCampaignIds = webinarLog.filter((e) => isProductionSend(e) && e.campaignId).map((e) => e.campaignId)
    // The history no longer gates a slot (frequency limits OFF, 2026-12-02 correction): a failed sync is logged, not fatal.
    await syncWixHistory({ wix, ledger, since, webinarCampaignIds, testContactId: WEBINAR_MAIL_CONFIG.testContactId })
      .then((h) => console.log('[cogni-dispatch-background] history', JSON.stringify({ recorded: h.recorded.map((r) => [r.id, r.stream, r.rows]), skipped: h.skipped.length })))
      .catch((e) => console.error('[cogni-dispatch-background] history sync failed (not blocking)', String(e?.message ?? e).slice(0, 300)))
    const [contacts, ledgerRows, cogniPricing, wsztpOffer, bookings] = await Promise.all([
      fetchAllContacts({ apiKey: process.env.WIX_API_KEY, siteId: process.env.WIX_SITE_ID }),
      ledger.rowsSince(since),
      readCogniPricing(),
      readWsztpOffer(),
      readWsztpBookings({ url: process.env.SUPABASE_URL, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY }).catch((e) => { console.error('[cogni-dispatch-background] bookings', e.message); return null }),
    ])
    // Webinar sends SCHEDULED but not yet sent (the ledger has only what Wix already sent): they still count for the
    // 12-hour gap, for the contacts they will reach (the SUBSCRIBED + VALID audience of the webinar automat).
    const until = Date.parse(slot.effective) + 13 * 3600000
    const webinarSends = webinarLog.filter((e) => isProductionSend(e) && e.sendAt && Date.parse(e.sendAt) > Date.now() && Date.parse(e.sendAt) <= until).map((e) => ({ at: e.sendAt, audience: 'subscribed_valid' }))

    const live = liveForSlot(slot, { cogniPricing, wsztpOffer })
    // WSZTP phase without the bookings read: confirmed participants cannot be told apart from buyers — hold the slot.
    if (slot.era_id === 'wsztp' && !bookings) throw new Error('WSZTP bookings unreadable: slot held so no participant is offered a seat again')
    const plan = planSlot({ pkg, router: makeRouter(pkg), slot, contacts, ledgerRows, webinarSends, live, bookings })
    console.log('[cogni-dispatch-background] plan', JSON.stringify({ logical_id: logicalId, sendAt: plan.sendAt, live, groups: plan.groups.map((g) => [g.profile_id, g.variant, g.contactIds.length]), skipped: plan.skipped }))
    const out = await executeSlot({ plan, deps: { wix, ledger } })
    console.log('[cogni-dispatch-background] done', JSON.stringify({ logical_id: logicalId, status: out.status, results: out.results?.map((r) => [r.key, r.status, r.wixCampaignId, r.recipients, r.error]) }))
  } catch (e) {
    console.error('[cogni-dispatch-background] FAILED', logicalId, String(e?.message ?? e).slice(0, 400))
  }
})
