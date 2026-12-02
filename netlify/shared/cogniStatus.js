// cogniStatus.js — the Cogni campaign's status and basic results, from the sources themselves.
//
// Per slot run (marketing_slot_runs) and per Wix campaign: PUBLISHED (accepted by Wix for the given time) is not SENT,
// and SENT is not DELIVERED — each is read from Wix (visibility / distribution status, mailsSent, delivered) and
// shown apart. The ledger is compared with Wix (recipients per campaign) and checked for duplicates.
// Results are split and never default to 0: paid Cogni subscriptions and bonus-year activations have no source we
// can read → "NO DATA"; WSZTP 2027 bookings and payments come from orders (paid amounts, deposits apart).

import { cogniReadiness } from './cogniReadiness.js'

const nd = (why) => ({ value: null, noData: why })

export async function cogniStatus({ pkg, wix, db, reads, now = new Date() }) {
  const account = await (typeof wix.accountDetails === 'function' ? wix.accountDetails() : Promise.reject(new Error('no account read'))).catch((e) => ({ status: 'UNREADABLE ' + e.message }))
  const readiness = cogniReadiness({ pkg, now, ...reads, account })
  const runs = await db.slotRuns(20)
  const slots = []
  for (const run of runs) {
    const results = run.detail?.results ?? []
    const ledger = await db.ledgerCounts(run.slot_key)
    const campaigns = []
    for (const r of results) {
      if (!r.wixCampaignId) { campaigns.push({ key: r.key, status: r.status, error: r.error ?? null }); continue }
      const c = await wix.getCampaign(r.wixCampaignId).catch(() => null)
      campaigns.push({
        key: r.key, wixCampaignId: r.wixCampaignId, from: r.from ?? null, subject: r.subject ?? null,
        ledgerRecipients: r.recipients ?? null, published: c ? c.visibilityStatus === 'PUBLISHED' : null,
        distribution: c?.distributionStatus ?? 'NO DATA', sent: c?.mailsSent ?? null, delivered: c?.delivered ?? null,
        error: r.error ?? null,
      })
    }
    slots.push({ logical_id: run.slot_key, sendAt: run.send_at, run: run.status, ledger, campaigns })
  }
  const bookings = await db.wsztpPayments().catch((e) => ({ error: String(e?.message ?? e).slice(0, 160) }))
  return {
    checkedAt: now.toISOString(),
    readiness,
    slots,
    results: {
      paidCogniSubscriptions: nd('no Cogni billing source (Stripe / the app) is connected'),
      bonusYearActivations: nd('no Cogni activation source is connected; a bonus year is not a paid Cogni sale'),
      wsztpBookings2027: bookings.error ? nd(bookings.error) : { value: bookings.bookings, deposits: bookings.deposits, fullPayments: bookings.full },
      paymentsReceived: bookings.error ? nd(bookings.error) : { value: bookings.paid, currency: 'PLN', note: 'paid amounts in orders only; a deposit is not 3450 zł received' },
    },
  }
}

/** Supabase reads for the status (service role). */
export function statusDb({ url, serviceKey, fetchImpl = fetch }) {
  const get = async (q) => {
    const res = await fetchImpl(`${url}/rest/v1/${q}`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } })
    if (!res.ok) throw new Error(`Supabase ${res.status}`)
    return res.json()
  }
  return {
    slotRuns: (n) => get(`marketing_slot_runs?stream=eq.cogni&order=send_at.desc&limit=${n}`),
    async ledgerCounts(logicalId) {
      const rows = await get(`marketing_ledger?select=identity,status,campaign_id&logical_id=eq.${encodeURIComponent(logicalId)}`)
      const byStatus = {}
      for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1
      const ids = new Set(rows.map((r) => r.identity))
      return { rows: rows.length, uniqueContacts: ids.size, duplicates: rows.length - ids.size, byStatus }
    },
    async wsztpPayments() {
      const rows = await get(`orders?select=email,amount&source=eq.wix&payment_status=ilike.paid&product_name_raw=ilike.*Szko*Treningu*Pami*2027*`)
      const emails = new Set(rows.map((r) => String(r.email ?? '').toLowerCase()))
      return { bookings: emails.size, deposits: rows.filter((r) => Number(r.amount) === 1250).length, full: rows.filter((r) => Number(r.amount) >= 3450).length, paid: rows.reduce((s, r) => s + (Number(r.amount) || 0), 0) }
    },
  }
}

/** Plain text for Stanley (English, like all of Stanley's answers). */
export function statusText(s) {
  const L = []
  L.push(s.readiness.ok ? 'Cogni campaign: ready — no blocking issue for the future slots.' : 'Cogni campaign: ALARM — future slots cannot all go out:')
  for (const i of s.readiness.issues) L.push(`• ${i}`)
  if (s.readiness.nextSlot) L.push(`Next slot: ${s.readiness.nextSlot.logical_id} at ${s.readiness.nextSlot.effective} from "${s.readiness.nextSlot.from_name}".`)
  for (const sl of s.slots.slice(0, 3)) {
    L.push('', `${sl.logical_id} (${sl.sendAt}) — run ${sl.run}; ledger ${sl.ledger.uniqueContacts} contacts, duplicates ${sl.ledger.duplicates}, ${JSON.stringify(sl.ledger.byStatus)}`)
    for (const c of sl.campaigns) L.push(`  ${c.key}: ${c.wixCampaignId ?? '—'} · published ${c.published ?? 'NO DATA'} · ${c.distribution} · sent ${c.sent ?? 'NO DATA'} · delivered ${c.delivered ?? 'NO DATA'}${c.error ? ` · error: ${c.error}` : ''}`)
  }
  if (Array.isArray(s.verification) && s.verification.length) {
    L.push('', 'Send checks (send-verify, every 10 min):')
    for (const c of s.verification.slice(0, 8)) L.push(`  ${c.label} (${c.sendAt}): ${c.state}${c.final ? '' : ' — still checking'} · delivered ${c.numbers?.delivered ?? 'NO DATA'} of ${c.expected ?? 'NO DATA'} · bounced ${c.numbers?.bounced ?? 'NO DATA'}${(c.alarms ?? []).length ? ` · ALARM ${c.alarms.map((x) => x.code).join(', ')}` : ''}`)
  }
  const r = s.results
  const v = (x, unit = '') => (x.noData ? `NO DATA (${x.noData})` : `${x.value}${unit}`)
  L.push('', 'Results:', `• paid Cogni subscriptions: ${v(r.paidCogniSubscriptions)}`, `• WSZTP 2027 bookings: ${v(r.wsztpBookings2027)}${r.wsztpBookings2027.noData ? '' : ` (deposits ${r.wsztpBookings2027.deposits}, full payments ${r.wsztpBookings2027.fullPayments})`}`, `• payments received (WSZTP 2027): ${v(r.paymentsReceived, ' PLN')}`, `• bonus-year activations: ${v(r.bonusYearActivations)}`)
  return L.join('\n')
}
