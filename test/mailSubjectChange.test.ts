// "change the subject of the upcoming email for webinar attendence to something else" (Filip 2026-12-01): Stanley DOES it.
import { describe, expect, it, vi } from 'vitest'
import { answerSubjectChange, isSubjectChangeRequest, pickedOptionNumber, explicitSubject } from '../netlify/shared/mailSubjectChange.js'
import { applySubjectOverrides } from '../netlify/shared/webinarMailTemplates.js'
import { adminAction } from '../netlify/shared/webinarMailAdmin.js'
import { buildQueue } from '../netlify/shared/webinarMail.js'
import { createMemoryStore } from '../netlify/shared/webinarMailStore.js'

const tpl = (file: string, subject: string) => ({ file, html: `<title>${subject}</title><meta name="preheader" content=""><p>Jingiel z dzieciństwa pamiętasz, a wczorajszy tekst? Dziś o 18:00 webinar o pamięci.</p><a href="{{WEBINAR_URL}}">x</a>` })
const T = [tpl('03-jingiel.html', 'jingiel z dzieciństwa pamiętasz. a wczorajszy tekst?'), tpl('04-dzis.html', 'dziś o 18:00 darmowy webinar o pamięci')]
const STATUS = { nextWakeUp: { slot: 'thursday', at: '2026-12-03T05:00:00.000Z' }, queues: [{ slot: 'thursday', next: { file: '03-jingiel.html', subject: 'jingiel z dzieciństwa pamiętasz. a wczorajszy tekst?' } }] }

describe('recognising the request', () => {
  it.each([
    'change the subject of the upcoming email for webinar attendence to something else',
    'zmień temat maila webinarowego na coś innego',
    'zmien temat najbliższego maila na „Pamięć, która nie zawodzi”',
  ])('yes: %s', (q) => expect(isSubjectChangeRequest(q)).toBe(true))
  it.each(['czy masz w kolejce mail do wysłania o 12?', 'jaki ROAS dzisiaj', 'zmień termin rolki na piątek'])('no: %s', (q) => expect(isSubjectChangeRequest(q)).toBe(false))
  it('picks and explicit subjects', () => {
    expect(pickedOptionNumber('2')).toBe(2)
    expect(pickedOptionNumber('opcja 3')).toBe(3)
    expect(pickedOptionNumber('the second')).toBe(2)
    expect(pickedOptionNumber('ile zamówień')).toBeNull()
    expect(explicitSubject('zmień temat na „Pamięć, która nie zawodzi”')).toBe('Pamięć, która nie zawodzi')
    expect(explicitSubject('change the subject to something else')).toBeNull()
    expect(explicitSubject('change the subject of the mail to Webinar o pamięci dziś o 18')).toBe('Webinar o pamięci dziś o 18')
  })
})

describe('the flow: three options, then the pick is set', () => {
  it('"to something else" → three subjects from the mail text, then "2" sets the second one', async () => {
    const setSubject = vi.fn(async (b: { subject: string }) => ({ ok: true, old: STATUS.queues[0].next.subject, subject: b.subject }))
    const deps = {
      automat: async () => STATUS, setSubject, loadTemplates: async () => T,
      llm: async () => ({ text: 'Dziś o 18:00: webinar o pamięci\nTrening pamięci dziś wieczorem!\nPamięć, która nie zawodzi — webinar o 18:00' }),
    }
    const offer = await answerSubjectChange({ message: 'change the subject of the upcoming email for webinar attendence to something else', deps: deps as never })
    expect(offer!.answerText).toContain('Three new subjects for the memory webinar mail of Thursday 3 December, 07:00')
    expect(offer!.answerText).toContain('1. "Dziś o 18:00: webinar o pamięci"')
    expect(offer!.answerText).not.toContain('Trening pamięci dziś wieczorem!') // "!" fails the subject rules
    expect(offer!.answerText).toContain('[SUBJECT OPTIONS slot=thursday file=03-jingiel.html]')
    expect(setSubject).not.toHaveBeenCalled()

    const done = await answerSubjectChange({ message: '2', history: [{ role: 'user', content: 'x' }, { role: 'assistant', content: offer!.answerText }] as never, deps: deps as never })
    expect(setSubject).toHaveBeenCalledWith({ slot: 'thursday', file: '03-jingiel.html', subject: 'Pamięć, która nie zawodzi — webinar o 18:00' })
    expect(done!.answerText).toMatch(/^Done, sir\. .*"Pamięć, która nie zawodzi — webinar o 18:00" \(was "jingiel/)
  })
  it('a subject in quotes is set at once', async () => {
    const setSubject = vi.fn(async (b: { subject: string }) => ({ ok: true, old: 'stary', subject: b.subject }))
    const r = await answerSubjectChange({ message: 'zmień temat maila na „Pamięć, która nie zawodzi”', deps: { automat: async () => STATUS, setSubject, loadTemplates: async () => T, llm: vi.fn() } as never })
    expect(setSubject).toHaveBeenCalledWith({ slot: 'thursday', file: '03-jingiel.html', subject: 'Pamięć, która nie zawodzi' })
    expect(r!.answerText).toContain('Done, sir.')
  })
  it('"2" without an open offer is not a subject change', async () => {
    expect(await answerSubjectChange({ message: '2', history: [], deps: {} as never })).toBeNull()
  })
})

describe('the override reaches the queue, the test and the send', () => {
  it('replaces the <title> in memory; the template file stays as it is', () => {
    const [a] = applySubjectOverrides([T[0]], { '03-jingiel.html': { subject: 'Nowy temat & więcej' } })
    expect(a.html).toContain('<title>Nowy temat &amp; więcej</title>')
    expect(T[0].html).toContain('<title>jingiel')
    expect(buildQueue('thursday', applySubjectOverrides(T, { '03-jingiel.html': 'Nowy temat' }), []).next?.subject).toBe('Nowy temat')
  })
  it('set-subject validates, stores, and refuses a sent template or a blocked subject', async () => {
    const store = createMemoryStore()
    const deps = { store, wix: {}, loadTemplates: async () => applySubjectOverrides(T, await store.getSubjectOverrides()) }
    expect(await adminAction({ action: 'set-subject', body: { slot: 'thursday', file: '03-jingiel.html', subject: 'Webinar o pamięci dziś!' }, deps: deps as never })).toMatchObject({ ok: false })
    expect(await adminAction({ action: 'set-subject', body: { slot: 'thursday', file: '03-jingiel.html', subject: 'Pamięć, która nie zawodzi' }, deps: deps as never })).toMatchObject({ ok: true, old: 'jingiel z dzieciństwa pamiętasz. a wczorajszy tekst?', subject: 'Pamięć, która nie zawodzi' })
    expect(buildQueue('thursday', await deps.loadTemplates(), []).next?.subject).toBe('Pamięć, która nie zawodzi')
    await store.addLog({ key: '2026-12-03-thursday', date: '2026-12-03', slot: 'thursday', templateFile: '04-dzis.html', status: 'scheduled', subject: 's', variant: 'landing' })
    expect(await adminAction({ action: 'set-subject', body: { slot: 'thursday', file: '04-dzis.html', subject: 'Inny temat' }, deps: deps as never })).toMatchObject({ ok: false })
  })
})
