// sendVerify.js — DURABLE post-send checks of every production marketing send (webinar mails, Cogni slots), run by the
// scheduled function send-verify (every 10 min). It does not depend on any Claude session (Filip 2026-12-02: "the 07:23
// and 19:27 checks must run in the backend, also after the session is closed").
//
// For every Wix campaign that production published (webinar log: status scheduled, not a test, not a dry run;
// marketing_slot_runs: every result with a wixCampaignId) and whose send time is within the last LOOKBACK hours:
//   · reads Wix (campaign: visibility / distribution; statistics: delivered, bounced, notSent, complained),
//   · records the result in Blobs (store "send-verify", key check/<campaignId>, with a short history),
//   · retries every run while the state is transient (scheduled, sending, statistics still counting, Wix unreadable),
//   · raises an alarm (web push + the record) when a send failed, or is still unresolved RESOLVE_MIN after its send time,
//     and an informational one for a high bounce share, a sender that could not be set, or duplicates in the ledger.
// Published (accepted by Wix) is not sent, and sent is not delivered: each is kept apart in the record.
// Nothing here sends, changes or deletes a campaign; no e-mail address is read or stored.

export const VERIFY_CONFIG = Object.freeze({
  lookbackHours: 72,
  /** First check this many minutes after the send time. */
  firstCheckAfterMin: 10,
  /** Still transient this long after the send time → "unresolved" alarm (checks go on). */
  resolveMin: 180,
  /** DISTRIBUTED and delivered + bounced + notSent ≥ this share of the recipients → final. */
  accountedShare: 0.9,
  /** Informational alarm above these shares (of the recipients). */
  bounceShare: 0.05,
  notSentShare: 0.05,
  historyMax: 30,
})

const FAILED_DISTRIBUTION = new Set(['REJECTED', 'FAILED', 'CANCELED', 'CANCELLED', 'SUSPENDED', 'TERMINATED', 'ON_HOLD'])
const ms = (min) => min * 60000

/** Which campaigns to check. webinarLog: the webinar store's log; cogniRuns: marketing_slot_runs rows. */
export function collectExpectations({ webinarLog = [], cogniRuns = [], now = new Date(), config = VERIFY_CONFIG }) {
  const from = now.getTime() - config.lookbackHours * 3600000
  const inWindow = (at) => { const t = Date.parse(at ?? ''); return Number.isFinite(t) && t >= from && t <= now.getTime() + 36 * 3600000 }
  const out = []
  for (const e of webinarLog ?? []) {
    if (e?.status !== 'scheduled' || e.dryRun || e.test || !e.campaignId || !inWindow(e.sendAt)) continue
    out.push({ campaignId: e.campaignId, stream: 'webinar', label: `webinar ${e.date ?? ''} ${e.slot ?? ''}`.trim(), sendAt: e.sendAt, expected: Number.isInteger(e.recipients) ? e.recipients : null, senderProblem: e.sender && e.sender.ok === false ? `${e.sender.expected ?? ''}: ${e.sender.error ?? 'not set'}` : null })
  }
  for (const r of cogniRuns ?? []) {
    if (!inWindow(r?.send_at)) continue
    for (const x of r.detail?.results ?? []) {
      if (!x?.wixCampaignId) continue
      out.push({ campaignId: x.wixCampaignId, stream: 'cogni', slot: r.slot_key, label: `cogni ${r.slot_key} ${x.key ?? ''}`.trim(), sendAt: r.send_at, expected: Number.isInteger(x.recipients) ? x.recipients : null, runStatus: x.status ?? null, senderProblem: null })
    }
  }
  const seen = new Set()
  return out.filter((x) => (seen.has(x.campaignId) ? false : (seen.add(x.campaignId), true)))
}

/**
 * The state of one send. → { state, final, alarm: null | { severity, code, message } , numbers }
 *   state: waiting | scheduled | sending | counting | unreadable | delivered | failed | unresolved
 */
export function classify(exp, campaign, stats, now = new Date(), config = VERIFY_CONFIG) {
  const sendAt = Date.parse(exp.sendAt)
  const age = now.getTime() - sendAt
  const dist = campaign?.distributionStatus ?? null
  const s = stats ?? null
  const n = s ? { delivered: s.delivered ?? 0, bounced: s.bounced ?? 0, notSent: s.notSent ?? 0, complained: s.complained ?? 0, opened: s.opened ?? 0, clicked: s.clicked ?? 0 } : null
  const accounted = n ? n.delivered + n.bounced + n.notSent : null
  const base = { distribution: dist, visibility: campaign?.visibilityStatus ?? null, published: campaign ? campaign.visibilityStatus === 'PUBLISHED' : null, expected: exp.expected, accounted, ...(n ?? {}) }
  const late = age > ms(config.resolveMin)
  if (age < ms(config.firstCheckAfterMin)) return { state: 'waiting', final: false, alarm: null, numbers: base }
  if (!campaign) {
    const alarm = late ? { severity: 'red', code: 'WYSYLKA_NIEROZSTRZYGNIETA', message: `${exp.label}: Wix campaign unreadable ${Math.round(age / 60000)} min after the send time` } : null
    return { state: late ? 'unresolved' : 'unreadable', final: false, alarm, numbers: base }
  }
  if (FAILED_DISTRIBUTION.has(dist) || (dist === 'DRAFT' && age > 0) || campaign.visibilityStatus === 'DRAFT') {
    return { state: 'failed', final: true, alarm: { severity: 'red', code: 'WYSYLKA_AWARIA', message: `${exp.label}: Wix status ${dist ?? campaign.visibilityStatus} after the send time — not sent` }, numbers: base }
  }
  if (dist === 'DISTRIBUTED' && n && (exp.expected ? accounted >= exp.expected * config.accountedShare : n.delivered > 0)) {
    const notes = []
    if (exp.expected && n.bounced / exp.expected > config.bounceShare) notes.push(`bounced ${n.bounced} of ${exp.expected}`)
    if (exp.expected && n.notSent / exp.expected > config.notSentShare) notes.push(`not sent ${n.notSent} of ${exp.expected}`)
    if (n.complained > 0) notes.push(`spam complaints ${n.complained}`)
    const alarm = notes.length ? { severity: 'amber', code: 'WYSYLKA_UWAGA', message: `${exp.label}: delivered ${n.delivered}; ${notes.join(', ')}` } : null
    return { state: 'delivered', final: true, alarm, numbers: base }
  }
  const state = dist === 'DISTRIBUTED' ? 'counting' : dist === 'SCHEDULED' || dist === 'NOT_STARTED' ? 'scheduled' : 'sending'
  const alarm = late ? { severity: 'red', code: 'WYSYLKA_NIEROZSTRZYGNIETA', message: `${exp.label}: still ${state} (${dist ?? 'no status'}) ${Math.round(age / 60000)} min after the send time; delivered ${n?.delivered ?? 'NO DATA'} of ${exp.expected ?? 'NO DATA'}` } : null
  return { state: late ? 'unresolved' : state, final: false, alarm, numbers: base }
}

