// "dzisiaj czyli we wtorek mówię wyślij maila z value do wszystkich w bazie z zaproszeniem ostatecznym na webinar o 18
// to ma to zrobić — zapytać ewentualnie o temat, treść … w html pod wix email marketing i pokazać w panelu podgląd"
// (Filip 2026-12-01). Stanley writes the mail, shows it, and sends after a yes.
import { describe, expect, it, vi } from 'vitest'
import { answerSend, isSendCommand, confirmation, parseSendTime } from '../netlify/shared/mailSend.js'
import { webinarForMessage, WEBINARS, webinarsPromptBlock } from '../netlify/shared/webinarFacts.js'
import { buildMailHtml, composeMail, parseContent } from '../netlify/shared/mailCompose.js'
import { renderCampaignHtml, validateTemplate } from '../netlify/shared/webinarMail.js'

const TUE_11 = new Date('2026-12-01T10:00:00Z') // Tuesday 11:00 Warsaw
const CONTENT = {
  subjects: ['Dziś o 18:00: Język w 17 godzin', 'Ostatnie zaproszenie: język w 17 godzin dziś o 18', 'Trzy metody pamięciowe dziś o 18:00!'],
  preheader: 'Trzy metody pamięciowe i test dziewięciu słów. Online, za darmo.',
  headline: 'Dziś o 18:00 zaczynamy',
  paragraphs: ['Za kilka godzin pokażę Ci trzy metody, które zamieniają obce słowa w obrazy.', 'Około 40 minut, online i za darmo.'],
  valueTitle: 'Co zabierzesz ze sobą',
  valueItems: [{ title: 'Trzy metody.', text: 'Słowa zastępcze, łańcuch skojarzeń, zakładki językowe.' }, { title: 'Test.', text: 'Dziewięć słów z trzech języków.' }, { title: 'Plan.', text: 'Pierwsze 10 słów od jutra.' }],
  closing: 'Wejdź kilka minut wcześniej i przygotuj kartkę.',
  ctaLabel: 'Rezerwuję bezpłatne miejsce',
  ps: 'Metody, test i plan dostajesz za darmo.',
}
const llm = vi.fn(async () => ({ text: '```json\n' + JSON.stringify(CONTENT) + '\n```' }))

function fakeAdmin() {
  const drafts = new Map<string, Record<string, unknown>>()
  const admin = vi.fn(async (action: string, b: Record<string, unknown>) => {
    if (action === 'draft-save') { const id = `d${drafts.size + 1}`; drafts.set(id, { id, ...b }); return { ok: true, id } }
    if (action === 'draft-get') return drafts.has(String(b.id)) ? { ok: true, draft: drafts.get(String(b.id)) } : { ok: false, error: 'nie ma' }
    const d = drafts.get(String(b.draftId))
    const plan = { slot: 'tuesday', file: `draft-${b.draftId}`, subject: b.subject ?? (d?.subjects as string[])?.[0], url: WEBINARS.tuesday.url, sendAt: b.sendAt ?? '2026-12-01T10:31:00.000Z', recipients: 2489, fromName: 'Filip Dąbrowski', text: 'Cześć, za kilka godzin pokażę Ci trzy metody …', html: renderCampaignHtml(String(d?.html ?? ''), WEBINARS.tuesday.url).html }
    if (action === 'manual-preview') return { ok: true, plan, warnings: ['tego dnia jest już 2 kampania/e tego webinaru w Wix'], failed: [] }
    if (action === 'manual-send') return b.test ? { ok: true, plan: { ...plan, sendAt: '2026-12-01T10:31:00.000Z' }, to: 'test@x', campaignId: 'camp-t' } : { ok: true, plan, campaignId: 'camp-9' }
    return { ok: false, error: `unknown ${action}` }
  })
  return { admin, deps: { automat: async () => ({}), admin, llm } }
}

describe('the two webinars are hard-coded', () => {
  it('Tuesday 18:00 language, Thursday 18:00 memory; "dziś o 18" on a Tuesday morning means the language webinar', () => {
    expect(WEBINARS.tuesday).toMatchObject({ time: '18:00', url: 'https://www.wceen.com/webinar-jezyk-w-17h', sender: 'Filip Dąbrowski' })
    expect(WEBINARS.thursday).toMatchObject({ time: '18:00', url: 'https://www.wceen.com/darmowy-webinar', sender: 'Marek Szurawski' })
    expect(webinarForMessage('wyslij maila z zaproszeniem ostatecznym na webinar o 18', TUE_11).slot).toBe('tuesday')
    expect(webinarForMessage('wyslij maila', new Date('2026-12-01T18:30:00Z')).slot).toBe('thursday') // Tuesday after the webinar
    expect(webinarsPromptBlock()).toContain('Tuesday 18:00 — language webinar')
  })
})

