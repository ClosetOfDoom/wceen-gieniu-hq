// Netlify Function (Functions API v2): webinar-mail-admin
//
// The API of the "Maile webinarowe" tab (behind the shared password, like every function).
//   GET                               → status: AUTO/PAUZA, queues, send log with CTR, alerts, last run
//   POST { action: 'set-state', auto?, pause? }
//   POST { action: 'ack' }                           acknowledge the last failed run (clears the red alert)
//   POST { action: 'set-registrations', key, value } manual ClickMeeting registrations count
//   POST { action: 'dry-run', slot }                 the whole run for the next wake-up, without publishing
//   POST { action: 'send-test', slot, variant? }     "Wyślij test": the same Create + Publish as production, sendAt now+31 min,
//                                                    to exactly ONE contact (testContactId); any other audience is rejected
//   POST { action: 'draft-save' | 'draft-get' }        a mail Stanley wrote (mailCompose.js), kept until sent
//   POST { action: 'manual-preview', slot, sendAt, draftId? | file? }   what a manual send would do (no Wix write)
//   POST { action: 'manual-send', …, confirm: true }  Stanley's "wyślij" after Filip's yes: the SAME createAndPublish path,
//                                                    subscribers + BEZPIECZNIK ODBIORCY; without confirm: true nothing goes out
//                                                    (test: true → only the one test contact). contacts-all is never an audience.
//
// v2 (export default, Request → Response) like webinar-mail-run: Netlify Blobs with strong consistency needs the v2
// runtime environment (the old v1 handler failed in production with "uncachedEdgeURL" not configured).
// The store comes from createBlobStore() in webinarMailStore.js, the one access path to Blobs.

import { withStanleyAuthV2 } from '../shared/auth.js'
import { adminStatus, adminAction } from '../shared/webinarMailAdmin.js'
import { createWixClient, checkUrl } from '../shared/webinarMailWix.js'
import { createBlobStore } from '../shared/webinarMailStore.js'
import { loadTemplatesWithOverrides } from '../shared/webinarMailTemplates.js'
import { WEBINAR_MAIL_CONFIG } from '../shared/webinarMailConfig.js'

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

export default withStanleyAuthV2(async (req) => {
  let wix
  try {
    wix = createWixClient({ apiKey: process.env.WIX_API_KEY, siteId: process.env.WIX_SITE_ID })
  } catch (e) {
    return json(503, { error: e.message })
  }
  try {
    const store = createBlobStore()
    const deps = { store, wix, checkUrl, loadTemplates: (slot) => loadTemplatesWithOverrides(WEBINAR_MAIL_CONFIG.slots[slot].dir, store) }
    if (req.method === 'GET') return json(200, await adminStatus({ deps }))
    if (req.method !== 'POST') return json(405, { error: 'GET albo POST' })
    let body
    try { body = JSON.parse((await req.text()) || '{}') } catch { return json(400, { error: 'ciało nie jest JSON-em' }) }
    const result = await adminAction({ action: String(body.action ?? ''), body, deps })
    return result.ok ? json(200, result) : json(400, result)
  } catch (e) {
    console.error('[webinar-mail-admin]', e.message)
    return json(500, { error: String(e.message).slice(0, 300) })
  }
})
