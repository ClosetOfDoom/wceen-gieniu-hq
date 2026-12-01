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
 * deps = { wix: { listRecentCampaigns, getCampaign }, automat(): Promise<adminStatus of webinar-mail-admin> }.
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

  if (scheduled.length) {
    lines.push(scheduled.length === 1 ? 'Yes, sir. One mail is scheduled in Wix:' : `Yes, sir. ${scheduled.length} mails are scheduled in Wix:`)
    for (const s of scheduled) lines.push(`• ${s.at ? when(s.at, today) : 'time unknown'}: "${s.subject}"`)
  } else if (!gaps.length) {
    lines.push('No, sir. Nothing is scheduled in Wix right now.')
  }
  if (sentToday.length) {
    lines.push('', 'Already sent today:')
    for (const c of sentToday) lines.push(`• ${hm(c.at)}: "${c.subject}"`)
  }

  // 2. The automat: AUTO / PAUZA and the next template.
  try {
    // deps.automat() = the status of the "Maile webinarowe" tab (adminStatus): { state, nextWakeUp, queues }.
    // It is read through webinar-mail-admin (a v2 function), because Blobs is not available in v1 gieniu-command.
    const status = await deps.automat()
    const state = status?.state ?? {}
    const next = status?.nextWakeUp ? { slot: status.nextWakeUp.slot, at: new Date(status.nextWakeUp.at) } : nextWakeUp(now, config)
    if (next) {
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

  // 3. Who sends and who receives — answered from Wix, also when the question asks to change it (a change of a
  //    published campaign is not done from the Q&A: the state is given, and where it is changed).
  if (/\b(adresat\w*|odbiorc\w*|nadawc\w*|recipient\w*|sender\w*)\b/.test(norm(message ?? ''))) {
    try {
      const [sender, count] = await Promise.all([
        deps.wix.getSenderName ? deps.wix.getSenderName() : null,
        deps.wix.countEmailSubscribers ? deps.wix.countEmailSubscribers() : null,
      ])
      lines.push('', `Sender name in Wix: ${sender ?? 'NO DATA'}. Recipients of every webinar mail: ${config.audience.name}${Number.isInteger(count) ? `, ${count} contacts now` : ''}.`)
      lines.push('A published Wix campaign is not changed from here, sir: that is done in the Webinar mails tab (or by Claude in the repo) at least 30 minutes before its send time.')
    } catch (e) {
      gaps.push(`Wix sender / recipients (${String(e?.message ?? e).slice(0, 120)})`)
    }
  }

  if (gaps.length) lines.push('', `NO DATA: ${gaps.join('; ')}.`)
  const answerText = lines.join('\n').trim()
  const first = scheduled[0]
  const speechText = first
    ? `Yes, sir. ${scheduled.length === 1 ? 'One mail is' : `${scheduled.length} mails are`} scheduled. The first goes out ${first.at ? when(first.at, today) : 'at an unknown time'}.`
    : gaps.length ? 'I could not read the mail queue, sir. The details are on screen.' : 'No, sir. Nothing is scheduled in Wix right now.'
  return {
    answerText, speechText, intent: 'webinar_mail', confidence: 1, language: 'en',
    dataSourcesUsed: ['wix-email-marketing', 'webinar-mail'], warnings: gaps, llmUsed: false,
    llm: { active: false, provider: null, used: false, model: null },
  }
}
