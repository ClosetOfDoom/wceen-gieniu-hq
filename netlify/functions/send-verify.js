// Netlify Scheduled Function: send-verify — every 10 minutes, the durable check of production marketing sends.
// Replaces the session-bound checks (Filip 2026-12-02): runs whether or not anybody has a Claude session open.
//
//   1. Webinar mails and Cogni slots that Wix should have sent in the last 72 h → read Wix, record, retry transient
//      states, alarm (sendVerify.js).
//   2. A Cogni slot whose send time passed 15+ min ago without a run record (the dispatcher never published it), or whose
//      run ended "partial" → red alarm.
//   3. The webinar automat's own red alerts (MAILE_AWARIA, MAILE_NIE_ODPALILY, MAILE_ODBIORCY, MAILE_KOLEJKA_PUSTA) and the
//      informational MAILE_ODBIORCY_WZROST → pushed once per day and code.
// Alarms go out as web push with text (stanleyPush.notifyAlert) and are kept in Blobs (store "send-verify"); every run
// logs one summary line. Nothing here sends, changes or deletes a campaign.

import { collectExpectations, verifySends } from '../shared/sendVerify.js'
import { createWixClient } from '../shared/webinarMailWix.js'
import { createBlobStore, createKvStore } from '../shared/webinarMailStore.js'
import { statusDb } from '../shared/cogniStatus.js'
import { loadCogniPackage, buildSlots } from '../shared/cogniCampaign.js'
import { healthSummary } from '../shared/webinarMailAdmin.js'
import { loadTemplatesWithOverrides } from '../shared/webinarMailTemplates.js'
import { WEBINAR_MAIL_CONFIG } from '../shared/webinarMailConfig.js'
import { notifyAlert } from '../shared/stanleyPush.js'

export const config = { schedule: '*/10 * * * *' }

const WEBINAR_PUSHED = new Set(['MAILE_AWARIA', 'MAILE_NIE_ODPALILY', 'MAILE_ODBIORCY', 'MAILE_KOLEJKA_PUSTA', 'MAILE_ODBIORCY_WZROST'])

export default async function handler() {
  const now = new Date()
  const env = process.env
  const blobs = createKvStore('send-verify')
  const store = {
    get: (k) => blobs.getJSON(k).catch(() => null),
    set: (k, v) => blobs.setJSON(k, v),
    list: (prefix) => blobs.list(prefix),
  }
  const kv = createKvStore()
  const push = async (a) => {
    const title = a.severity === 'red' ? `ALARM: ${a.code}` : a.severity === 'amber' ? `Warning: ${a.code}` : `Update: ${a.code}`
    const r = await notifyAlert(kv, { title, body: a.message, tag: `send-verify-${a.code}` }).catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }))
    await blobs.setJSON(`alarm/${now.toISOString()}_${a.code}`, { ...a, at: now.toISOString(), push: r }).catch(() => {})
    console.log('[send-verify] alarm', JSON.stringify({ code: a.code, severity: a.severity, message: a.message, push: r }))
  }
  const once = async (key, alarm) => {
    if (await store.get(key)) return
    await store.set(key, { at: now.toISOString() })
    await push(alarm)
  }
  const summary = { at: now.toISOString() }
  try {
    const wix = createWixClient({ apiKey: env.WIX_API_KEY, siteId: env.WIX_SITE_ID })
    const db = statusDb({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY })
    const webinarStore = createBlobStore()
    const [webinarLog, cogniRuns] = await Promise.all([
      webinarStore.getLog().catch((e) => { summary.webinarLogError = String(e?.message ?? e).slice(0, 160); return [] }),
      db.slotRuns(40).catch((e) => { summary.cogniRunsError = String(e?.message ?? e).slice(0, 160); return [] }),
    ])
    if (summary.webinarLogError || summary.cogniRunsError) await once(`readerr/${now.toISOString().slice(0, 13)}`, { severity: 'red', code: 'KONTROLA_BEZ_DANYCH', message: `send-verify could not read: ${[summary.webinarLogError, summary.cogniRunsError].filter(Boolean).join('; ')}` })

    // 1. Every published send.
    const expectations = collectExpectations({ webinarLog, cogniRuns, now })
    const r = await verifySends({ expectations, deps: { wix, store, notify: push, ledgerCounts: (slot) => db.ledgerCounts(slot) }, now })
    summary.checked = r.records.map((x) => [x.label, x.state, x.numbers?.delivered ?? null, x.expected])

    // 2. Cogni slots that should have been published.
    const pkg = await loadCogniPackage()
    const runs = new Map(cogniRuns.map((x) => [x.slot_key, x]))
    for (const s of buildSlots(pkg)) {
      const age = now.getTime() - Date.parse(s.effective)
      if (age < 15 * 60000 || age > 72 * 3600000) continue
      const run = runs.get(s.logical_id)
      if (!run && !summary.cogniRunsError) await once(`missing/${s.logical_id}`, { severity: 'red', code: 'WYSYLKA_BRAK', message: `Cogni ${s.logical_id} (${s.effective}): no publish record — the slot did not go out` })
      else if (run && run.status !== 'published') await once(`run/${s.logical_id}/${run.status}`, { severity: 'red', code: 'WYSYLKA_CZESCIOWA', message: `Cogni ${s.logical_id}: run ${run.status} — ${(run.detail?.results ?? []).filter((x) => x.status !== 'accepted' && x.status !== 'skipped').map((x) => `${x.key}: ${x.status}${x.error ? ` (${String(x.error).slice(0, 80)})` : ''}`).join('; ') || 'see the run record'}` })
    }

    // 3. The webinar automat's own alerts.
    const h = await healthSummary({ deps: { store: webinarStore, wix, loadTemplates: (slot) => loadTemplatesWithOverrides(WEBINAR_MAIL_CONFIG.slots[slot].dir, webinarStore) }, build: 'send-verify', now }).catch(() => null)
    const day = now.toISOString().slice(0, 10)
    for (const code of h?.alarmy ?? []) {
      if (!WEBINAR_PUSHED.has(code)) continue
      await once(`webinar/${day}/${code}`, { severity: code === 'MAILE_ODBIORCY_WZROST' ? 'amber' : 'red', code, message: `Webinar mails: ${code} (see the webinar panel)` })
    }
    summary.webinarAlarms = h?.alarmy ?? null
  } catch (e) {
    summary.error = String(e?.message ?? e).slice(0, 300)
    await once(`crash/${now.toISOString().slice(0, 13)}`, { severity: 'red', code: 'KONTROLA_AWARIA', message: `send-verify failed: ${summary.error}` }).catch(() => {})
  }
  await blobs.setJSON('last-run', summary).catch(() => {})
  console.log('[send-verify]', JSON.stringify(summary))
  return new Response(null, { status: 204 })
}
