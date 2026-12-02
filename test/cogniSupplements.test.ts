// Durable additions to the Cogni package (Filip 2026-12-02): the Cogni sale offers reach ogolny and KLIENT-NIEAKTYWNY too.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { applySupplements, NOT_NEUTRAL } from '../netlify/shared/cogniSupplements.js'
import { loadCogniPackage, makeRouter, buildSlots, planSlot } from '../netlify/shared/cogniCampaign.js'

const SUP = JSON.parse(readFileSync('cogni-campaign/supplements.json', 'utf8'))
const strip = (h: string) => String(h).replace(/<!--[\s\S]*?-->/g, '')
let n = 0
const contact = (labels: string[]) => ({ id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, info: { labelKeys: { items: labels } }, primaryEmail: { email: `s${n}@example.test`, subscriptionStatus: 'SUBSCRIBED', deliverabilityStatus: 'INACTIVE' } })

describe('Cogni supplements', () => {
  it('every Cogni sale slot has an ogolny and a nieaktywny variant: same slot, sender, time, subject, CTA, price rule; only utm / ids differ', async () => {
    const pkg = await loadCogniPackage()
    expect(pkg.supplement_report).toMatchObject({ issues: [], changed_sources: [] })
    const sales = buildSlots(pkg).filter((s) => s.era_id === 'cogni' && Object.values(s.byProfile)[0].slot === 'sale')
    expect(sales.length).toBe(11)
    for (const s of sales) {
      const hot = s.byProfile.hot
      for (const p of ['ogolny', 'nieaktywny']) {
        const v = s.byProfile[p]
        expect(v, `${s.logical_id}/${p}`).toBeTruthy()
        expect(v).toMatchObject({ logical_id: s.logical_id, from_name: hot.from_name, send_at: hot.send_at, subject_a: hot.subject_a, preheader: hot.preheader, cta: hot.cta, requires_price: hot.requires_price, campaign_id: `${s.logical_id}__${p}` })
        const back = (h: string) => strip(h).replace(new RegExp(`_${p}_(cognis|marek)_`, 'g'), '_hot_$1_') // the sender (Cogniś / Marek) stays
        expect(back(v.html)).toBe(strip(hot.html))
        expect(back(v.fallback_html)).toBe(strip(hot.fallback_html))
        expect(strip(v.html)).not.toMatch(NOT_NEUTRAL)
        expect(v.url).toMatch(new RegExp(`utm_content=${s.logical_id}_${p}_(cognis|marek)_a`))
      }
      // subscribers and returners stay outside the offer; WSZTP / participant paths untouched
      for (const p of ['pro_roczny', 'pro_miesieczny', 'anulowany', 'uczestnik_I']) expect(s.byProfile[p]).toBeUndefined()
    }
    // nothing outside the Cogni sale slots was added
    expect(pkg.messages.filter((m: { supplement?: unknown; slot: string; era_id: string }) => m.supplement && (m.slot !== 'sale' || m.era_id !== 'cogni'))).toEqual([])
  })

  it('one variant per contact on 7.12: ogolny / KLIENT-NIEAKTYWNY get the neutral offer; Pro and anulowany get nothing', async () => {
    const pkg = await loadCogniPackage()
    const slot = buildSlots(pkg).find((s) => s.logical_id === 'C90_20261207_sale')!
    const plain = contact([]); const inactive = contact(['custom.klient-nieaktywny']); const pro = contact(['custom.klient-nieaktywny', 'custom.cogni-pro-roczny-4EFEB']); const hot = contact(['custom.pp-hot'])
    const p = planSlot({ pkg, router: makeRouter(pkg), slot, contacts: [plain, inactive, pro, hot], live: { priceVerified: true, annualPrice: 499.99, monthlyPrice: 59.99 } })
    const where = Object.fromEntries(p.groups.flatMap((g: { profile_id: string; contactIds: string[] }) => g.contactIds.map((id) => [id, g.profile_id])))
    expect(where).toEqual({ [plain.id]: 'ogolny', [inactive.id]: 'nieaktywny', [hot.id]: 'hot' })
    expect(p.skipped).toMatchObject({ NO_VARIANT_FOR_pro_roczny: 1 })
  })

  it('survives a re-import, yields to the package, refuses a non-neutral source', () => {
    const msg = (profile_id: string, body: string) => ({ logical_id: 'X_sale', era_id: 'cogni', slot: 'sale', profile_id, profile_name: profile_id, campaign_id: `X_sale__${profile_id}`, subject_a: 'S', preheader: 'P', html: `<p>${body}</p><a href="u?utm_content=X_sale_${profile_id}_cognis_a">CTA</a>`, fallback_html: `<p>${body}</p>`, url: `u?utm_content=X_sale_${profile_id}_cognis_a`, fallback_url: 'u', active: true })
    const rule = { ...SUP.rules[0], approved_sources: {} }
    const fresh = { messages: [msg('hot', 'Metoda i oferta Pro.')] } // a re-imported package without the additions
    const out = applySupplements(fresh, { rules: [rule] })
    expect(out.supplement_report.added).toEqual(['X_sale/ogolny', 'X_sale/nieaktywny'])
    expect(out.messages.find((m: { profile_id: string }) => m.profile_id === 'ogolny')!.url).toBe('u?utm_content=X_sale_ogolny_cognis_a')
    expect(fresh.messages).toHaveLength(1) // input not changed
    const own = applySupplements({ messages: [msg('hot', 'Metoda.'), msg('ogolny', 'Własna wersja z paczki.')] }, { rules: [rule] })
    expect(own.supplement_report.kept_from_package).toEqual(['X_sale/ogolny'])
    expect(own.messages.filter((m: { profile_id: string }) => m.profile_id === 'ogolny')).toHaveLength(1)
    const claim = applySupplements({ messages: [msg('hot', 'Masz już konto w Cogni.')] }, { rules: [rule] })
    expect(claim.supplement_report.added).toEqual([])
    expect(claim.supplement_report.issues[0]).toMatch(/not neutral/)
  })
})
