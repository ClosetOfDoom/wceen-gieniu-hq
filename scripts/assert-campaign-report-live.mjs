#!/usr/bin/env node
// Live check: "what about the email campaigns for the Cogni app?" is answered with the Wix figures, never a NO DATA template.
//
//   $env:STANLEY_ACCESS_TOKEN = "<the password>"          (the value is never printed)
//   npm run assert:campaign-report-live [-- https://elegant-kelpie-6fdfc8.netlify.app]
//
//   1. asks the deployed gateway the Cogni questions (PL / EN / "cognate" as speech-to-text wrote it / "jak poszły maile"),
//      prints the answers, and checks each is the server-printed table with intent webinar_mail, not a refusal;
//   2. reads the campaigns of the last 14 days DIRECTLY from the Wix REST API (WIX_API_KEY + WIX_SITE_ID from the environment
//      or .env) and checks that every campaign with more than 2 recipients appears in the answer with its delivered
//      figure on its own line. Without the Wix keys step 2 is skipped (said so).
// Exit 1 on any failure. Nothing is changed anywhere: only reads.

import { readFileSync } from 'node:fs'
import { stanleyHeaders, explainAuth } from './_stanleyHeaders.mjs'

const base = (process.argv[2] ?? 'https://elegant-kelpie-6fdfc8.netlify.app').replace(/\/+$/, '')
let failures = 0
const fail = (m) => { console.error('  FAIL', m); failures++ }
const pass = (m) => console.log('  pass', m)

for (const f of ['.env.local', '.env']) {
  try { for (const l of readFileSync(f, 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*(WIX_API_KEY|WIX_SITE_ID)\s*=\s*"?([^"]*)"?\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2] } } catch { /* no file */ }
}

async function ask(message) {
  const res = await fetch(`${base}/.netlify/functions/gieniu-command`, {
    method: 'POST', headers: stanleyHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ message, context: { history: [] } }), signal: AbortSignal.timeout(60000),
  })
  if (!res.ok) throw new Error(`gieniu-command ${res.status}${explainAuth(res.status)}`)
  return res.json()
}

async function wixDirect() {
  const { WIX_API_KEY: key, WIX_SITE_ID: site } = process.env
  if (!key || !site) return null
  const get = async (path) => { const r = await fetch(`https://www.wixapis.com${path}`, { headers: { Authorization: key, 'wix-site-id': site } }); if (!r.ok) throw new Error(`Wix ${path.split('?')[0]} ${r.status}`); return r.json() }
  const list = (await get('/email-marketing/v1/campaigns?paging.limit=100&visibilityStatuses=PUBLISHED')).campaigns ?? []
  const from = new Date(Date.now() - 14 * 864e5).toISOString()
  const inWindow = list.filter((c) => (c.publishingData?.datePublished ?? '') >= from)
  const q = inWindow.map((c) => `campaignIds=${c.campaignId}`).join('&')
  const stats = Object.fromEntries(((await get(`/email-marketing/v1/campaigns/statistics?${q}`)).statistics ?? []).map((s) => [s.campaignId, s.email ?? {}]))
  return inWindow.map((c) => ({ subject: c.emailSubject ?? c.title ?? '', delivered: stats[c.campaignId]?.delivered ?? 0 }))
}

const QUESTIONS = [
  "what's about email campaigns that we prepared for promotion of our application cognate",
  'what about the email campaigns for the Cogni app',
  'kampanie mailowe na aplikację Cogni',
  'jakie kampanie na aplikację Cogni poszły',
  'jak poszły maile',
]

try {
  const direct = await wixDirect()
  for (const [i, q] of QUESTIONS.entries()) {
    console.log(`${i + 1}. "${q}"`)
    const a = await ask(q)
    console.log(a.answerText.split('\n').map((l) => '   ' + l).join('\n'))
    if (a.intent === 'webinar_mail') pass('answered by the campaign path (intent webinar_mail)'); else fail(`intent was ${a.intent}`)
    if (/^\| date \| campaign \| sent \| delivered \| opened \| clicked \| bounced \|$/m.test(a.answerText)) pass('server-printed table'); else fail('no campaign table')
    if (/say which figure you need|none of my sources/.test(a.answerText)) fail('template refusal in the answer'); else pass('no template refusal')
    if (/^NO DATA/.test(a.answerText)) console.log('  note  NO DATA: ' + a.answerText.split('\n')[0] + ' (only valid when Wix really has no campaign in the window)')
    if (/Sales: NO DATA/.test(a.answerText)) pass('one sentence on sales attribution'); else fail('no sales attribution sentence')
    if (i === 0) {
      if (!direct) console.log('  skip  Wix keys not in the environment: figures not compared with the API')
      else {
        const lines = a.answerText.split('\n')
        for (const c of direct.filter((d) => d.delivered > 2)) {
          const line = lines.find((l) => l.startsWith('|') && l.includes(c.subject.slice(0, 40)) && new RegExp(`\\| ${c.delivered} \\|`).test(l))
          if (line) pass(`"${c.subject.slice(0, 40)}" delivered ${c.delivered} = the API`); else fail(`"${c.subject.slice(0, 40)}" delivered ${c.delivered} (API) not in the answer`)
        }
      }
    }
  }
} catch (e) {
  fail(String(e?.message ?? e))
}
console.log(failures ? `\n${failures} FAILED` : '\nall good')
process.exit(failures ? 1 : 0)
