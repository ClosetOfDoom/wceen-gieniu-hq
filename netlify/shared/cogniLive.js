// cogniLive.js — fresh reads that may set the package's verification flags. A flag is set ONLY from a real read;
// anything unread or unmatched stays unset and the router picks the complete fallback (or holds the WSZTP slot).
//
//   readCogniPricing  — cogni.center publishes its offers as JSON-LD (Offer price 59.99 / 499.99 PLN, read 2026-12-02):
//                       priceVerified only when BOTH prices are there and equal the package's (499.99 / 59.99).
//   readWsztpOffer    — www.wceen.com/wsztp: full price 3450 zł, deposit 1250 zł, balance 2200 zł, the bonus
//                       "12 miesięcy … Cogni Pro" at no extra charge, the four 2027 turnus dates exactly.
//   readWsztpBookings — orders (Wix → Supabase): paid "Edycja 2027" orders = confirmed 2027 bookings, by e-mail.
//                       The turnus is NOT in the order data we have (product "… Edycja 2026 (Zadatek)", raw_payload
//                       empty, the Wix eCommerce API answers 403 to this API key): turnusId stays null, and the router
//                       holds such a contact (CONFIRMED_BOOKING_WITHOUT_TURNUS) instead of offering a seat again.
// Not readable with the integrations we have: the challenge rotation in the app, per-person Cogni billing / access.

export const TURNUSY_2027 = Object.freeze([
  { id: 'I', start: '2027-06-28', end: '2027-07-07', text: '28.06–07.07.2027' },
  { id: 'II', start: '2027-07-12', end: '2027-07-21', text: '12.07–21.07.2027' },
  { id: 'III', start: '2027-07-26', end: '2027-08-04', text: '26.07–04.08.2027' },
  { id: 'IV', start: '2027-08-09', end: '2027-08-18', text: '09.08–18.08.2027' },
])

const pageText = (html) => String(html)
  .replace(/<script(?![^>]*ld\+json)[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;|&#8203;|​|⁠/g, ' ').replace(/&ndash;|–|—/g, '–').replace(/&oacute;/g, 'ó').replace(/\s+/g, ' ')

/** → { priceVerified, annualPrice, monthlyPrice, checkedAt, source } or { priceVerified: false, error } */
export async function readCogniPricing(fetchImpl = fetch, now = new Date()) {
  try {
    const res = await fetchImpl('https://cogni.center/')
    if (!res.ok) throw new Error(`cogni.center HTTP ${res.status}`)
    const html = await res.text()
    const prices = new Set()
    for (const m of html.matchAll(/"@type"\s*:\s*"Offer"\s*,\s*"price"\s*:\s*"([\d.]+)"\s*,\s*"priceCurrency"\s*:\s*"PLN"/g)) prices.add(Number(m[1]))
    const ok = prices.has(499.99) && prices.has(59.99)
    return ok
      ? { priceVerified: true, annualPrice: 499.99, monthlyPrice: 59.99, checkedAt: now.toISOString(), source: 'cogni.center JSON-LD offers' }
      : { priceVerified: false, error: `prices on cogni.center: ${[...prices].join(', ') || 'none found'}` }
  } catch (e) {
    return { priceVerified: false, error: String(e?.message ?? e).slice(0, 200) }
  }
}

/** → the WSZTP flags the router asks for (offerVerified, bonusMonths, bonusExtraCharge, turnusDatesMatch, priceVerified, totalPrice, deposit, balance) */
export async function readWsztpOffer(fetchImpl = fetch, now = new Date()) {
  try {
    const res = await fetchImpl('https://www.wceen.com/wsztp')
    if (!res.ok) throw new Error(`wceen.com/wsztp HTTP ${res.status}`)
    const t = pageText(await res.text()).replace(/(\d{2}\.\d{2})\s*–\s*(\d{2}\.\d{2})\s*\.?\s*(2027)/g, '$1–$2.$3').replace(/\s+\./g, '.')
    const checks = {
      totalPrice: /\(3450 zł\)|3450 zł/.test(t),
      deposit: /1250 zł/.test(t),
      balance: /\(2200 zł\)|2200 zł/.test(t),
      bonus: /12 miesięcy pełnego dostępu do Cogni Pro/i.test(t),
      bonusFree: /GRATIS|bez (ŻADNYCH|żadnych) dodatkowych opłat/.test(t),
      turnusy: TURNUSY_2027.every((x) => t.includes(x.text)),
    }
    const missing = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k)
    const out = { checkedAt: now.toISOString(), source: 'www.wceen.com/wsztp', missing }
    if (checks.bonus && checks.bonusFree && checks.turnusy) Object.assign(out, { offerVerified: true, bonusMonths: 12, bonusExtraCharge: 0, turnusDatesMatch: true })
    if (checks.totalPrice && checks.deposit && checks.balance) Object.assign(out, { priceVerified: true, totalPrice: 3450, deposit: 1250, balance: 2200 })
    return out
  } catch (e) {
    return { error: String(e?.message ?? e).slice(0, 200), missing: ['page'] }
  }
}

/** Is there a turnus that has not started yet on `ymd`? (Invitations offer only future turnusy.) */
export function hasRelevantFutureTurnus(ymd) {
  return TURNUSY_2027.some((x) => x.start > ymd)
}

/** → Map(email lowercased → { verified: true, season: 2027, status: 'confirmed', turnusId: null, paid }) from orders. */
export async function readWsztpBookings({ url, serviceKey, fetchImpl = fetch }) {
  const q = `orders?select=email,amount,product_name_raw,payment_status&source=eq.wix&payment_status=ilike.paid&product_name_raw=ilike.*Szko*Treningu*Pami*2027*`
  const res = await fetchImpl(`${url}/rest/v1/${q}`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } })
  if (!res.ok) throw new Error(`orders HTTP ${res.status}`)
  const rows = await res.json()
  const map = new Map()
  for (const r of rows) {
    const email = String(r.email ?? '').trim().toLowerCase()
    if (!email) continue
    const prev = map.get(email)
    map.set(email, { verified: true, season: 2027, status: 'confirmed', turnusId: null, paid: (prev?.paid ?? 0) + (Number(r.amount) || 0) })
  }
  return map
}
