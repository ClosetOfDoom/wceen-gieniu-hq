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
  it('a recipients question is answered first, with the live count from Wix', async () => {
    const d = { ...deps(), wix: { ...wix, getSenderName: async () => 'Filip Dąbrowski', countEmailSubscribers: async () => 2496 } }
    const r = await answerMailQueue({ deps: d as never, message: 'kto jest adresatem maila o 12?', now: NOW })
    expect(r.answerText.split('\n')[0]).toBe('Recipients of every webinar mail: Subskrybenci e-mail (SUBSCRIBED, bez odbić i spamu), 2496 contacts now.')
    expect(r.answerText).toContain('2496 contacts now')
    expect(r.answerText).not.toMatch(/cannot assist|afraid/i)
  })
})

describe('the sender question is answered first, from the per-webinar sender (2026-12-01)', () => {
  const d = (current: string) => ({ ...deps(), wix: { ...wix, getSenderName: async () => current, countEmailSubscribers: async () => 2489 } })
  it('"nadawcą maila w czwartek ma być marek szurawski, wiesz o tym?" → Yes, Marek Szurawski, and why Wix shows Filip now', async () => {
    const msg = 'nadawcą maila w czwartek ma być marek szurawski, wiesz o tym?'
    expect(isMailQueueQuestion(msg)).toBe(true)
    const r = await answerMailQueue({ deps: d('Filip Dąbrowski') as never, message: msg, now: NOW })
    expect(r.answerText.split('\n')[0]).toBe('Yes, sir. The Thursday (memory webinar) mail goes out from "Marek Szurawski". The automat sets that sender name in Wix right before it publishes the mail and checks it by reading it back.')
    expect(r.answerText).toContain('Wix shows "Filip Dąbrowski" right now only because the last send set it')
    expect(r.speechText).toBe('Yes, sir. The Thursday mail goes out from Marek Szurawski.')
    expect(r.answerText.indexOf('Yes, sir.')).toBeLessThan(r.answerText.indexOf('Already sent today'))
  })
  it('a wrong name is corrected', async () => {
    const r = await answerMailQueue({ deps: d('Marek Szurawski') as never, message: 'nadawcą maila we wtorek jest marek szurawski?', now: NOW })
    expect(r.answerText.split('\n')[0]).toMatch(/^No, sir: the Tuesday \(language webinar\) mail is set to go out from "Filip Dąbrowski", not "Marek Szurawski"\./)
  })
})

// Filip 2026-12-05: asked about upcoming scheduled mails, Stanley said nothing of the Cogni promotion: those slots are created in Wix
// only 32–60 minutes before they go out, so the Wix list never shows them. The package schedule (up to 30 June 2027) is read too.
describe('Cogni mails planned', () => {
  const cogni = async () => ({
    upcoming: [
      { logical_id: 'C90_20261206_general', effective: '2026-12-06T10:00:00+01:00', from_name: 'Cogniś z Cogni', slot: 'general', era: 'cogni', subjects: ['Ten sweter ma bardzo głośny tren'], profiles: 11 },
      { logical_id: 'C90_20261207_sale', effective: '2026-12-07T19:00:00+01:00', from_name: 'Cogniś z Cogni', slot: 'sale', era: 'cogni', subjects: ['Twój pierwszy mały projekt w Cogni'], profiles: 8 },
    ],
    remaining: 107, last: '2027-06-30T19:00:00+02:00',
  })
  const noneInWix = { listRecentCampaigns: async () => [], getCampaign: async () => null }
  it('lists the planned Cogni slots with time, sender and subject even when Wix has nothing scheduled', async () => {
    const r = await answerMailQueue({ deps: { ...deps(), wix: noneInWix, cogni } as never, now: new Date('2026-12-05T10:00:00Z') })
    expect(r.answerText).toContain('Nothing is scheduled in Wix yet, sir, but the Cogni automat has mails planned')
    expect(r.answerText).toContain('Sunday 6 December at 10:00, general, from "Cogniś z Cogni": "Ten sweter ma bardzo głośny tren" (11 segment versions)')
    expect(r.answerText).toContain('Monday 7 December at 19:00, sale')
    expect(r.answerText).toContain('holds 107 more slots up to 2027-06-30')
    expect(r.answerText).not.toContain('No, sir. Nothing is scheduled')
    expect(r.speechText).toMatch(/2 Cogni mails are planned/)
  })
  it('a failing Cogni read is NO DATA, not silence', async () => {
    const r = await answerMailQueue({ deps: { ...deps(), wix: noneInWix, cogni: async () => { throw new Error('package unreadable') } } as never, now: NOW })
    expect(r.answerText).toMatch(/NO DATA: .*Cogni plan \(package unreadable\)/)
  })
})
