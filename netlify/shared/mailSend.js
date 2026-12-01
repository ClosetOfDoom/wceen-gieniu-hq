// mailSend.js — "wyślij maila z value do wszystkich w bazie z zaproszeniem ostatecznym na webinar o 18" — Stanley SENDS.
//
// Filip 2026-12-01: when he says send, Stanley does it; it may ask about the subject or the content, and it shows the
// mail in the panel (text, subject, sender…), as HTML made for the Wix HTML editor.
//   1. command → Stanley WRITES a new mail for the right webinar (webinarFacts.js: Tue 18:00 language, Thu 18:00 memory;
//      on a webinar day before 18:00 "dziś" means today's), saves it as a draft and shows the preview: when, to how many,
//      from whom, the link, three subjects, the text, and the rendered mail (mailPreview → the panel card).
//      "… z kolejki" uses the next queued template instead.
//   2. "wyślij" / "tak" (subject 1), "wyślij 2" / "3" (another subject), "nie" (drop), "wyślij test" (to the test
//      contact), or any change ("krócej", "dodaj …", "zmień ton") → a rewritten draft and a new preview.
//   A mass send never happens without step 1 shown and an explicit yes in step 2. The send itself goes through
//   webinar-mail-admin (manual-send, confirm: true): the same publication path and safeguards as the 06:00 run.

import { norm } from './publisherIntent.js'
import { WEBINAR_MAIL_CONFIG } from './webinarMailConfig.js'
import { validateSubject, warsawParts, warsawLocalToUtc } from './webinarMail.js'
import { WEBINARS, webinarForMessage } from './webinarFacts.js'
import { composeMail } from './mailCompose.js'

const SEND = /(^|\s)(wyslij\w*|wyslac|rozeslij\w*|pusc|nadaj|zaplanuj wysylk\w*)(\s|$)|\bsend (the|a|an|it|this|that|out|now|today|tomorrow)\b|^send\b/
const MAILISH = /\b(mail\w*|e-?mail\w*|newsletter\w*|kampani\w*|campaign\w*|webinar\w*|zaproszeni\w*|przypomnieni\w*|reminder|invitation|wiadomosc\w*|message)\b/
const FROM_QUEUE = /\b(z kolejki|kolejk\w*|szablon\w*|queued|template)\b/
const EDIT = /\b(zmie\w*|zmien\w*|popraw\w*|krocej|krotsz\w*|dluz\w*|dodaj\w*|usun\w*|bez|inaczej|wiecej|mniej|temat\w*|tresc\w*|ton\w*|ciepl\w*|mocniej|lepiej|zamiast|niech|shorter|longer|add|remove|change|rewrite)\b/

export function isSendCommand(message) {
  const q = norm(message)
  return SEND.test(q) && MAILISH.test(q)
}

const OFFER = /\[SEND OFFER slot=(tuesday|thursday) (file|draft)=([^\]\s]+) at=([0-9TZ:.-]+)\]/

/** The open send offer in the last assistant message: { slot, kind: 'file'|'draft', ref, at, options[] } or null. */
export function openSendOffer(history = []) {
  const last = [...history].reverse().find((m) => m.role === 'assistant')
  const mark = last?.content?.match(OFFER)
  if (!mark) return null
  const options = [...last.content.matchAll(/^\s*([123])\.\s+"([^"]+)"/gm)].map((m) => m[2])
  return { slot: mark[1], kind: mark[2], ref: mark[3], at: mark[4], options }
}

/** Answer to an offer: { go: true, option } | { go: false } | { test: true } | null (not a yes / no). */
export function confirmation(message) {
  const q = norm(message).replace(/[.!?,]/g, ' ').replace(/\s+/g, ' ').trim()
  if (/^(nie|no|anuluj|cancel|stop|nie wysylaj|don t send|dont send|zostaw)\b/.test(q)) return { go: false }
  if (/\btest\w*\b/.test(q) && /^(wyslij|send|zrob|puść|pusc|daj)\b/.test(q)) return { test: true }
  const num = q.match(/^(?:(?:wyslij|send|tak|yes|ok|opcja|option|temat|subject|numer|nr)\s*)*([123])(?:\s.*)?$/)
  if (num) return { go: true, option: Number(num[1]) }
  if (/^(wyslij|wysylaj|send|tak|yes|ok|okej|potwierdzam|go|dawaj|lec)( (to|go|teraz|now|it))?$/.test(q)) return { go: true, option: 1 }
  return null
}

const MIN_LEAD_MIN = 31

