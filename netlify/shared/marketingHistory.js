// marketingHistory.js — every production marketing send in ONE history: marketing_ledger (Filip 2026-12-02).
//
// Cogni writes its own rows when it publishes. Webinar sends (the automat and Stanley's manual sends) and campaigns
// sent by hand from the Wix dashboard are written here, per contact, from what Wix actually sent (campaign recipients
// with activity SENT), before every Cogni slot is planned — so the 12-hour gap and the 7-local-date limits see exactly
// who got which mail, not an assumption about the audience.
//
// Streams:
//   webinar    — a webinar send: in the webinar log (Blobs) or one of the known Stanley sends of 1.12.2026. Counted
//                in the Cogni limits (12 h gap, max 2 webinar + 6 marketing mails in 7 local dates).
//   wix_other  — any other published campaign (sent by hand in the Wix dashboard). Recorded, NOT counted in the limits
//                until Filip decides (2026-12-02: his rules name Cogni and webinar mails only).
// Tests (only the test contact received it) are not recorded. A campaign already in the ledger is not read again.

export const HISTORY_STREAMS = Object.freeze({ webinar: 'webinar', other: 'wix_other' })
/** Stanley's webinar sends of 1.12.2026 that went out outside the webinar log (the 12:00 invitation and the 17:33 resend). */
export const KNOWN_WEBINAR_CAMPAIGNS = Object.freeze(['5cc61601-5de0-467a-bdc4-0c1ecf8fe071', '4a2b9e6f-0ec0-415d-a8b3-f26071c58208'])
/** Streams that count in the Cogni limits besides Cogni itself. */
export const LIMIT_STREAMS = Object.freeze(new Set(['cogni', HISTORY_STREAMS.webinar]))

/**
 * deps = { wix: { listPublishedCampaigns, campaignRecipients }, ledger: { hasWixCampaign, reserve }, webinarCampaignIds,
 *          testContactId }. since = ISO. → { recorded: [{ id, stream, rows }], skipped: [{ id, reason }] }
 */
export async function syncWixHistory({ wix, ledger, since, webinarCampaignIds = [], testContactId = null, now = new Date() }) {
  const webinar = new Set([...KNOWN_WEBINAR_CAMPAIGNS, ...webinarCampaignIds])
  const campaigns = await wix.listPublishedCampaigns({ since })
  const recorded = []
  const skipped = []
  for (const c of campaigns) {
    const at = c.dateScheduled ?? c.datePublished
    if (!at || Date.parse(at) < Date.parse(since) || Date.parse(at) > now.getTime()) { skipped.push({ id: c.campaignId, reason: 'outside window or not sent yet' }); continue }
    // Only a finished distribution: a campaign still sending would be recorded half and never read again.
    if (c.distributionStatus !== 'DISTRIBUTED') { skipped.push({ id: c.campaignId, reason: `not finished (${c.distributionStatus})` }); continue }
    const logical = `WIX_${c.campaignId}`
    // Any row with this Wix campaign: recorded before, or a Cogni campaign (Cogni writes its own rows).
    if (await ledger.hasWixCampaign(c.campaignId)) { skipped.push({ id: c.campaignId, reason: 'already in the ledger' }); continue }
    const ids = await wix.campaignRecipients(c.campaignId)
    if (!ids.length) { skipped.push({ id: c.campaignId, reason: 'no recipients reported yet' }); continue }
    if (ids.length === 1 && ids[0] === testContactId) { skipped.push({ id: c.campaignId, reason: 'test' }); continue }
    const stream = webinar.has(c.campaignId) ? HISTORY_STREAMS.webinar : HISTORY_STREAMS.other
    const rows = [...new Set(ids)].map((identity) => ({ identity, logical_id: logical, campaign_id: c.campaignId, wix_campaign_id: c.campaignId, stream, at: new Date(at).toISOString(), status: 'accepted', variant: 'wix', profile_id: null }))
    const got = await ledger.reserve(rows)
    recorded.push({ id: c.campaignId, stream, rows: got.length, subject: c.emailSubject })
  }
  return { recorded, skipped }
}
