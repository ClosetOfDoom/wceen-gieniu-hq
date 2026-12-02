// Netlify Scheduled Function: cogni-dispatch — every 5 minutes.
//
// Finds the Cogni slot whose EFFECTIVE send time (cogniConfig.js: Mon / Wed 19:00, Fri 19:15, Sun 10:00, the start on
// 3.12 19:15) is 32–60 minutes away and hands it to cogni-dispatch-background, which plans the slot on fresh Wix
// contacts and publishes it (Wix needs sendAt ≥ 30 min ahead). A slot is claimed once in marketing_slot_runs, so the
// several ticks that see the same slot cannot publish it twice. Past slots are never caught up.

import { loadCogniPackage, buildSlots, dueSlots } from '../shared/cogniCampaign.js'
import { COGNI_CONFIG } from '../shared/cogniConfig.js'
import { TOKEN_HEADER } from '../shared/auth.js'

export default async function handler() {
  if (!COGNI_CONFIG.enabled || process.env.COGNI_PAUSE === '1') return new Response(JSON.stringify({ ok: true, skipped: 'paused' }))
  const now = new Date()
  const due = dueSlots(buildSlots(await loadCogniPackage()), now)
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL
  const fired = []
  for (const s of due) {
    const res = await fetch(`${base}/.netlify/functions/cogni-dispatch-background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [TOKEN_HEADER]: process.env.STANLEY_ACCESS_TOKEN ?? '' },
      body: JSON.stringify({ logical_id: s.logical_id }),
    }).catch((e) => ({ status: 0, error: e.message }))
    fired.push({ logical_id: s.logical_id, effective: s.effective, status: res.status })
  }
  // Once an hour (minute 0–4) and with no slot due: record the sent marketing history in marketing_ledger ahead of time,
  // so the slot run itself only has to add what was sent since.
  if (!due.length && now.getUTCMinutes() < 5) {
    const res = await fetch(`${base}/.netlify/functions/cogni-dispatch-background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [TOKEN_HEADER]: process.env.STANLEY_ACCESS_TOKEN ?? '' },
      body: JSON.stringify({ action: 'sync-history' }),
    }).catch((e) => ({ status: 0, error: e.message }))
    fired.push({ action: 'sync-history', status: res.status })
  }
  if (fired.length) console.log('[cogni-dispatch]', JSON.stringify(fired))
  return new Response(JSON.stringify({ ok: true, fired }), { headers: { 'Content-Type': 'application/json' } })
}

export const config = { schedule: '*/5 * * * *' }
