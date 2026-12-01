// "czy masz w kolejce mail do wysłania o 12?" must be answered from Wix + the automat, never by the dashboard model.
import { describe, expect, it } from 'vitest'
import { isMailQueueQuestion, answerMailQueue } from '../netlify/shared/mailQueueAnswer.js'
import { trackedLinkTargets, findSendsToday } from '../netlify/shared/webinarMail.js'

const NOW = new Date('2026-12-01T10:30:00Z') // Tue 11:30 Warsaw

describe('isMailQueueQuestion', () => {
  it.each([
    'czy masz w kolejce mail do wysłania o 12?',
    'jakie maile wychodzą dziś?',
    'is there a mail scheduled for 12?',
    'what campaign goes out today',
    'kiedy następny mail webinarowy?',
  ])('yes: %s', (q) => expect(isMailQueueQuestion(q)).toBe(true))
  it.each(['ile zamówień dziś?', 'przesuń rolkę na piątek', 'masz nieprzeczytane maile od klientów?', 'jaki ROAS dzisiaj'])('no: %s', (q) => expect(isMailQueueQuestion(q)).toBe(false))
})

const wix = {
  listRecentCampaigns: async () => [
    { campaignId: 'c12', distributionStatus: 'SCHEDULED', datePublished: '2026-12-01T10:03:30Z', emailSubject: 'Dziś o 18:00: bezpłatne szkolenie „Język w 17 godzin”' },
    { campaignId: 'c07', distributionStatus: 'DISTRIBUTED', datePublished: '2026-12-01T05:01:35Z', emailSubject: 'Recepcja hotelu i cisza w głowie' },
    { campaignId: 'old', distributionStatus: 'DISTRIBUTED', datePublished: '2026-11-30T19:34:32Z', emailSubject: 'Harry Potter' },
  ],
  getCampaign: async (id: string) => ({ campaignId: id, dateScheduled: id === 'c12' ? '2026-12-01T11:00:00Z' : id === 'c07' ? '2026-12-01T06:00:00Z' : null }),
}
const deps = (state = { auto: true, pause: false }) => ({
  wix,
  automat: async () => ({ state, nextWakeUp: { slot: 'thursday', at: '2026-12-03T05:00:00.000Z' }, queues: [{ slot: 'thursday', next: { subject: 'Dziś o 18:00 pamięć' }, nextVariant: 'landing' }] }),
})

describe('answerMailQueue', () => {
  it('names the 12:00 mail with its subject, what already went out today, and the next automatic send', async () => {
    const r = await answerMailQueue({ deps: deps() as never, now: NOW })
    expect(r.intent).toBe('webinar_mail')
    expect(r.answerText).toContain('Yes, sir. One mail is scheduled in Wix:')
    expect(r.answerText).toContain('today at 12:00: "Dziś o 18:00: bezpłatne szkolenie „Język w 17 godzin”"')
    expect(r.answerText).toContain('Already sent today:\n• 07:00: "Recepcja hotelu i cisza w głowie"')
    expect(r.answerText).not.toContain('Harry Potter')
    expect(r.answerText).toMatch(/Next automatic send \(memory webinar\): Thursday 3 December, 07:00, "Dziś o 18:00 pamięć"/)
    expect(r.speechText).toBe('Yes, sir. One mail is scheduled. The first goes out today at 12:00.')
    expect(r.answerText).not.toMatch(/database|Supabase|orders/)
  })
  it('AUTO off is said plainly; a Wix failure is NO DATA, not a guess', async () => {
    const r = await answerMailQueue({ deps: { ...deps({ auto: false, pause: false }), wix: { listRecentCampaigns: async () => { throw new Error('HTTP 401') }, getCampaign: async () => null } } as never, now: NOW })
    expect(r.answerText).toContain('AUTO is OFF')
    expect(r.answerText).toContain('NO DATA: Wix campaigns (HTTP 401)')
    expect(r.answerText).not.toContain('Yes, sir')
  })
})

describe('"already sent today" sees through Wix tracking links (07:00 mail of 2026-12-01 was missed)', () => {
  const payload = Buffer.from(JSON.stringify({ u: 'https://www.wceen.com/webinar-jezyk-w-17h', m: 'mail' })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const html = `<a href="https://wceen.com/so/71Q8n3lYy/c?w=sigSIG_-1.${payload}">Rezerwuję</a>`
  it('decodes the target URL', () => expect(trackedLinkTargets(html)).toEqual(['https://www.wceen.com/webinar-jezyk-w-17h']))
  it('findSendsToday finds the campaign whose only link is a tracking link', async () => {
    const w = { listRecentCampaigns: async () => [{ campaignId: 'c07', distributionStatus: 'DISTRIBUTED', datePublished: '2026-12-01T05:01:35Z' }], previewCampaign: async () => ({ html }) }
    expect((await findSendsToday({ slot: 'tuesday', today: '2026-12-01', wix: w as never })).map((c) => c.campaignId)).toEqual(['c07'])
  })
})

describe('typos and who-gets-it questions are answered from data, never refused', () => {
  it('"w tym mailu zalplanowanym adresatem mam być ja" is a mail question (typo included)', () => {
    expect(isMailQueueQuestion('w tym mailu zalplanowanym adresatem mam być ja - filip dąbrowski')).toBe(true)
  })
  it('sender and recipients come from Wix, with where a change is made', async () => {
    const d = { ...deps(), wix: { ...wix, getSenderName: async () => 'Filip Dąbrowski', countEmailSubscribers: async () => 2496 } }
    const r = await answerMailQueue({ deps: d as never, message: 'kto jest adresatem maila o 12?', now: NOW })
    expect(r.answerText).toContain('Sender name in Wix: Filip Dąbrowski')
    expect(r.answerText).toContain('2496 contacts now')
    expect(r.answerText).not.toMatch(/cannot assist|afraid/i)
  })
})
