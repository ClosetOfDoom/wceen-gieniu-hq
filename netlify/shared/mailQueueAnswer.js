// mailQueueAnswer.js — "is there a mail queued for 12:00?", "what mails go out today?", "co jest w kolejce maili?".
//
// Answered WITHOUT the model, from two sources of truth:
//   1. Wix Email Marketing: every PUBLISHED campaign that is SCHEDULED (with its dateScheduled) and the ones sent today.
//      This also covers campaigns published by hand (e.g. the 12:00 invitation of 2026-12-01), which the automat's log does not know.
//   2. The webinar-mail automat (Netlify Blobs + templates): AUTO / PAUZA and the next template of each slot.
// Before this existed the question fell through to the dashboard model, which answered "orders does not exist".

import { norm } from './publisherIntent.js'
import { WEBINAR_MAIL_CONFIG } from './webinarMailConfig.js'
import { nextWakeUp, warsawParts } from './webinarMail.js'

const MAIL = /\b(mail\w*|e-?mail\w*|newsletter\w*|kampani\w*|wysylk\w*|campaign\w*)\b/
// Typos count ("zalplanowanym", 2026-12-01), and so do questions about who sends / who gets it.
const QUEUE = /\b(kolejk\w*|za\w?planowan\w*|adresat\w*|odbiorc\w*|nadawc\w*|recipient\w*|sender\w*|temat\w*|subject\w*|wysl\w*|wyjdzie|wychodz\w*|pojdzie|idzie|ida|queue\w*|queued|scheduled|schedul\w*|send\w*|sent|go(es)? out|o \d{1,2}|at \d{1,2}|dzis\w*|today|jutro|tomorrow|nastepn\w*|next|webinar\w*)\b/
// Inbox questions ("unread mails", "maile od klientów") are not about outgoing campaigns.
const INBOX = /\b(skrzynk\w*|inbox|nieprzeczytan\w*|unread|od klient\w*|from customers|odpowiedz\w* na mail|reply)\b/

export function isMailQueueQuestion(message) {
  const q = norm(message)
  return MAIL.test(q) && QUEUE.test(q) && !INBOX.test(q)
}

const TZ = 'Europe/Warsaw'
const hm = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
const dayOf = (iso) => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(new Date(iso))
function when(iso, today) {
  const d = dayOf(iso)
  if (d === today) return `today at ${hm(iso)}`
  const label = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso))
  return `${label} at ${hm(iso)}`
}

/**
 * deps = { wix: { listRecentCampaigns, getCampaign }, automat(): Promise<adminStatus of webinar-mail-admin>, cogni?(): upcomingCogniSlots() }.
 * Returns the Stanley answer body ({ answerText, speechText, intent: 'webinar_mail', ... }).
 */
