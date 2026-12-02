// Netlify Function (v2): cogni-status — readiness of the future Cogni slots, the state of every published slot and
// Wix campaign (published / sending / sent / delivered, apart), ledger vs Wix, and the basic results (NO DATA where a
// source is missing, never 0). GET, behind the Stanley token. ?format=text gives Stanley's answer.

import { withStanleyAuthV2 } from '../shared/auth.js'
import { loadCogniPackage } from '../shared/cogniCampaign.js'
import { readCogniPricing, readWsztpOffer, readWsztpBookings } from '../shared/cogniLive.js'
import { cogniStatus, statusDb, statusText } from '../shared/cogniStatus.js'
import { createWixClient } from '../shared/webinarMailWix.js'
import { createKvStore } from '../shared/webinarMailStore.js'
import { listChecks } from '../shared/sendVerify.js'

export default withStanleyAuthV2(async (req) => {
  try {
    const env = process.env
    const [pkg, cogniPricing, wsztpOffer, bookings] = await Promise.all([
      loadCogniPackage(), readCogniPricing(), readWsztpOffer(),
      readWsztpBookings({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY }).catch(() => null),
    ])
    const s = await cogniStatus({
      pkg, wix: createWixClient({ apiKey: env.WIX_API_KEY, siteId: env.WIX_SITE_ID }),
      db: statusDb({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY }), reads: { cogniPricing, wsztpOffer, bookings },
    })
    // The durable send checks (send-verify, every 10 min): newest sends first.
    const blobs = createKvStore('send-verify')
    s.verification = await listChecks({ get: (k) => blobs.getJSON(k), list: (p) => blobs.list(p) }, 20).catch((e) => ({ error: String(e?.message ?? e).slice(0, 160) }))
    const text = new URL(req.url).searchParams.get('format') === 'text'
    return new Response(JSON.stringify(text ? { text: statusText(s) } : s), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e?.message ?? e).slice(0, 300) }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
})
