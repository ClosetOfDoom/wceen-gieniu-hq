// campaignReport.js — "how did the email campaigns go?" / "what about the Cogni campaigns?": the table Stanley prints.
//
// ONE source for campaign figures: the Wix Email Marketing client (webinarMailWix.js: listRecentCampaigns, campaignStats —
// the same reads send-verify uses). The server prints the table; no model is involved, so no figure is invented and no
// template refusal can replace it. Which app a campaign belongs to is asked of productAliases.js (one dictionary).
//
// Which campaign belongs to the app asked about (the key is shown in the answer, never guessed):
//   ledger  — the campaign id is in a Cogni slot run (marketing_slot_runs): certain. Only Cogni has such a ledger.
//   subject — the subject is a mail subject of the Cogni package, or names the app: by subject, approximate.
//   everything else is "other" (webinars, manual mails).
// NO DATA only when Wix returned no campaign at all in the window; then it names the source and the window.

import { APP, APP_NAME, mentionsCogni, mentionsLanguageApp } from './productAliases.js'
import { norm } from './publisherIntent.js'

export const REPORT_DAYS = 14
const LIST_LIMIT = 100
const TEST_MAX_DELIVERED = 2 // sender / segment tests go to one contact

export const MAIL = /\b(e?-?mail\w*|newsletter\w*|kampani\w*|campaign\w*|wysylk\w*|wiadomosc\w*)\b/
const RESULTS = /\b(results?|stats?|statistics|performance|how did|how are|how (?:\w+ )?(?:go|went)|wynik\w*|jak (?:poszl\w*|wypadl\w*)|otwar\w*|klikn\w*|open rates?|opens|clicks?|ctr|doreczen\w*|delivered|deliverability|bounce\w*|odbi[cjt]\w*)\b/
const INBOX = /\b(skrzynk\w*|inbox|nieprzeczytan\w*|unread|od klient\w*|from customers)\b/

/** "how did the email campaigns go?", "jak poszły maile", "email stats": a question about RESULTS of sent mails (not the queue, not a send). */
export function isCampaignResultsQuestion(message) {
  const q = norm(message)
  return MAIL.test(q) && RESULTS.test(q) && !INBOX.test(q)
}

/** A question about the Cogni app's mail campaigns in any spelling ("…our application cognate") — whatever else it asks. */
export function isCogniCampaignQuestion(message) {
  return mentionsCogni(message) && MAIL.test(norm(message))
}

/** The same for the language app (Językozak AI). */
export function isLanguageAppCampaignQuestion(message) {
  return mentionsLanguageApp(message) && MAIL.test(norm(message))
}

const APPS = {
  [APP.COGNI]: { name: APP_NAME[APP.COGNI], matches: mentionsCogni, tell: 'Cogni' },
  [APP.LANGUAGE]: { name: APP_NAME[APP.LANGUAGE], matches: mentionsLanguageApp, tell: 'Językozak AI' },
}

const fold = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
const day = (iso) => String(iso ?? '').slice(0, 10)
const pct = (a, b) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—')
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** { ledgerIds: Map(wixCampaignId → label), subjects: Set, matches(subject) } → a classifier for one listed campaign. */
export function classifier({ ledgerIds = new Map(), subjects = new Set(), matches = mentionsCogni } = {}) {
  return (c) => {
    if (ledgerIds.has(c.campaignId)) return { inApp: true, key: 'ledger', label: ledgerIds.get(c.campaignId) }
    if (subjects.has(fold(c.emailSubject)) || matches(c.emailSubject)) return { inApp: true, key: 'subject', label: null }
    return { inApp: false, key: null, label: null }
  }
}

/**
 * deps = { wix: { listRecentCampaigns, campaignStats }, ledgerIds?, subjects?, ledgerError? }, app = APP.COGNI | APP.LANGUAGE.
 * → { app, source, window, truncated, ledgerError, rows[], inApp: totals, other: totals } or { noData, source, window }.
 */
export async function campaignReport({ deps, now = new Date(), days = REPORT_DAYS, app = APP.COGNI }) {
  const to = now.toISOString()
  const from = new Date(now.getTime() - days * 864e5).toISOString()
  const source = 'Wix Email Marketing'
  const list = await deps.wix.listRecentCampaigns({ limit: LIST_LIMIT })
  const inWindow = list.filter((c) => (c.datePublished && c.datePublished >= from && c.datePublished <= to) || c.distributionStatus === 'SCHEDULED')
  if (!inWindow.length) return { noData: true, source, window: { from, to } }
  const oldest = list.reduce((m, c) => (c.datePublished && c.datePublished < m ? c.datePublished : m), to)
  const truncated = list.length >= LIST_LIMIT && oldest >= from // the list may not reach back to the start of the window
  const stats = await deps.wix.campaignStats(inWindow.map((c) => c.campaignId))
  const classify = classifier({ ...deps, matches: APPS[app].matches })
  const rows = inWindow.map((c) => {
    const st = stats[c.campaignId] ?? null
    const k = classify(c)
    const delivered = st?.delivered ?? null
    return {
      campaignId: c.campaignId, subject: c.emailSubject, date: c.datePublished, status: c.distributionStatus,
      inApp: k.inApp, key: k.key, label: k.label,
      sent: st ? delivered + (st.bounced ?? 0) + (st.notSent ?? 0) : null, delivered, opened: st?.opened ?? null, clicked: st?.clicked ?? null, bounced: st?.bounced ?? null, complained: st?.complained ?? null,
      test: !k.label && delivered !== null && delivered <= TEST_MAX_DELIVERED && c.distributionStatus !== 'SCHEDULED',
    }
  }).sort((a, b) => String(b.date).localeCompare(String(a.date)))
  const sum = (rs) => rs.reduce((t, r) => ({ campaigns: t.campaigns + 1, sent: t.sent + (r.sent ?? 0), delivered: t.delivered + (r.delivered ?? 0), opened: t.opened + (r.opened ?? 0), clicked: t.clicked + (r.clicked ?? 0), bounced: t.bounced + (r.bounced ?? 0) }), { campaigns: 0, sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0 })
  const real = rows.filter((r) => !r.test)
  return {
    app, source, window: { from, to }, truncated, ledgerError: deps.ledgerError ?? null, rows,
    inApp: sum(real.filter((r) => r.inApp)), other: sum(real.filter((r) => !r.inApp)),
    tests: { campaigns: rows.filter((r) => r.test).length, inApp: rows.filter((r) => r.test && r.inApp).length },
  }
}

