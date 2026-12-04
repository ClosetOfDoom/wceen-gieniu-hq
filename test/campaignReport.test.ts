// "What about the email campaigns for the Cogni app?" must be answered with the Wix figures (Filip 2026-12-04: it answered NO DATA).
import { describe, expect, it } from 'vitest'
import { campaignReport, reportText, isCampaignResultsQuestion, isCogniCampaignQuestion } from '../netlify/shared/campaignReport.js'
import { mentionsCogni } from '../netlify/shared/productAliases.js'

const NOW = new Date('2026-12-04T12:00:00Z')
const camp = (id: string, subject: string, published: string, status = 'DISTRIBUTED') => ({ campaignId: id, emailSubject: subject, distributionStatus: status, datePublished: published })
const CAMPS = [
  camp('c1', 'Na początek wystarczy jedna próba', '2026-12-03T17:16:14Z'),
  camp('c2', 'Czy umiesz odpowiedzieć także od drugiej strony?', '2026-12-03T17:16:20Z'),
  camp('w1', 'Jak raz na zawsze uporać się z problemem słabej pamięci', '2026-12-03T16:07:42Z'),
  camp('t1', 'TEST nadawcy: Cogniś z Cogni', '2026-12-02T12:44:40Z'),
  camp('old', 'Stary mail', '2026-11-01T10:00:00Z'),
]
const STATS: Record<string, object> = {
  c1: { delivered: 1000, opened: 100, clicked: 5, bounced: 10 }, c2: { delivered: 200, opened: 50, clicked: 4, bounced: 1 },
  w1: { delivered: 5410, opened: 800, clicked: 17, bounced: 130 }, t1: { delivered: 1, opened: 1, clicked: 0, bounced: 0 }, old: { delivered: 9, opened: 9, clicked: 9, bounced: 9 },
}
const wix = (list = CAMPS) => ({
  listRecentCampaigns: async () => list,
  campaignStats: async (ids: string[]) => Object.fromEntries(ids.map((i) => [i, STATS[i]])),
  
})
const deps = (extra = {}) => ({ wix: wix(), cogniIds: new Map([['c1', 'kickoff hot']]), cogniSubjects: new Set(['czy umiesz odpowiedzieć także od drugiej strony?']), ...extra })

describe('Cogni spellings (one dictionary)', () => {
  it.each(['what about the Cogni app', 'our application cognate', 'Cogniś z Cogni', 'kampanie na aplikację Cogni', 'kogni', 'cogni.center'])('"%s" is Cogni', (t) => expect(mentionsCogni(t)).toBe(true))
  it.each(['cognitive training', 'cognition', 'jak poszły maile', 'webinar pamięciowy'])('"%s" is not', (t) => expect(mentionsCogni(t)).toBe(false))
})

describe('routing questions', () => {
  it('the real voice question is a Cogni campaign question', () => {
    expect(isCogniCampaignQuestion("what's about email campaigns that we prepared for promotion of our application cognate")).toBe(true)
    expect(isCogniCampaignQuestion('jakie kampanie mailowe na aplikację Cogni')).toBe(true)
    expect(isCogniCampaignQuestion('how is the Cogni app doing')).toBe(false)
  })
  it('results questions in PL and EN, not the queue or the inbox', () => {
    for (const q of ['jak poszły maile', 'how did the email campaigns go', 'email stats for last week', 'wyniki kampanii mailowych', 'jakie mamy otwarcia w mailach']) expect(isCampaignResultsQuestion(q), q).toBe(true)
    for (const q of ['is a mail queued for 12:00?', 'what mails go out today', 'unread mails in the inbox', 'what is the status of the mail queue']) expect(isCampaignResultsQuestion(q), q).toBe(false)
  })
})

describe('campaignReport', () => {
  it('classifies by ledger (certain) and by subject (approximate), keeps the numbers of Wix, drops what is out of the window', async () => {
    const r = await campaignReport({ deps: deps(), now: NOW })
    expect(r.rows.map((x: { campaignId: string }) => x.campaignId).sort()).toEqual(['c1', 'c2', 't1', 'w1'])
    const by = Object.fromEntries(r.rows.map((x: { campaignId: string }) => [x.campaignId, x]))
    expect(by.c1).toMatchObject({ cogni: true, key: 'ledger', sent: 1010, delivered: 1000, opened: 100, clicked: 5, bounced: 10 })
    expect(by.c2).toMatchObject({ cogni: true, key: 'subject' })
    expect(by.w1).toMatchObject({ cogni: false, delivered: 5410 })
    expect(by.t1).toMatchObject({ cogni: true, test: true })
    expect(r.cogni).toMatchObject({ campaigns: 2, delivered: 1200, opened: 150, clicked: 9, bounced: 11 }) // the 1-recipient test is not in the totals
    expect(r.other).toMatchObject({ campaigns: 1, delivered: 5410 })
    expect(r.tests).toEqual({ campaigns: 1, cogni: 1 })
  })

  it('the text carries the figures, the key, and one sentence on sales; no template refusal', async () => {
    const t = reportText(await campaignReport({ deps: deps(), now: NOW }), { forComparison: true })
    expect(t).toContain('1000')
    expect(t).toContain('100 (10.0%)')
    expect(t).toContain('[kickoff hot]')
    expect(t).toMatch(/Cogni = the campaign is in a Cogni slot run \(certain\)/)
    expect(t).toMatch(/Sales: NO DATA — Wix shows 0 zł/)
    expect(t).not.toMatch(/say which figure you need|none of my sources/)
    expect(t.split('\n')[0]).toMatch(/^Last 14 days: Cogni 2 campaigns, 1200 delivered/)
  })

  it('says so when the ledger cannot be read: the split is approximate', async () => {
    const t = reportText(await campaignReport({ deps: deps({ cogniIds: new Map(), ledgerError: 'Supabase 500' }), now: NOW }))
    expect(t).toMatch(/subject only \(the slot ledger could not be read: Supabase 500\) — the split is approximate/)
  })

  it('NO DATA only when Wix returned nothing in the window, and then it names the source and the window', async () => {
    const r = await campaignReport({ deps: deps({ wix: wix([camp('old', 'Stary mail', '2026-11-01T10:00:00Z')]) }), now: NOW })
    expect(r).toMatchObject({ noData: true, source: 'Wix Email Marketing' })
    expect(reportText(r)).toBe('NO DATA: Wix Email Marketing returned no campaigns published between 2026-11-20 and 2026-12-04 (last 14 days), sir.')
  })

  it('Cogni empty but other campaigns exist → not NO DATA, the Cogni block says none matched', async () => {
    const t = reportText(await campaignReport({ deps: deps({ wix: wix([camp('w1', 'Webinar', '2026-12-03T16:07:42Z')]), cogniIds: new Map(), cogniSubjects: new Set() }), now: NOW }), { forComparison: true })
    expect(t).not.toMatch(/^NO DATA/)
    expect(t).toMatch(/COGNI campaigns\n\| date[^\n]*\n\(none in this window\)/)
  })

  it('a scheduled campaign is listed as scheduled, not as zero', async () => {
    const r = await campaignReport({ deps: deps({ wix: wix([...CAMPS.slice(0, 1), camp('s1', 'Jutro', '2026-12-04T11:00:00Z', 'SCHEDULED')]) }), now: NOW })
    expect(r.rows.find((x: { campaignId: string }) => x.campaignId === 's1')).toMatchObject({ status: 'SCHEDULED' })
  })
})
