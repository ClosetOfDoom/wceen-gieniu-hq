// mailSubjectChange.js — "change the subject of the upcoming email", "zmień temat maila na „…”", then "2".
//
// Stanley DOES it (Filip 2026-12-01: "mało elastyczny" — he answered a change request with the queue status only):
//   · a new subject given in quotes (or after "to"/"na")  → set at once through webinar-mail-admin (set-subject)
//   · no subject given ("to something else", "na inny")   → three subjects written from the mail's own text, numbered
//   · the next message "1" / "2" / "3" (or "opcja 2")      → that one is set
// The override lives in the webinar-mail store and replaces the template's <title> for the run, the test and the tab.
// Every subject passes the same validator as the templates (no "!", no prices, no merge tags).

import { norm } from './publisherIntent.js'
import { WEBINAR_MAIL_CONFIG } from './webinarMailConfig.js'
import { validateSubject } from './webinarMail.js'

const SUBJECT = /\b(subject\w*|temat\w*|tytul\w*)\b/
const CHANGE = /\b(chang\w*|zmie\w*|zmien\w*|inn\w*|different|renam\w*|replac\w*|ustaw\w*|popraw\w*|new|nowy|nowa)\b/
const MAILISH = /\b(mail\w*|e-?mail\w*|webinar\w*|kampani\w*|campaign\w*|wysylk\w*)\b/

export function isSubjectChangeRequest(message) {
  const q = norm(message)
  return SUBJECT.test(q) && CHANGE.test(q) && MAILISH.test(q)
}

const OPTIONS_MARK = /\[SUBJECT OPTIONS slot=(tuesday|thursday) file=([^\]\s]+)\]/

/** "2", "opcja 2", "option 3", "numer 1", "the second" → 1..3; anything else → null. */
export function pickedOptionNumber(message) {
  const q = norm(message).replace(/[.!?]/g, '').trim()
  const m = q.match(/^(?:(?:opcj\w*|option|numer|nr|number|wybieram|biore|take)\s*)?([123])$/)
  if (m) return Number(m[1])
  const words = { pierwsz: 1, first: 1, drug: 2, second: 2, trzeci: 3, third: 3 }
  for (const [w, n] of Object.entries(words)) if (new RegExp(`^(?:the |ten |ta )?${w}\\w*$`).test(q)) return n
  return null
}

/** The open options offer in the last assistant message: { slot, file, options[] } or null. */
export function openOffer(history = []) {
  const last = [...history].reverse().find((m) => m.role === 'assistant')
  const mark = last?.content?.match(OPTIONS_MARK)
  if (!mark) return null
  const options = [...last.content.matchAll(/^\s*([123])\.\s+"([^"]+)"/gm)].map((m) => m[2])
  return options.length ? { slot: mark[1], file: mark[2], options } : null
}

/** A subject the user gave: text in quotes, or after " to " / " na " when it is not "something else". */
export function explicitSubject(message) {
  const quoted = String(message).match(/[„"“'«]([^"”'»]{4,120})["”'»]/)
  if (quoted) return quoted[1].trim()
  const after = String(message).match(/\s(?:to|na)\s+(.{4,120})$/i)
  if (!after) return null
  const rest = after[1].trim()
  if (/^(something|coś|cos|inny|inna|inne|another|a different|different|else|better|lepsz)/i.test(rest)) return null
  return rest.replace(/[.!]+$/, '')
}

function slotFromMessage(message) {
  const q = norm(message)
  if (/\b(jezyk\w*|language|wtor\w*|tuesday|17 godzin)\b/.test(q)) return 'tuesday'
  if (/\b(pamie\w*|memory|czwart\w*|thursday)\b/.test(q)) return 'thursday'
  return null
}

const TZ = 'Europe/Warsaw'
const dayLabel = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso))
const SLOT_LABEL = { tuesday: 'language webinar', thursday: 'memory webinar' }
const text = (html) => String(html).replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()

function body(answerText, speechText) {
  return { answerText, speechText, intent: 'webinar_mail', confidence: 1, language: 'en', dataSourcesUsed: ['webinar-mail'], warnings: [], llmUsed: false, llm: { active: false, provider: null, used: false, model: null } }
}

