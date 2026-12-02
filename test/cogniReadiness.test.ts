// Readiness of the future Cogni slots and the basic results: a stopped WSZTP phase is found now, and a missing
// source shows NO DATA, never 0.
import { describe, expect, it } from 'vitest'
import { loadCogniPackage } from '../netlify/shared/cogniCampaign.js'
import { cogniReadiness } from '../netlify/shared/cogniReadiness.js'
import { cogniStatus, statusText } from '../netlify/shared/cogniStatus.js'

const pkg = await loadCogniPackage()
const NOW = new Date('2026-12-02T12:00:00Z')
const OFFER = { offerVerified: true, bonusMonths: 12, bonusExtraCharge: 0, turnusDatesMatch: true, priceVerified: true, totalPrice: 3450, deposit: 1250, balance: 2200, missing: [] }
const PRICE = { priceVerified: true, annualPrice: 499.99, monthlyPrice: 59.99 }

describe('readiness of the future slots', () => {
  it('all confirmed, bookings readable and none without a turnus → ready', () => {
    const r = cogniReadiness({ pkg, now: NOW, cogniPricing: PRICE, wsztpOffer: OFFER, bookings: new Map() })
    expect(r.ok).toBe(true)
    expect(r.futureSlots).toBe(109)
  })
  it('the WSZTP offer gone from the page → ALARM today, naming what is missing', () => {
    const r = cogniReadiness({ pkg, now: NOW, cogniPricing: PRICE, wsztpOffer: { missing: ['bonus'] }, bookings: new Map() })
    expect(r.ok).toBe(false)
    expect(r.issues[0]).toMatch(/WSZTP phase \(74 slots from 2027-02-22\): the offer is not confirmed .*missing: bonus/)
  })
  it('bookings unreadable, or a confirmed booking without a turnus → ALARM', () => {
    expect(cogniReadiness({ pkg, now: NOW, cogniPricing: PRICE, wsztpOffer: OFFER, bookings: null }).issues.join()).toContain('bookings unreadable')
    const b = new Map([['a@x.pl', { verified: true, season: 2027, status: 'confirmed', turnusId: null }]])
    expect(cogniReadiness({ pkg, now: NOW, cogniPricing: PRICE, wsztpOffer: OFFER, bookings: b }).issues.join()).toContain('1 confirmed WSZTP 2027 booking(s) without a known turnus')
  })
  it('a SUSPENDED Wix Email Marketing account is an ALARM (2026-12-02)', () => {
    const r = cogniReadiness({ pkg, now: NOW, cogniPricing: PRICE, wsztpOffer: OFFER, bookings: new Map(), account: { status: 'SUSPENDED' } })
    expect(r.ok).toBe(false)
    expect(r.issues[0]).toContain('Wix Email Marketing account is SUSPENDED')
  })
  it('an unconfirmed Cogni price is not an alarm (the fallback goes out), it is said as info', () => {
    const r = cogniReadiness({ pkg, now: NOW, cogniPricing: { priceVerified: false, error: 'x' }, wsztpOffer: OFFER, bookings: new Map() })
    expect(r.ok).toBe(true)
    expect(r.info.join()).toContain('Cogni price not confirmed')
  })
})

describe('status and results', () => {
  it('published / distribution / sent / delivered apart; paid Cogni and bonus activations are NO DATA, not 0', async () => {
    const db = {
      slotRuns: async () => [{ slot_key: 'C90_20261203_kickoff', send_at: '2026-12-03T18:15:00Z', status: 'published', detail: { results: [{ key: 'C90_20261203_kickoff__hot|fallback', status: 'accepted', wixCampaignId: 'w1', recipients: 1301, from: 'Cogniś z Cogni' }] } }],
      ledgerCounts: async () => ({ rows: 1301, uniqueContacts: 1301, duplicates: 0, byStatus: { accepted: 1301 } }),
      wsztpPayments: async () => ({ bookings: 2, deposits: 2, full: 0, paid: 2500 }),
    }
    const wix = { accountDetails: async () => ({ status: 'ACTIVE' }), getCampaign: async () => ({ visibilityStatus: 'PUBLISHED', distributionStatus: 'SCHEDULED', mailsSent: null, delivered: null }) }
    const s = await cogniStatus({ pkg, wix: wix as never, db: db as never, reads: { cogniPricing: PRICE, wsztpOffer: OFFER, bookings: new Map() }, now: NOW })
    expect(s.slots[0].campaigns[0]).toMatchObject({ published: true, distribution: 'SCHEDULED', sent: null, delivered: null })
    const t = statusText(s)
    expect(t).toContain('published true · SCHEDULED · sent NO DATA · delivered NO DATA')
    expect(t).toContain('paid Cogni subscriptions: NO DATA')
    expect(t).toContain('bonus-year activations: NO DATA')
    expect(t).toContain('WSZTP 2027 bookings: 2 (deposits 2, full payments 0)')
    expect(t).not.toMatch(/subscriptions: 0/)
  })
})