/** When to send: "teraz"/none → now + 31 min; "o 12", "at 12:30" (today, or "jutro"/"tomorrow"). → { at, note } | { error } */
export function parseSendTime(message, now = new Date()) {
  const q = norm(message)
  const earliest = new Date(Math.ceil((now.getTime() + MIN_LEAD_MIN * 60000) / 60000) * 60000)
  // "webinar o 18" names the webinar, not the send time: a time counts only when it is not right after "webinar".
  const cleaned = q.replace(/\bwebinar\w*\s+(?:o|at)\s+\d{1,2}(?:[:.]\d{2})?/g, ' ').replace(/\bna\s+(?:godz\w*\s+)?18(?::00)?\b/g, ' ')
  const t = cleaned.match(/\b(?:o|at)\s+(\d{1,2})(?:[:.](\d{2}))?\b/) ?? cleaned.match(/\b(\d{1,2}):(\d{2})\b/)
  if (!t) return { at: earliest, note: 'as soon as Wix allows (30 minutes ahead)' }
  const hh = Number(t[1]); const mm = Number(t[2] ?? 0)
  if (hh > 23 || mm > 59) return { error: `"${t[0]}" is not a time` }
  let day = warsawParts(now).date
  if (/\b(jutro|tomorrow)\b/.test(q)) day = warsawParts(new Date(now.getTime() + 864e5)).date
  const at = warsawLocalToUtc(day, `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`)
  if (at.getTime() < earliest.getTime() - 60000) return { error: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} is less than 30 minutes away — Wix needs 30 minutes; the earliest is ${hm(earliest)}` }
  return { at, note: null }
}

const TZ = 'Europe/Warsaw'
const hm = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(d))
const when = (d, now) => {
  const day = (x) => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(new Date(x))
  return day(d) === day(now) ? `today at ${hm(d)}` : `${new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(d))} at ${hm(d)}`
}
const SLOT_LABEL = { tuesday: 'language webinar (Tuesday 18:00)', thursday: 'memory webinar (Thursday 18:00)' }

function body(answerText, speechText, extra = {}) {
  return { answerText, speechText, intent: 'webinar_mail', confidence: 1, language: 'en', dataSourcesUsed: ['webinar-mail', 'wix-email-marketing'], warnings: [], llmUsed: false, llm: { active: false, provider: null, used: false, model: null }, ...extra }
}
const fail = (text) => body(text, 'Not done, sir. The reason is on screen.')

/** The preview answer for a plan (queued template or draft). */
function previewAnswer({ slot, kind, ref, plan, options, warnings, failed, note, now, written }) {
  const lines = [
    `[SEND OFFER slot=${slot} ${kind}=${ref} at=${plan.sendAt}]`,
    `${written ? 'I wrote' : 'Ready to send'}, sir — the ${SLOT_LABEL[slot]} mail${kind === 'file' ? ` (${ref})` : ''}:`,
    `• when: ${when(plan.sendAt, now)}${note ? ` (${note})` : ''}`,
    `• to: ${plan.recipients ?? 'NO DATA'} e-mail subscribers · from: "${plan.fromName}"`,
    `• link: ${plan.url}`,
    'Subject:',
    ...options.map((o, i) => `${i + 1}. "${o}"`),
  ]
  if (warnings?.length) lines.push(`⚠ ${warnings.join('; ')}`)
  if (failed?.length) return body([...lines.slice(1), '', `It cannot go out as it is: ${failed.join(' | ')}`].join('\n'), 'The mail cannot go out as it is, sir. The reason is on screen.')
  lines.push('', 'Reply "wyślij" (subject 1), "wyślij 2" / "wyślij 3", "wyślij test" (to the test inbox), "nie" — or tell me what to change in it.', '', 'Text of the mail:', plan.text.slice(0, 1800) + (plan.text.length > 1800 ? ' …' : ''))
  return body(lines.join('\n'),
    `${written ? 'I wrote the mail' : 'The mail is ready'}, sir. It goes to ${plan.recipients ?? 'the'} subscribers ${when(plan.sendAt, now)}. The preview is on screen. Say send, or send two or three for another subject.`,
    { mailPreview: { subject: options[0], subjects: options, fromName: plan.fromName, recipients: plan.recipients, sendAt: plan.sendAt, url: plan.url, html: plan.html ?? null } })
}

/** Write a new draft (or rewrite one) and show its preview. */
async function composeAndPreview({ webinar, instruction, previous, at, note, deps, now }) {
  const mail = await composeMail({ webinar, instruction, previous, llm: deps.llm })
  const saved = await deps.admin('draft-save', { slot: webinar.slot, subjects: mail.subjects, preheader: mail.preheader, html: mail.html, content: mail.content })
  if (!saved?.ok) return fail(`NO DATA: the draft could not be saved (${saved?.error ?? 'no answer from webinar-mail-admin'}), sir. Nothing was sent.`)
  const p = await deps.admin('manual-preview', { slot: webinar.slot, draftId: saved.id, sendAt: at.toISOString() })
  if (!p?.plan) return fail(`NO DATA: the preview failed (${p?.error ?? 'no answer'}), sir. Nothing was sent.`)
  return previewAnswer({ slot: webinar.slot, kind: 'draft', ref: saved.id, plan: p.plan, options: mail.subjects, warnings: p.warnings, failed: p.failed, note, now, written: true })
}

/**
 * deps = { automat(), admin(action, body) → result, llm(system, user) → {text} }
 * Returns a Stanley body, or null when the message is neither a send command nor an answer to an open offer.
 */
export async function answerSend({ message, history = [], deps, now = new Date(), config = WEBINAR_MAIL_CONFIG }) {
  const q = norm(message)
  const offer = openSendOffer(history)

  // ── an answer to an open offer ──────────────────────────────────────────────
  if (offer) {
    const c = confirmation(message)
    if (c && c.go === false) return body('Dropped, sir. Nothing was sent.', 'Dropped, sir. Nothing was sent.')
    if (c?.test) {
      const r = await deps.admin('manual-send', { slot: offer.slot, ...(offer.kind === 'draft' ? { draftId: offer.ref } : { file: offer.ref }), subject: offer.options[0], test: true })
      if (!r?.ok) return fail(`Test not sent, sir: ${r?.error ?? 'no answer'}.`)
      return body(`Test sent, sir: "${r.plan.subject}" to the test inbox ${r.to}, arriving ${when(r.plan.sendAt, now)}. The offer stays open: say "wyślij" when it looks right.\n[SEND OFFER slot=${offer.slot} ${offer.kind}=${offer.ref} at=${offer.at}]\n${offer.options.map((o, i) => `${i + 1}. "${o}"`).join('\n')}`,
        `Test sent, sir. It arrives ${when(r.plan.sendAt, now)}.`)
    }
    if (c?.go) {
      const subject = offer.options[c.option - 1]
      if (!subject) return fail(`NO DATA: there is no subject ${c.option} in my last preview, sir. Say "wyślij 1", "2" or "3".`)
      const at = Math.max(Date.parse(offer.at), now.getTime() + MIN_LEAD_MIN * 60000)
      const r = await deps.admin('manual-send', {
        slot: offer.slot, ...(offer.kind === 'draft' ? { draftId: offer.ref } : { file: offer.ref }),
        subject, sendAt: new Date(Math.ceil(at / 60000) * 60000).toISOString(), confirm: true,
      })
      if (!r?.ok) return fail(`Not sent, sir: ${r?.error ?? 'webinar-mail-admin did not answer'}.`)
      const p = r.plan
      return body(
        `Sent to Wix, sir. "${p.subject}" goes out ${when(p.sendAt, now)} to ${p.recipients} e-mail subscribers, from "${p.fromName}". Wix campaign ${r.campaignId}.`
          + (r.sender && r.sender.ok === false ? ` Note: the sender name could not be set (${r.sender.error}).` : ''),
        `Sent, sir. It goes out ${when(p.sendAt, now)} to ${p.recipients} subscribers.`,
      )
    }
    // A change to an open DRAFT ("krócej", "dodaj…", "zmień temat na …"): rewrite it, show the new preview.
    if (offer.kind === 'draft' && !isSendCommand(message) && EDIT.test(q)) {
      const d = await deps.admin('draft-get', { id: offer.ref })
      if (!d?.ok) return fail(`NO DATA: the draft ${offer.ref} is gone (${d?.error ?? 'no answer'}), sir. Say "wyślij maila …" again.`)
      const webinar = WEBINARS[offer.slot]
      const at = new Date(Math.max(Date.parse(offer.at), now.getTime() + MIN_LEAD_MIN * 60000))
      return composeAndPreview({ webinar, instruction: message, previous: d.draft.content, at, note: null, deps, now })
    }
  }

  if (!isSendCommand(message)) return null
  const webinar = webinarForMessage(q, now)
  const time = parseSendTime(message, now)
  if (time.error) return fail(`NO DATA: ${time.error}, sir. Say "wyślij teraz" or give a later hour.`)

  // ── a queued template ("… z kolejki") ───────────────────────────────────────
  if (FROM_QUEUE.test(q)) {
    const p = await deps.admin('manual-preview', { slot: webinar.slot, sendAt: time.at.toISOString() })
    if (!p?.plan) return fail(`NO DATA: I could not prepare the ${SLOT_LABEL[webinar.slot]} mail (${p?.error ?? 'no answer from webinar-mail-admin'}), sir.`)
    let alternatives = []
    try {
      const out = await deps.llm('You write e-mail subject lines in Polish for a free online webinar of Fundacja WCEEN. Rules: max 60 characters; name the webinar or its topic; no exclamation mark; no prices, no "zł", no "%"; no emoji. Output exactly two lines, each the subject alone.', `Current subject: ${p.plan.subject}\n\nMail text:\n${p.plan.text.slice(0, 2500)}`)
      alternatives = String(out?.text ?? '').split('\n').map((l) => l.replace(/^[\s\d.)\-•"„“]+|["”]+$/g, '').trim()).filter((l) => l && l !== p.plan.subject && validateSubject(l).blocked.length === 0 && l.length <= 80).slice(0, 2)
    } catch { /* the current subject alone is still a choice */ }
    return previewAnswer({ slot: webinar.slot, kind: 'file', ref: p.plan.file, plan: p.plan, options: [p.plan.subject, ...alternatives], warnings: p.warnings, failed: p.failed, note: time.note, now, written: false })
  }

  // ── a new mail, written now ─────────────────────────────────────────────────
  return composeAndPreview({ webinar, instruction: message, previous: null, at: time.at, note: time.note, deps, now })
}

export { WEBINARS }