describe('the command', () => {
  it.each(['wyślij maila z value do wszystkich w bazie z zaproszeniem ostatecznym na webinar o 18', 'wyślij teraz czwartkowy mail', 'send the Thursday mail now', 'roześlij zaproszenie na webinar'])('is a send command: %s', (q) => expect(isSendCommand(q)).toBe(true))
  it.each(['czy masz w kolejce mail do wysłania o 12?', 'kiedy wysyłka maila?', 'ile zamówień dziś'])('is not: %s', (q) => expect(isSendCommand(q)).toBe(false))
  it('"webinar o 18" names the webinar, not the send time', () => {
    expect(parseSendTime('wyślij maila z zaproszeniem na webinar o 18', TUE_11).at!.toISOString()).toBe('2026-12-01T10:31:00.000Z')
    expect(parseSendTime('wyślij maila o 12', TUE_11).at!.toISOString()).toBe('2026-12-01T11:00:00.000Z')
    expect(parseSendTime('wyślij o 11:15', TUE_11).error).toContain('less than 30 minutes')
  })
  it('answers to a preview', () => {
    expect(confirmation('wyślij')).toEqual({ go: true, option: 1 })
    expect(confirmation('wyślij 2')).toEqual({ go: true, option: 2 })
    expect(confirmation('nie')).toEqual({ go: false })
    expect(confirmation('wyślij test')).toEqual({ test: true })
    expect(confirmation('krócej i cieplej')).toBeNull()
  })
})

describe('the mail HTML (Wix HTML editor)', () => {
  it('is a valid webinar template: one tag {{WEBINAR_URL}}, subject in <title>, preheader, sender signature', () => {
    const html = buildMailHtml(WEBINARS.tuesday, { ...CONTENT, subject: CONTENT.subjects[0] })
    const v = validateTemplate('draft.html', html)
    expect(v.blocked).toEqual([])
    expect(v.subject).toBe('Dziś o 18:00: Język w 17 godzin')
    expect(html).toContain('7e0e84_4c11af39d88449a08616d518ff98bd45') // the Kozak header on Tuesday
    expect(renderCampaignHtml(html, WEBINARS.tuesday.url).html).toContain('href="https://www.wceen.com/webinar-jezyk-w-17h"')
    expect(html).toContain('Filip Dąbrowski<br>')
  })
  it('subjects that break the rules are dropped; model text is escaped', async () => {
    const m = await composeMail({ webinar: WEBINARS.tuesday, instruction: 'x', llm: async () => ({ text: JSON.stringify({ ...CONTENT, headline: 'A <script>x</script>' }) }) })
    expect(m.subjects).toEqual(['Dziś o 18:00: Język w 17 godzin', 'Ostatnie zaproszenie: język w 17 godzin dziś o 18']) // the "!" one is out
    expect(m.html).not.toContain('<script>')
    expect(() => parseContent('no json here')).toThrow()
  })
})

