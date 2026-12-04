// productAliases.js — the ONE place that knows how the two apps are spelled when they reach Stanley by voice or text,
// and what to do with a question that says only "the app".
//
//   Cogni (cogni.center, brain training)      scope APP.COGNI
//   Językozak AI (the language app)           scope APP.LANGUAGE
//
// Speech-to-text writes "cognate", "kogni", "konie"; people write "apka", "jezykozak", "language app". Routes ask here
// instead of copying a regex (the copy misses the next spelling). Matching is case, diacritic and one-typo tolerant
// (Levenshtein ≤ 1 for aliases of 6+ letters). Weak aliases ("cognitive", "konie") count only with an app / campaign
// context in the sentence, so "cognitive" in a sentence about psychology never reaches Cogni.
// A sentence about campaigns / mail / sales / stats that says only "app" gets one butler question (APP_QUESTION); the
// answer ("cogni", "language app" …) completes the earlier question — read back from the chat history, no stored state.
//
// The scope ids are NOT the Meta ad-spend scopes of adSpend.js (those classify campaign NAMES for spend); these decide
// which product a spoken question is about.

import { norm } from './publisherIntent.js'

export const APP = { COGNI: 'app-cogni', LANGUAGE: 'app-language' }
export const APP_NAME = { [APP.COGNI]: 'Cogni', [APP.LANGUAGE]: 'Językozak AI' }
export const APP_QUESTION = 'Which app, sir: Cogni, or the language app (Językozak AI)?'

const fold = (s) => norm(s).normalize('NFD').replace(/[̀-ͯ]/g, '')
const tokens = (s) => fold(s).split(/[^a-z0-9]+/).filter(Boolean)

/** Is the Levenshtein distance between a and b at most 1? */
export function within1(a, b) {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) // one substitution
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1) // one insertion / deletion
}

// ── the dictionaries (add a spelling here, nowhere else) ────────────────────
const DICT = {
  [APP.COGNI]: {
    exact: ['cogni', 'kogni', 'cognis', 'kognis', 'cogny', 'cognie'],
    prefix: ['cogni', 'kogni'], // inflections: cogniego, cognim … (not cogniti-)
    notPrefix: /^k?cogniti/,
    fuzzy: ['cognate', 'kognate', 'cognee'], // ≥ 6 letters: one typo allowed
    weak: { exact: ['konie'], fuzzy: ['cognit', 'cognitive', 'cognition', 'kogniti', 'kognitive'] },
  },
  [APP.LANGUAGE]: {
    exact: ['jezykozak', 'jezykozaka', 'jezykozaku', 'jezykozakiem', 'jezykozaki'],
    prefix: ['jezykozak'],
    fuzzy: ['jezykozak'],
    phrases: [/\blanguage apps?\b/, /\b(aplikacj\w*|apk\w*)\s+(do\s+)?jezyk\w*/, /\bjezykow\w*\s+(aplikacj\w*|apk\w*)/, /\bapps?\s+(for|to learn)\s+languages?\b/],
    weak: { exact: [], fuzzy: [] },
  },
}

const APP_WORD = /\b(apps?|apka|apke|apki|apce|apkach|aplikacj\w*|applications?)\b/
// A question about campaigns / mails / sales / segments / stats / "how is it going".
const CONTEXT = /\b(e?-?mail\w*|newsletter\w*|kampani\w*|campaign\w*|wysylk\w*|promuj\w*|promot\w*|sprzedaz\w*|sprzeda\w*|sales|sell\w*|revenue|przychod\w*|segment\w*|statyst\w*|stats?|wynik\w*|results?|performance|konwersj\w*|conversion\w*|subskrypcj\w*|subscri\w*|klikn\w*|otwar\w*|co z|co slychac|what about|what s about|whats about|jak idzie|jak poszl\w*|how is|how are|how did|doing)\b/

const hasContext = (q) => CONTEXT.test(q.replace(/'/g, ' ')) || APP_WORD.test(q)

function tokenHit(toks, spec, fuzzyList, exactList) {
  const pairs = toks.slice(1).map((t, i) => toks[i] + t) // "jezyk zak" → "jezykzak"
  const all = [...toks, ...pairs]
  for (const t of all) {
    if (exactList.includes(t)) return true
    for (const a of fuzzyList) if (a.length >= 6 && t.length >= a.length - 1 && within1(t, a)) return true
  }
  return false
}

function strongHit(q, toks, app) {
  const d = DICT[app]
  if (tokenHit(toks, d, d.fuzzy, d.exact)) return true
  if (d.prefix && toks.some((t) => d.prefix.some((p) => t.startsWith(p)) && !(d.notPrefix && d.notPrefix.test(t)))) return true
  return (d.phrases ?? []).some((re) => re.test(q))
}

/** Which app does the sentence name: APP.COGNI, APP.LANGUAGE (Cogni wins if both) or null. */
export function appOf(text) {
  const q = fold(text)
  const toks = tokens(text)
  for (const app of [APP.COGNI, APP.LANGUAGE]) if (strongHit(q, toks, app)) return app
  if (hasContext(q)) for (const app of [APP.COGNI, APP.LANGUAGE]) {
    const w = DICT[app].weak
    if (tokenHit(toks, DICT[app], w.fuzzy, w.exact)) return app
  }
  return null
}

export const mentionsCogni = (text) => appOf(text) === APP.COGNI
export const mentionsLanguageApp = (text) => appOf(text) === APP.LANGUAGE

/** "app" / "apka" / "aplikacja" with no app named, in a sentence about campaigns, mails, sales, stats (or the bare word). */
export function isAmbiguousAppQuestion(text) {
  const q = fold(text)
  if (appOf(text) || !APP_WORD.test(q)) return false
  const rest = q.replace(new RegExp(APP_WORD.source, 'g'), ' ').replace(/[^a-z0-9]+/g, ' ').trim()
  if (!rest) return true // the bare word: "app"
  return CONTEXT.test(q.replace(/'/g, ' '))
}

/** A short answer to APP_QUESTION: "cogni", "language", "language app", "językowa", "the Cogni one" → the scope, else null. */
export function appChoice(text) {
  const toks = tokens(text)
  if (!toks.length || toks.length > 5) return null
  const named = appOf(text)
  if (named) return named
  const q = toks.join(' ')
  if (/^(the )?(language|languages|jezyki|jezykowa|jezykowy|jezykowe|jezykowej|aplikacja jezykowa|apka jezykowa)( app| one)?$/.test(q)) return APP.LANGUAGE
  return null
}

/**
 * Did the PREVIOUS assistant message ask APP_QUESTION and does this message answer it? → { app, original } where
 * `original` is the user's question that was asked before the butler's question; else null.
 */
export function pendingAppAnswer(message, history = []) {
  const app = appChoice(message)
  if (!app || !history.length) return null
  const lastAssistant = history.map((m, i) => ({ ...m, i })).reverse().find((m) => m.role === 'assistant')
  if (!lastAssistant || !lastAssistant.content.includes(APP_QUESTION)) return null
  const original = history.slice(0, lastAssistant.i).reverse().find((m) => m.role === 'user')
  return original ? { app, original: original.content } : null
}
