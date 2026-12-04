// Netlify Function (v2): campaign-report — the email campaigns of the last 14 days with their results, Cogni apart from the rest.
// GET, behind the Stanley token. ?format=text gives Stanley's answer (the table printed by the server, no model);
// ?compare=1 only changes the wording of the second block (asked about Cogni). The logic is campaignReport.js.

import { withStanleyAuthV2 } from '../shared/auth.js'
import { loadCogniPackage } from '../shared/cogniCampaign.js'
import { statusDb } from '../shared/cogniStatus.js'
import { createWixClient } from '../shared/webinarMailWix.js'
import { campaignReport, reportText } from '../shared/campaignReport.js'

export default withStanleyAuthV2(async (req) => {
  try {
    const env = process.env
    const url = new URL(req.url)
    const [pkg, ledger] = await Promise.all([
      loadCogniPackage(),
      statusDb({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY }).slotRuns(60).then((runs) => ({ runs })).catch((e) => ({ error: String(e?.message ?? e).slice(0, 120) })),
    ])
    const cogniSubjects = new Set(pkg.messages.flatMap((m) => [m.subject_a, m.subject_b]).filter(Boolean).map((s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase()))
    const cogniIds = new Map((ledger.runs ?? []).flatMap((r) => (r.detail?.results ?? []).filter((x) => x.wixCampaignId).map((x) => [x.wixCampaignId, `${r.slot_key.replace(/^C90_/, '')} ${x.key}`])))
    const wix = createWixClient({ apiKey: env.WIX_API_KEY, siteId: env.WIX_SITE_ID })
    const report = await campaignReport({ deps: { wix, cogniIds, cogniSubjects, ledgerError: ledger.error ?? null } })
    const forComparison = url.searchParams.get('compare') === '1'
    const body = url.searchParams.get('format') === 'text' ? { text: reportText(report, { forComparison }) } : report
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e?.message ?? e).slice(0, 300) }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
})
