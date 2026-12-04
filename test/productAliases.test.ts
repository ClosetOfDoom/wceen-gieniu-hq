// Cogni and Językozak AI in any spelling, and the one butler question for "the app" (Filip 2026-12-04).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP, APP_QUESTION, appOf, within1, isAmbiguousAppQuestion, appChoice, pendingAppAnswer } from '../netlify/shared/productAliases.js'

describe('within1 (Levenshtein ≤ 1)', () => {
  it.each([['cognate', 'cognate', true], ['cognat', 'cognate', true], ['cognaate', 'cognate', true], ['cognete', 'cognate', true], ['cognete', 'cognite', true], ['cogntae', 'cognate', false], ['cognitive', 'cognate', false]])('%s ~ %s → %s', (a, b, r) => expect(within1(a, b)).toBe(r))
})

describe('which app a sentence names', () => {
  it.each([
    ['campaigns for cognate', APP.COGNI], ['kogni mail', APP.COGNI], ['Cogniś z Cogni', APP.COGNI], ['kampanie na aplikację Cogni', APP.COGNI],
    ['cogni.center', APP.COGNI], ['COGNI APP', APP.COGNI], ['apka cogni', APP.COGNI], ['kognate', APP.COGNI], ['cognat campaign', APP.COGNI], ['o cognim', APP.COGNI],
    ['jezykozak ai sprzedaż', APP.LANGUAGE], ['Językozak AI', APP.LANGUAGE], ['JĘZYKOZAK', APP.LANGUAGE], ['język zak mail', APP.LANGUAGE], ['jezykzak', APP.LANGUAGE],
    ['language app campaigns', APP.LANGUAGE], ['aplikacja językowa', APP.LANGUAGE], ['apka językowa mail', APP.LANGUAGE], ['aplikacja do języków', APP.LANGUAGE],
  ])('"%s" → %s', (t, app) => expect(appOf(t)).toBe(app))

  it.each(['cognitive training', 'cognition and memory', 'jak poszły maile', 'webinar pamięciowy', 'nasza aplikacja do przeglądarki', 'konie na łące', 'language course webinar', 'o co chodzi z app'])('"%s" names no app', (t) => expect(appOf(t)).toBeNull())

  it('weak aliases (cognitive, konie, cognit) count only with an app / campaign context', () => {
    expect(appOf('cognitive app campaigns')).toBe(APP.COGNI)
    expect(appOf('kampanie mailowe konie')).toBe(APP.COGNI)
    expect(appOf('cognit mail')).toBe(APP.COGNI)
    expect(appOf('cognitive')).toBeNull()
  })
})

describe('"app" without a name', () => {
  it.each(['co z mailami promującymi app?', 'jak idzie aplikacja?', 'co z app?', 'app', 'apka', 'what about the app campaigns', 'how are the app sales', 'statystyki aplikacji', 'kampania na aplikację'])('"%s" → ask', (t) => expect(isAmbiguousAppQuestion(t)).toBe(true))
  it.each(['nasza aplikacja do przeglądarki', 'the app crashed on my phone', 'campaigns for cognate', 'jezykozak ai sprzedaż', 'jak poszły maile'])('"%s" → no forced question', (t) => expect(isAmbiguousAppQuestion(t)).toBe(false))
})

describe('the answer', () => {
  it.each([['cogni', APP.COGNI], ['Cogni', APP.COGNI], ['the Cogni one', APP.COGNI], ['language', APP.LANGUAGE], ['language app', APP.LANGUAGE], ['językowa', APP.LANGUAGE], ['aplikacja językowa', APP.LANGUAGE], ['Językozak', APP.LANGUAGE]])('"%s" → %s', (t, app) => expect(appChoice(t)).toBe(app))
  it.each(['yes', 'tell me about the weather and the campaign results of last week please', ''])('"%s" is not an answer', (t) => expect(appChoice(t)).toBeNull())

  const hist = (original: string) => [{ role: 'user', content: original }, { role: 'assistant', content: APP_QUESTION }]
  it('completes the earlier question only right after the butler question', () => {
    expect(pendingAppAnswer('cogni', hist('co z mailami promującymi app?'))).toEqual({ app: APP.COGNI, original: 'co z mailami promującymi app?' })
    expect(pendingAppAnswer('language', hist('app'))).toEqual({ app: APP.LANGUAGE, original: 'app' })
    expect(pendingAppAnswer('cogni', [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Good morning, sir.' }])).toBeNull()
    expect(pendingAppAnswer('cogni', [])).toBeNull()
  })
})

// ── through the real gateway handler (the same router; no UI branch) ─────────────────────────────────────────────
const TOKEN = 'test-token-not-a-real-password'
type Handler = (e: Record<string, unknown>) => Promise<{ statusCode: number; body?: string }>
const ask = async (message: string, history: unknown[] = []) => {
  const { handler } = (await import(/* @vite-ignore */ '../netlify/functions/gieniu-command.js')) as { handler: Handler }
  const res = await handler({ httpMethod: 'POST', headers: { 'x-stanley-token': TOKEN }, body: JSON.stringify({ message, context: { history } }) })
  return JSON.parse(res.body ?? '{}')
}
const calls: string[] = []
beforeEach(() => {
  calls.length = 0
  vi.stubEnv('STANLEY_ACCESS_TOKEN', TOKEN)
  vi.stubEnv('URL', 'https://site.invalid')
  vi.stubGlobal('fetch', vi.fn(async (u: string) => {
    calls.push(String(u))
    if (String(u).includes('/campaign-report')) return new Response(JSON.stringify({ text: `TABLE for ${new URL(String(u)).search}` }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('gateway: the app question and its answer', () => {
  it('"co z mailami promującymi app?" → one butler question, nothing fetched, no NO DATA', async () => {
    const a = await ask('co z mailami promującymi app?')
    expect(a.answerText).toBe(APP_QUESTION)
    expect(a.answerText).not.toMatch(/NO DATA/)
    expect(calls).toEqual([])
  })
  it('"app" then "cogni" → the Cogni campaign table', async () => {
    const a = await ask('cogni', [{ role: 'user', content: 'app' }, { role: 'assistant', content: APP_QUESTION }])
    expect(calls.some((c) => c.includes('/campaign-report?format=text&compare=1'))).toBe(true)
    expect(a.answerText).toMatch(/^TABLE for \?format=text&compare=1/)
  })
  it('"language" after the question → the language app report', async () => {
    const a = await ask('language', [{ role: 'user', content: 'co z mailami promującymi app?' }, { role: 'assistant', content: APP_QUESTION }])
    expect(a.answerText).toMatch(/app=language/)
  })
  it('"cognate" → Cogni with data (regression of fe6c521)', async () => {
    const a = await ask("what's about email campaigns that we prepared for promotion of our application cognate")
    expect(a.answerText).toMatch(/^TABLE for/)
    expect(a.answerText).not.toMatch(/app=language/)
  })
  it('"campaigns for cognate", "kogni mail" → Cogni; "jezykozak ai kampanie mailowe" → Językozak', async () => {
    expect((await ask('campaigns for cognate')).answerText).toMatch(/^TABLE for \?format=text&compare=1$/)
    expect((await ask('kogni mail')).answerText).toMatch(/^TABLE for \?format=text&compare=1$/)
    expect((await ask('jezykozak ai kampanie mailowe')).answerText).toMatch(/app=language/)
  })
  it('"nasza aplikacja do przeglądarki" is not forced into the question', async () => {
    const a = await ask('nasza aplikacja do przeglądarki')
    expect(a.answerText).not.toBe(APP_QUESTION)
  })
})
