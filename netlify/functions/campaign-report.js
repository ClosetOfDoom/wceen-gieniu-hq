// Netlify Function (v2): campaign-report — the email campaigns of the last 14 days with their results, Cogni apart from the rest.
// GET, behind the Stanley token. ?format=text gives Stanley's answer (the table printed by the server, no model);
// ?app=language reports the language app (Językozak AI), by subject only; the default is Cogni. ?compare=1 only changes the wording of the second block. The logic is campaignReport.js.

import { withStanleyAuthV2 } from '../shared/auth.js'
import { loadCogniPackage } from '../shared/cogniCampaign.js'
import { statusDb } from '../shared/cogniStatus.js'
import { createWixClient } from '../shared/webinarMailWix.js'
import { campaignReport, reportText } from '../shared/campaignReport.js'
import { APP } from '../shared/productAliases.js'

export default withStanleyAuthV2(async (req) => {
  try {
    const env = process.env
    const url = new URL(req.url)
    const [pkg, ledger] = await Promise.all([
      loadCogniPackage(),
      statusDb({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY }).slotRuns(60).then((runs) => ({ runs })).catch((e) => ({ error: String(e?.message ?? e).slice(0, 120) })),
    ])
    const subjects = new Set(pkg.messages.flatMap((m) => [m.subject_a, m.subject_b]).filter(Boolean).map((s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase()))
    const ledgerIds = new Map((ledger.runs ?? []).flatMap((r) => (r.detail?.results ?? []).filter((x) => x.wixCampaignId).map((x) => [x.wixCampaignId, `${r.slot_key.replace(/^C90_/, '')} ${x.key}`])))
    const wix = createWixClient({ apiKey: env.WIX_API_KEY, siteId: env.WIX_SITE_ID })
    const app = url.searchParams.get('app') === 'language' ? APP.LANGUAGE : APP.COGNI
    // The Cogni package and slot ledger classify Cogni mails only; for the language app the report goes by subject.
    const own = app === APP.COGNI
    const report = await campaignReport({ app, deps: { wix, ledgerIds: own ? ledgerIds : new Map(), subjects: own ? subjects : new Set(), ledgerError: ledger.error ?? null } })
    const forComparison = url.searchParams.get('compare') === '1'
    const body = url.searchParams.get('format') === 'text' ? { text: reportText(report, { forComparison }) } : report
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e?.message ?? e).slice(0, 300) }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
})