export async function answerMailQueue({ deps, message = "", now = new Date(), config = WEBINAR_MAIL_CONFIG }) {
  const today = warsawParts(now).date
  const lines = []
  const gaps = []

  // 1. Wix: what is scheduled, what went out today.
  let scheduled = []
  let sentToday = []
  try {
    const list = await deps.wix.listRecentCampaigns({ limit: 40 })
    const sched = list.filter((c) => c.distributionStatus === 'SCHEDULED')
    const details = await Promise.all(sched.map((c) => deps.wix.getCampaign(c.campaignId).catch(() => null)))
    scheduled = sched
      .map((c, i) => ({ subject: c.emailSubject, at: details[i]?.dateScheduled ?? null, id: c.campaignId }))
      .sort((a, b) => String(a.at).localeCompare(String(b.at)))
    // Sent today = went out today: Wix keeps dateScheduled after the send (07:00), datePublished is when it was set up (06:01).
    const done = list.filter((c) => c.distributionStatus !== 'SCHEDULED' && c.datePublished && dayOf(c.datePublished) >= dayOf(new Date(now.getTime() - 864e5).toISOString()))
    const doneDetails = await Promise.all(done.map((c) => deps.wix.getCampaign(c.campaignId).catch(() => null)))
    sentToday = done
      .map((c, i) => ({ subject: c.emailSubject, at: doneDetails[i]?.dateScheduled ?? c.datePublished }))
      .filter((c) => dayOf(c.at) === today)
      .sort((a, b) => String(a.at).localeCompare(String(b.at)))
  } catch (e) {
    gaps.push(`Wix campaigns (${String(e?.message ?? e).slice(0, 120)})`)
  }

  // The Cogni automat: slots exist in Wix only 32-60 minutes before they go out, so the Wix list alone never shows them.
  let cogni = null
  try { cogni = deps.cogni ? await deps.cogni() : null } catch (e) { gaps.push(`Cogni plan (${String(e?.message ?? e).slice(0, 120)})`) }
  const planned = cogni?.upcoming ?? []

  if (scheduled.length) {
    lines.push(scheduled.length === 1 ? 'Yes, sir. One mail is scheduled in Wix:' : `Yes, sir. ${scheduled.length} mails are scheduled in Wix:`)
    for (const s of scheduled) lines.push(`• ${s.at ? when(s.at, today) : 'time unknown'}: "${s.subject}"`)
  } else if (!gaps.length) {
    lines.push(planned.length ? 'Nothing is scheduled in Wix yet, sir, but the Cogni automat has mails planned (below).' : 'No, sir. Nothing is scheduled in Wix right now.')
  }
  if (planned.length) {
    lines.push('', `Cogni mails planned in the next 14 days (the automat creates each one in Wix 32–60 minutes before it goes out, so none is in the Wix list yet):`)
    for (const p of planned) lines.push(`• ${when(new Date(p.effective).toISOString(), today)}, ${p.slot}, from "${p.from_name}": ${p.subjects.slice(0, 3).map((s) => `"${s}"`).join(' / ')}${p.profiles > 1 ? ` (${p.profiles} segment versions)` : ''}`)
    lines.push(`The Cogni package holds ${cogni.remaining} more slots${cogni.last ? ` up to ${dayOf(new Date(cogni.last).toISOString())}` : ''}. Segments are decided when each slot is published.`)
  }
  if (sentToday.length) {
    lines.push('', 'Already sent today:')
    for (const c of sentToday) lines.push(`• ${hm(c.at)}: "${c.subject}"`)
  }

  // 2. The automat: AUTO / PAUZA and the next template.
  let nextSend = null
  try {
    // deps.automat() = the status of the "Maile webinarowe" tab (adminStatus): { state, nextWakeUp, queues }.
    // It is read through webinar-mail-admin (a v2 function), because Blobs is not available in v1 gieniu-command.
    const status = await deps.automat()
    const state = status?.state ?? {}
    const next = status?.nextWakeUp ? { slot: status.nextWakeUp.slot, at: new Date(status.nextWakeUp.at) } : nextWakeUp(now, config)
    if (next) {
      nextSend = next
      const q = (status?.queues ?? []).find((x) => x.slot === next.slot) ?? { next: null }
      const sendDay = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(next.at)
      const label = next.slot === 'tuesday' ? 'language webinar' : 'memory webinar'
      lines.push('', `Next automatic send (${label}): ${sendDay}, ${config.sendAtLocal}${q.next ? `, "${q.next.subject}"` : ', but the queue is EMPTY'}.`)
      if (q.next) lines.push(`Link: ${config.slots[next.slot].variants[q.nextVariant] ?? config.slots[next.slot].variants.landing}`)
      if (!state.auto) lines.push('AUTO is OFF, so the automat will send nothing until you switch it on in the Webinar mails tab.')
      else if (state.pause) lines.push('PAUZA is ON, so the automat will send nothing until you switch it off.')
    }
  } catch (e) {
    gaps.push(`webinar-mail automat (${String(e?.message ?? e).slice(0, 120)})`)
  }

  // 3. Who sends and who receives. The question is answered FIRST, from the config the automat uses (the sender name is
  //    per webinar and set in Wix right before each publish) — not with Wix's current name, which is simply whatever the
  //    last send set (2026-12-01: asked "the Thursday sender is Marek Szurawski, do you know?", Stanley printed
  //    "Sender name in Wix: Filip Dąbrowski" under the queue status and never answered).
  const q = norm(message ?? '')
  const lead = []
  let leadSpeech = null
  const asksSender = /\b(nadawc\w*|sender\w*|od kogo|from whom|wysyla\w*|sends?)\b/.test(q)
  const asksRecipients = /\b(adresat\w*|odbiorc\w*|recipient\w*|do kogo)\b/.test(q)
  if (asksSender || asksRecipients) {
    const slot = /\b(czwart\w*|thursday|pamie\w*|memory)\b/.test(q) ? 'thursday'
      : /\b(wtor\w*|tuesday|jezyk\w*|language)\b/.test(q) ? 'tuesday'
      : nextSend?.slot ?? 'thursday'
    const label = slot === 'tuesday' ? 'Tuesday (language webinar)' : 'Thursday (memory webinar)'
    const fromName = config.slots[slot].fromName
    let current = null
    let count = null
    try {
      ;[current, count] = await Promise.all([
        deps.wix.getSenderName ? deps.wix.getSenderName() : null,
        deps.wix.countEmailSubscribers ? deps.wix.countEmailSubscribers() : null,
      ])
    } catch (e) {
      gaps.push(`Wix sender / recipients (${String(e?.message ?? e).slice(0, 120)})`)
    }
    if (asksSender) {
      const named = Object.values(config.slots).map((s) => s.fromName).find((n) => q.includes(norm(n)))
      const opener = named && norm(named) !== norm(fromName) ? `No, sir: the ${label} mail is set to go out from "${fromName}", not "${named}".` : `Yes, sir. The ${label} mail goes out from "${fromName}".`
      lead.push(`${opener} The automat sets that sender name in Wix right before it publishes the mail and checks it by reading it back.`)
      if (current && norm(current) !== norm(fromName)) lead.push(`Wix shows "${current}" right now only because the last send set it; it changes to "${fromName}" at the ${slot === 'tuesday' ? 'Tuesday' : 'Thursday'} publish.`)
      leadSpeech = `${opener.startsWith('No') ? 'No, sir.' : 'Yes, sir.'} The ${slot === 'tuesday' ? 'Tuesday' : 'Thursday'} mail goes out from ${fromName}.`
    }
    if (asksRecipients) {
      lead.push(`Recipients of every webinar mail: ${config.audience.name}${Number.isInteger(count) ? `, ${count} contacts now` : ''}.`)
      leadSpeech = leadSpeech ?? `Every webinar mail goes to the e-mail subscribers${Number.isInteger(count) ? `, ${count} contacts now` : ''}, sir.`
    }
    if (/\b(zmie\w*|chang\w*|ustaw\w*|set)\b/.test(q)) lead.push('A mail already published in Wix is changed in the Webinar mails tab (or by Claude in the repo) at least 30 minutes before its send time.')
    lead.push('')
  }

  if (gaps.length) lines.push('', `NO DATA: ${gaps.join('; ')}.`)
  const answerText = [...lead, ...lines].join('\n').trim()
  const first = scheduled[0]
  const speechText = leadSpeech ?? (first
    ? `Yes, sir. ${scheduled.length === 1 ? 'One mail is' : `${scheduled.length} mails are`} scheduled. The first goes out ${first.at ? when(first.at, today) : 'at an unknown time'}.`
    : gaps.length ? 'I could not read the mail queue, sir. The details are on screen.'
      : planned.length ? `Nothing is in Wix yet, sir, but ${planned.length} Cogni mails are planned. The next goes out ${when(new Date(planned[0].effective).toISOString(), today)}.`
        : 'No, sir. Nothing is scheduled in Wix right now.')
  return {
    answerText, speechText, intent: 'webinar_mail', confidence: 1, language: 'en',
    dataSourcesUsed: ['wix-email-marketing', 'webinar-mail', ...(cogni ? ['cogni-package'] : [])], warnings: gaps, llmUsed: false,
    llm: { active: false, provider: null, used: false, model: null },
  }
}