const n = (v) => (v === null || v === undefined ? 'NO DATA' : String(v))
const rowLine = (r) => `| ${day(r.date)} | ${r.label ? `${cut(r.subject, 44)} [${r.label}]` : cut(r.subject, 62)} | ${r.status === 'SCHEDULED' ? 'scheduled' : n(r.sent)} | ${n(r.delivered)} | ${r.delivered === null ? 'NO DATA' : `${r.opened} (${pct(r.opened, r.delivered)})`} | ${n(r.clicked)} | ${n(r.bounced)} |`
const HEAD = '| date | campaign | sent | delivered | opened | clicked | bounced |'
const totalLine = (name, t) => `${name}: ${t.campaigns} campaigns · sent ${t.sent} · delivered ${t.delivered} · opened ${t.opened} (${pct(t.opened, t.delivered)}) · clicked ${t.clicked} · bounced ${t.bounced}`

/** The English text Stanley says (the table is printed here, by the server). The asked app first; forComparison only changes the second title. */
export function reportText(r, { forComparison = false, days = REPORT_DAYS } = {}) {
  if (r.noData) return `NO DATA: ${r.source} returned no campaigns published between ${day(r.window.from)} and ${day(r.window.to)} (last ${days} days), sir.`
  const a = APPS[r.app ?? APP.COGNI]
  const c = r.inApp ?? r.cogni, o = r.other
  const L = [`Last ${days} days: ${a.name} ${c.campaigns} campaigns, ${c.delivered} delivered, ${pct(c.opened, c.delivered)} opened, ${c.clicked} clicks, ${c.bounced} bounced; other ${o.campaigns} campaigns, ${o.delivered} delivered, ${pct(o.opened, o.delivered)} opened, ${o.clicked} clicks.`,
    `Email campaigns, last ${days} days (${day(r.window.from)} to ${day(r.window.to)}, source: ${r.source}). Wix gives no separate sent total: sent = delivered + bounced + not sent.`]
  const viaSubject = r.rows.some((x) => x.inApp && x.key === 'subject')
  if (r.app === APP.LANGUAGE) L.push(`${a.name} = the subject names the app (approximate: there is no ${a.name} slot ledger, so a campaign that does not name it in the subject is counted under "other").`)
  else L.push(r.ledgerError
    ? `${a.name} is told apart by subject only (the slot ledger could not be read: ${r.ledgerError}) — the split is approximate.`
    : `${a.name} = the campaign is in a ${a.name} slot run (certain)${viaSubject ? `, or its subject is a ${a.name} mail subject / names ${a.name} (approximate, only the rows without a [slot] tag)` : ''}.`)
  if (r.truncated) L.push('The Wix list may not reach back to the start of the window: older campaigns could be missing.')
  const real = r.rows.filter((x) => !x.test)
  const block = (title, totalName, rs, totals) => {
    L.push('', title, HEAD)
    if (!rs.length) L.push('(none in this window)')
    for (const x of rs) L.push(rowLine(x))
    if (rs.length) L.push(totalLine(totalName, totals))
  }
  block(`${a.name.toUpperCase()} campaigns`, `${a.name} total`, real.filter((x) => x.inApp), c)
  block(forComparison ? 'OTHER campaigns (webinars and the rest, for comparison)' : 'OTHER campaigns (webinars and the rest)', 'Other total', real.filter((x) => !x.inApp), o)
  if (r.tests.campaigns) L.push('', `Not counted: ${r.tests.campaigns} test campaigns of 1–${TEST_MAX_DELIVERED} recipients (${r.tests.inApp ?? r.tests.cogni} of them ${a.name} sender / segment tests).`)
  L.push('', r.app === APP.LANGUAGE
    ? `Sales: NO DATA per campaign — orders carry no mail-campaign source, so I attribute no ${a.name} revenue to these mails (ask for ${a.name} sales and I read the orders).`
    : `Sales: NO DATA — Wix shows 0 zł for these campaigns and no ${a.name} billing source is connected here, so I attribute no revenue to them.`)
  return L.join('\n')
}