/**
 * deps = { automat(): adminStatus, setSubject({slot, file, subject}): admin result, loadTemplates(slot), llm(system, user): {text} }
 * Returns a Stanley body, or null when this message is not a subject change at all.
 */
export async function answerSubjectChange({ message, history = [], deps, config = WEBINAR_MAIL_CONFIG }) {
  // 1. A pick from an open offer
  const n = pickedOptionNumber(message)
  const offer = n ? openOffer(history) : null
  if (offer) {
    const subject = offer.options[n - 1]
    if (!subject) return body(`NO DATA: there is no option ${n} in my last list, sir.`, `There is no option ${n}, sir.`)
    return apply(offer.slot, offer.file, subject, deps)
  }
  if (!isSubjectChangeRequest(message)) return null

  // 2. Which mail: the slot named in the message, else the next automatic send
  const status = await deps.automat()
  const slot = slotFromMessage(message) ?? status?.nextWakeUp?.slot
  const q = (status?.queues ?? []).find((x) => x.slot === slot)
  if (!slot || !q?.next) return body(`NO DATA: the ${slot ? SLOT_LABEL[slot] : 'webinar'} queue has no unsent template, sir — nothing to rename.`, 'There is no queued mail to rename, sir.')
  const when = status?.nextWakeUp?.slot === slot ? `${dayLabel(status.nextWakeUp.at)}, ${config.sendAtLocal}` : `the next ${slot === 'tuesday' ? 'Tuesday' : 'Thursday'}, ${config.sendAtLocal}`

  // 3. A subject given → set it now
  const given = explicitSubject(message)
  if (given) return apply(slot, q.next.file, given, deps, q.next.subject, when)

  // 4. No subject given → three from the mail's own text
  const templates = await deps.loadTemplates(slot)
  const t = templates.find((x) => x.file === q.next.file)
  const system = 'You write e-mail subject lines in Polish for a free online webinar of Fundacja WCEEN. Rules: max 60 characters; '
    + 'name the webinar or its topic; no exclamation mark; no prices, no "zł", no "%"; no emoji; no merge tags; '
    + 'only facts that are in the mail text. Output exactly three lines, each the subject alone, no numbering, no quotes.'
  const user = `Current subject: ${q.next.subject}\n\nMail text:\n${text(t?.html ?? '').slice(0, 2500)}`
  let options = []
  try {
    const out = await deps.llm(system, user)
    options = String(out?.text ?? '').split('\n').map((l) => l.replace(/^[\s\d.)\-•"„“]+|["”]+$/g, '').trim())
      .filter((l) => l && l !== q.next.subject && validateSubject(l).blocked.length === 0 && l.length <= 80).slice(0, 3)
  } catch (e) {
    return body(`NO DATA: I could not write new subjects (${String(e?.message ?? e).slice(0, 120)}), sir. Give me the new subject in quotes and I will set it.`, 'I could not write new subjects, sir. Give me one in quotes.')
  }
  if (!options.length) return body('NO DATA: none of the subjects I wrote passed the subject rules, sir. Give me the new subject in quotes and I will set it.', 'Give me the new subject in quotes, sir.')
  const answerText = [
    `Three new subjects for the ${SLOT_LABEL[slot]} mail of ${when} (now: "${q.next.subject}"):`,
    ...options.map((o, i) => `${i + 1}. "${o}"`),
    '',
    'Reply 1, 2 or 3, or give your own in quotes, sir.',
    `[SUBJECT OPTIONS slot=${slot} file=${q.next.file}]`,
  ].join('\n')
  return body(answerText, `Three new subjects are on screen, sir. Say one, two or three.`)
}

async function apply(slot, file, subject, deps, old = null, when = null) {
  const r = await deps.setSubject({ slot, file, subject })
  if (!r?.ok) return body(`Not changed, sir: ${r?.error ?? 'webinar-mail-admin did not answer'}.`, 'The subject was not changed, sir. The reason is on screen.')
  const was = r.old ?? old
  return body(
    `Done, sir. The ${SLOT_LABEL[slot]} mail${when ? ` of ${when}` : ''} now goes out with the subject "${r.subject}"${was ? ` (was "${was}")` : ''}.`
      + (r.warnings?.length ? ` Note: ${r.warnings.join(', ')}.` : ''),
    `Done, sir. New subject: ${r.subject}.`,
  )
}