/**
 * One pass. deps: { wix: { getCampaign, campaignStats }, store: { get(key), set(key, value) }, notify(alarm) , ledgerCounts?(slotKey) }
 * Returns { checked, records } — every record is also stored.
 */
export async function verifySends({ expectations, deps, now = new Date(), config = VERIFY_CONFIG }) {
  const { wix, store, notify = async () => {}, ledgerCounts = null } = deps
  const due = []
  for (const exp of expectations) {
    const prev = await store.get(`check/${exp.campaignId}`)
    if (prev?.final && prev.finalAt && now.getTime() - Date.parse(prev.finalAt) > ms(60)) continue // settled; one more look 1 h after
    due.push({ exp, prev })
  }
  let stats = {}
  const ids = due.filter(({ exp }) => now.getTime() - Date.parse(exp.sendAt) >= ms(config.firstCheckAfterMin)).map(({ exp }) => exp.campaignId)
  if (ids.length) stats = await wix.campaignStats(ids).catch(() => ({}))
  const ledgerBySlot = new Map()
  const records = []
  for (const { exp, prev } of due) {
    const campaign = now.getTime() - Date.parse(exp.sendAt) >= ms(config.firstCheckAfterMin) ? await wix.getCampaign(exp.campaignId).catch(() => null) : null
    const v = classify(exp, campaign, stats[exp.campaignId], now, config)
    const alarms = []
    if (v.alarm) alarms.push(v.alarm)
    if (exp.senderProblem) alarms.push({ severity: 'amber', code: 'NADAWCA_NIE_USTAWIONY', message: `${exp.label}: sender not set (${exp.senderProblem})` })
    if (exp.slot && ledgerCounts && v.final) { // only Cogni expectations carry a slot (ledger rows per logical message)
      if (!ledgerBySlot.has(exp.slot)) ledgerBySlot.set(exp.slot, await ledgerCounts(exp.slot).catch(() => null))
      const l = ledgerBySlot.get(exp.slot)
      if (l?.duplicates > 0) alarms.push({ severity: 'red', code: 'WYSYLKA_DUPLIKATY', message: `${exp.slot}: ${l.duplicates} duplicate ledger rows` })
    }
    if (prev?.state === 'unresolved' && v.state === 'delivered') alarms.push({ severity: 'info', code: 'WYSYLKA_ROZSTRZYGNIETA', message: `${exp.label}: resolved — delivered ${v.numbers.delivered} of ${exp.expected ?? 'NO DATA'}` })
    const history = [...(prev?.history ?? []), { at: now.toISOString(), state: v.state, distribution: v.numbers.distribution, delivered: v.numbers.delivered ?? null, accounted: v.numbers.accounted }].slice(-config.historyMax)
    const notified = new Set(prev?.notified ?? [])
    const fresh = alarms.filter((a) => !notified.has(`${a.code}:${a.severity}`))
    const rec = {
      campaignId: exp.campaignId, stream: exp.stream, label: exp.label, sendAt: exp.sendAt, expected: exp.expected,
      state: v.state, final: v.final, finalAt: v.final ? prev?.finalAt ?? now.toISOString() : null,
      numbers: v.numbers, alarms, attempts: (prev?.attempts ?? 0) + 1,
      firstCheckedAt: prev?.firstCheckedAt ?? now.toISOString(), lastCheckedAt: now.toISOString(),
      notified: [...notified, ...fresh.map((a) => `${a.code}:${a.severity}`)], history,
    }
    for (const a of fresh) await notify(a).catch(() => {})
    await store.set(`check/${exp.campaignId}`, rec)
    records.push(rec)
  }
  return { checked: records.length, records }
}

/** The stored records, newest send first (for the status answer / panel). */
export async function listChecks(store, limit = 30) {
  const keys = await store.list('check/')
  const rows = (await Promise.all(keys.map((k) => store.get(k)))).filter(Boolean)
  return rows.sort((a, b) => String(b.sendAt).localeCompare(String(a.sendAt))).slice(0, limit).map(({ history, notified, ...r }) => r)
}