describe('the conversation: write → preview → change → send', () => {
  it('Filip\'s Tuesday sentence: Stanley writes the language-webinar mail and shows it, nothing is sent', async () => {
    const { admin, deps } = fakeAdmin()
    const r = await answerSend({ message: 'wyślij maila z value do wszystkich w bazie z zaproszeniem ostatecznym na webinar o 18', deps: deps as never, now: TUE_11 })
    expect(r!.answerText.startsWith('[SEND OFFER slot=tuesday draft=d1 at=2026-12-01T10:31:00.000Z]')).toBe(true)
    expect(r!.answerText).toContain('I wrote, sir — the language webinar (Tuesday 18:00) mail:')
    expect(r!.answerText).toContain('• to: 2489 e-mail subscribers · from: "Filip Dąbrowski"')
    expect(r!.answerText).toContain('1. "Dziś o 18:00: Język w 17 godzin"')
    expect(r!.answerText).toContain('⚠ tego dnia jest już 2 kampania/e tego webinaru w Wix')
    expect((r as { mailPreview: { html: string; fromName: string } }).mailPreview.html).toContain('https://www.wceen.com/webinar-jezyk-w-17h')
    expect(admin.mock.calls.map((c) => c[0])).toEqual(['draft-save', 'manual-preview'])
  })
  it('a change rewrites the draft; "wyślij 2" sends it with subject 2 and confirm: true', async () => {
    const { admin, deps } = fakeAdmin()
    const first = await answerSend({ message: 'wyślij maila z zaproszeniem na webinar o 18', deps: deps as never, now: TUE_11 })
    const h1 = [{ role: 'user', content: 'x' }, { role: 'assistant', content: first!.answerText }]
    const second = await answerSend({ message: 'krócej i dodaj, że jest certyfikat', history: h1 as never, deps: deps as never, now: TUE_11 })
    expect(second!.answerText).toContain('draft=d2')
    expect(llm.mock.calls.at(-1)![1]).toContain('Rewrite this mail as asked. Request: krócej i dodaj, że jest certyfikat')
    const h2 = [...h1, { role: 'user', content: 'krócej' }, { role: 'assistant', content: second!.answerText }]
    const test = await answerSend({ message: 'wyślij test', history: h2 as never, deps: deps as never, now: TUE_11 })
    expect(test!.answerText).toMatch(/^Test sent, sir/)
    expect(admin).toHaveBeenCalledWith('manual-send', expect.objectContaining({ draftId: 'd2', test: true }))
    const done = await answerSend({ message: 'wyślij 2', history: h2 as never, deps: deps as never, now: TUE_11 })
    expect(admin).toHaveBeenCalledWith('manual-send', { slot: 'tuesday', draftId: 'd2', subject: 'Ostatnie zaproszenie: język w 17 godzin dziś o 18', sendAt: '2026-12-01T10:31:00.000Z', confirm: true })
    expect(done!.answerText).toMatch(/^Sent to Wix, sir\. .*2489 e-mail subscribers, from "Filip Dąbrowski"\. Wix campaign camp-9\./)
  })
  it('"nie" drops it; nothing is sent', async () => {
    const { admin, deps } = fakeAdmin()
    const first = await answerSend({ message: 'wyślij maila na webinar', deps: deps as never, now: TUE_11 })
    const r = await answerSend({ message: 'nie', history: [{ role: 'assistant', content: first!.answerText }] as never, deps: deps as never, now: TUE_11 })
    expect(r!.answerText).toBe('Dropped, sir. Nothing was sent.')
    expect(admin.mock.calls.some((c) => c[0] === 'manual-send')).toBe(false)
  })
})

describe('images from the Wix media library (Filip 2026-12-01)', () => {
  it('the language webinar has its library; every image is a resized Wix media URL', () => {
    const ids = WEBINARS.tuesday.images.map((i) => i.id)
    expect(ids).toEqual(['host', 'bonuses', 'bookmarks', 'thinking', 'valetudinarian', 'worksheet'])
    for (const i of WEBINARS.tuesday.images) expect(i.url).toMatch(/^https:\/\/static\.wixstatic\.com\/media\/7e0e84_[0-9a-f]+~mv2\.(png|jpg)\/v1\/fit\/w_\d+,h_\d+,q_\d+/)
    // photos as JPG, transparent art stays PNG (a JPG would turn the transparency black)
    expect(WEBINARS.tuesday.images.find((i) => i.id === 'host')!.url).toContain('enc_jpg')
    expect(WEBINARS.tuesday.images.find((i) => i.id === 'bookmarks')!.url).not.toContain('enc_jpg')
  })
  it('the mail carries only library images the model picked: at most 2, unknown ids dropped, placed where asked', () => {
    const html = buildMailHtml(WEBINARS.tuesday, { ...CONTENT, subject: 'S', images: [{ id: 'bonuses', after: 'value' }, { id: 'https://evil.example/x.png', after: 'intro' }, { id: 'host', after: 'intro' }, { id: 'thinking' }] })
    const srcs = [...html.matchAll(/<img [^>]*src="([^"]+)"/g)].map((m) => m[1])
    expect(srcs).toHaveLength(3) // the Kozak header + 2 picked
    expect(srcs.some((s) => s.includes('evil'))).toBe(false)
    expect(html.indexOf('7e0e84_7cf3945136f8450f836e637e5c6740c6')).toBeLessThan(html.indexOf('Co zabierzesz ze sobą')) // host after the intro
    expect(html.indexOf('7e0e84_eed6593022474eb6bf525082a4db8faf')).toBeGreaterThan(html.indexOf('Co zabierzesz ze sobą')) // bonuses after the value box
    expect(validateTemplate('d.html', html).blocked).toEqual([])
  })
  it('the model is told which images exist and what they fit', async () => {
    const spy = vi.fn(async () => ({ text: JSON.stringify(CONTENT) }))
    await composeMail({ webinar: WEBINARS.tuesday, instruction: 'x', llm: spy })
    expect(spy.mock.calls[0][0]).toContain('- bonuses: makieta bonusów')
    expect(spy.mock.calls[0][0]).toContain('"images":[{"id"')
  })
})
