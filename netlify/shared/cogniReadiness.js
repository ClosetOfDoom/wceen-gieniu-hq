// cogniReadiness.js — are the FUTURE Cogni slots able to go out? Checked every day (the 09:00 brief) and on demand
// (cogni-status), so a stopped WSZTP phase is found now, not on 22 February.
//
// Blocking (ALARM): the WSZTP phase without a confirmed offer (wceen.com/wsztp: bonus, turnus dates), invitations with
// no turnus left ahead, the 2027 bookings unreadable, confirmed bookings whose turnus is unknown (those people get
// no WSZTP mail: the router holds them rather than offer a seat again).
// Not blocking (INFO): the Cogni price unconfirmed → the complete fallback goes out instead of the priced version.

import { buildSlots, liveForSlot } from './cogniCampaign.js'
import { COGNI_CONFIG } from './cogniConfig.js'

export function cogniReadiness({ pkg, now = new Date(), cogniPricing, wsztpOffer, bookings, account = null, config = COGNI_CONFIG }) {
  const slots = buildSlots(pkg, config).filter((s) => Date.parse(s.effective) > now.getTime())
  const issues = []
  if (account && account.status !== 'ACTIVE') issues.push(`Wix Email Marketing account is ${account.status}: no campaign can be created or sent (they fall back to draft at their send time) — the site owner must resolve it in the Wix dashboard`)
  const info = []
  // Durable additions (cogni-campaign/supplements.json): a variant that could not be added means a profile gets nothing.
  const sup = pkg.supplement_report
  if (sup) {
    for (const i of sup.issues) issues.push(`Cogni supplement: ${i}`)
    if (sup.changed_sources.length) info.push(`Cogni supplement: the source text of ${sup.changed_sources.length} slot(s) changed since Filip approved it (${sup.changed_sources.slice(0, 3).join(', ')}) — the added variants follow the new text`)
  }
  const wsztp = slots.filter((s) => s.era_id === 'wsztp')
  if (wsztp.length) {
    const live = liveForSlot(wsztp[0], { wsztpOffer }, config)
    if (!live.offerVerified) issues.push(`WSZTP phase (${wsztp.length} slots from ${wsztp[0].effective.slice(0, 10)}): the offer is not confirmed on wceen.com/wsztp (${wsztpOffer?.error ?? `missing: ${(wsztpOffer?.missing ?? []).join(', ') || 'bonus / turnus dates'}`}) — these slots would send nothing`)
    if (!live.priceVerified) info.push('WSZTP price not confirmed: the priced WSZTP mails go out as their fallbacks')
    const noTurnus = wsztp.filter((s) => !Object.values(s.byProfile).every((m) => m.is_participant) && !liveForSlot(s, { wsztpOffer }, config).hasRelevantFutureTurnus)
    if (noTurnus.length) issues.push(`${noTurnus.length} WSZTP slots have no turnus left ahead on their date: their invitations are skipped (${noTurnus.slice(0, 3).map((s) => s.effective.slice(0, 10)).join(', ')}…)`)
    if (bookings == null) issues.push('WSZTP 2027 bookings unreadable (orders): from 22 Feb a slot is held rather than risk offering a seat to a participant')
    else {
      const noTurnusBookings = [...bookings.values()].filter((b) => !b.turnusId).length
      if (noTurnusBookings) issues.push(`${noTurnusBookings} confirmed WSZTP 2027 booking(s) without a known turnus: from 22 Feb those people get no WSZTP mail until the turnus is in the order data (Wix order options are not in Supabase, the Wix eCommerce API answers 403 to this key)`)
    }
  }
  const cogniSlots = slots.filter((s) => s.era_id !== 'wsztp')
  if (cogniSlots.length && !cogniPricing?.priceVerified) info.push(`Cogni price not confirmed on cogni.center (${cogniPricing?.error ?? 'unread'}): priced Cogni mails go out as their fallbacks`)
  info.push('Not integrated: the challenge rotation in the app and per-person Cogni billing — rotation mails go out as fallbacks, profiles come from Wix labels')
  return { ok: issues.length === 0, issues, info, futureSlots: slots.length, nextSlot: slots[0] ? { logical_id: slots[0].logical_id, effective: slots[0].effective, from_name: slots[0].from_name } : null, checkedAt: now.toISOString() }
}
