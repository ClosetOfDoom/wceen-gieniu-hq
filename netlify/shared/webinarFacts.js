// webinarFacts.js — THE two webinars, hard-coded (Filip 2026-12-01: "hard coded ma mieć info że webinary są 2 … i na tym
// się ma skupić"). Stanley's prompt, the mail composer and the send flow all read this one file. Facts only from the
// two landing pages (read 2026-12-01); nothing here may be invented in a mail.

import { WEBINAR_MAIL_CONFIG } from './webinarMailConfig.js'

export const WEBINARS = Object.freeze({
  tuesday: Object.freeze({
    slot: 'tuesday',
    day: 'wtorek',
    dayEn: 'Tuesday',
    time: '18:00',
    topic: 'language',
    title: 'Język w 17 godzin',
    url: WEBINAR_MAIL_CONFIG.slots.tuesday.variants.landing,
    host: 'Filip Dąbrowski',
    sender: WEBINAR_MAIL_CONFIG.slots.tuesday.fromName,
    brand: 'Językozak',
    /** Wix media Filip gave for the language-webinar mails (2026-12-01). Resized by the Wix image URL: photos as JPG,
     *  transparent art as PNG (a JPG would turn its transparency black). The mail header (Kozak peeking) is in mailCompose.js. */
    images: Object.freeze([
      Object.freeze({ id: 'host', alt: 'Filip Dąbrowski, prowadzący (zdjęcie)', url: 'https://static.wixstatic.com/media/7e0e84_7cf3945136f8450f836e637e5c6740c6~mv2.png/v1/fit/w_800,h_800,q_80,enc_jpg/filip-dabrowski.jpg', use: 'przy przedstawieniu prowadzącego albo podpisie' }),
      Object.freeze({ id: 'bonuses', alt: 'makieta bonusów z webinaru: karta pracy, checklista, planer, zakładki', url: 'https://static.wixstatic.com/media/7e0e84_eed6593022474eb6bf525082a4db8faf~mv2.png/v1/fit/w_800,h_800,q_85/7e0e84_eed6593022474eb6bf525082a4db8faf~mv2.png', use: 'przy materiałach / bonusach' }),
      Object.freeze({ id: 'bookmarks', alt: 'Kozak ze zdziwioną miną wśród zakładek językowych (hiszpańskie słowa z obrazkami)', url: 'https://static.wixstatic.com/media/7e0e84_a5b255ae3223490e967a96861acbdced~mv2.png/v1/fit/w_600,h_600,q_85/7e0e84_a5b255ae3223490e967a96861acbdced~mv2.png', use: 'przy metodzie zakładek językowych / słowach obrazami' }),
      Object.freeze({ id: 'thinking', alt: 'Kozak zastanawiający się', url: 'https://static.wixstatic.com/media/7e0e84_e98920b1cff54012b8aa4840dd837541~mv2.png/v1/fit/w_600,h_600,q_85/7e0e84_e98920b1cff54012b8aa4840dd837541~mv2.png', use: 'przy pytaniu do czytelnika / „znasz to?”' }),
      Object.freeze({ id: 'valetudinarian', alt: 'scena: walet bandażuje udo Mariana (próbka metody valetudinarian = hipochondryk)', url: 'https://static.wixstatic.com/media/7e0e84_a8da1ceb0ac14a9f8d20900280eabc3c~mv2.jpg/v1/fit/w_1000,h_1000,q_80,enc_jpg/valetudinarian.jpg', use: 'przy próbce metody słów zastępczych' }),
      Object.freeze({ id: 'worksheet', alt: 'pierwsza strona karty pracy z webinaru', url: 'https://static.wixstatic.com/media/7e0e84_8a98eda7d85c4a2495948e2d0e715c05~mv2.png/v1/fit/w_800,h_800,q_85/7e0e84_8a98eda7d85c4a2495948e2d0e715c05~mv2.png', use: 'przy karcie pracy na start' }),
    ]),
    facts: [
      'bezpłatne szkolenie online, wtorek 18:00, około 40 minut, prowadzi Filip Dąbrowski (Fundacja WCEEN, @jezykozak)',
      'trzy metody pamięciowe, które zamieniają obce słowa w obrazy: słowa zastępcze, łańcuchowa metoda skojarzeń, zakładki językowe',
      '1000 słów w 1000 minut: skąd się bierze 17 godzin',
      'całe zdania, nie tylko słówka: łańcuch skojarzeń utrwala szkielet zdania',
      'plan, który działa od jutra: pięć zasad pamięci, dwa zwyczaje poliglotów, plan na pierwsze 10 słów z kartką i długopisem',
      'w trakcie: dziewięć słów po hiszpańsku, arabsku i japońsku, a kilkanaście minut później test, ile zostało w głowie',
      'na start karta pracy (2 strony A4); dla tych, którzy zostaną do końca: checklista „Codzienne nawyki poligloty”, planer nauki na 7 dni, 10 zakładek językowych z AI i mnemotechnikami, certyfikat „Language Tutor Prompt Engineer”',
      'dla zaczynających od zera i wracających po latach; działa w każdym języku',
      'pod koniec prowadzący przedstawi płatny pakiet do dalszej nauki; metody, test i plan są za darmo',
      'próbka metody: valetudinarian = hipochondryk → walet + udo + Marian („Walet bandażuje udo Mariana…”)',
    ],
  }),
  thursday: Object.freeze({
    slot: 'thursday',
    day: 'czwartek',
    dayEn: 'Thursday',
    time: '18:00',
    topic: 'memory',
    title: 'Jak raz na zawsze uporać się z problemem „słabej pamięci”',
    url: WEBINAR_MAIL_CONFIG.slots.thursday.variants.landing,
    host: 'Marek Szurawski',
    sender: WEBINAR_MAIL_CONFIG.slots.thursday.fromName,
    brand: 'Fundacja WCEEN',
    images: Object.freeze([]),
    facts: [
      'bezpłatny webinar online, czwartek 18:00, prowadzi Marek Szurawski, współzałożyciel Fundacji WCEEN',
      'trzy niezawodne techniki pamięciowe; jeden prosty schemat zapamiętywania, który działa w dowolnej dziedzinie',
      'anatomia pamięci: główne mechanizmy, prawa i zasady jej działania, czego się wystrzegać, a co kultywować',
      'wyobraźnia w uczeniu się: dlaczego jest tak skuteczna i prawie nieużywana',
      'koncentracja: jak uporać się z „pamięcią złotej rybki” i „mgłą pocovidową”',
      'synergia obu półkul mózgu w uczeniu się; kanały sensoryczne i indywidualne wzorce myślenia',
      'Marek Szurawski od 1988 roku prowadzi trening pamięci: ponad 50 000 szkoleń, kursów i seminariów dla ponad 500 000 słuchaczy',
      'bonusy przy zapisie: materiał „Co nas motywuje” (profil motywacyjny Reissa) i test indywidualnych wzorców myślenia (dominujący kanał sensoryczny)',
      'metody stosowane od biologii i chemii po języki (angielski, włoski, chiński, arabski, japoński) i informatykę; od ósmoklasisty po doktora filozofii',
    ],
  }),
})

/** Which webinar a message means: named in it, else today's if today is a webinar day before 18:00, else the next one. */
export function webinarForMessage(norm, now = new Date()) {
  const q = norm
  if (/\b(jezyk\w*|language|wtor\w*|tuesday|17 godzin|jezykozak\w*)\b/.test(q)) return WEBINARS.tuesday
  if (/\b(pamie\w*|memory|czwart\w*|thursday|szurawsk\w*)\b/.test(q)) return WEBINARS.thursday
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', weekday: 'short', hour: '2-digit', hour12: false }).formatToParts(now)
  const wd = parts.find((p) => p.type === 'weekday')?.value
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24
  const order = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const d = order.indexOf(wd)
  if (d === 2 && hour < 18) return WEBINARS.tuesday
  if (d === 4 && hour < 18) return WEBINARS.thursday
  // the next one: Tue after Thu 18:00 … Mon, Thu after Tue 18:00 … Wed
  return d === 2 || d === 3 ? WEBINARS.thursday : WEBINARS.tuesday
}

/** The block for Stanley's system prompt. */
export function webinarsPromptBlock() {
  const w = (x) => `• ${x.dayEn} ${x.time} — ${x.topic} webinar "${x.title}", host ${x.host}, mails sent as "${x.sender}", registration ONLY at ${x.url}`
  return [
    '━━━ THE TWO WEBINARS — the core of the business, focus on them ━━━',
    w(WEBINARS.tuesday),
    w(WEBINARS.thursday),
    'Both are free and online. Every mail, reminder or answer about a webinar uses these facts and this link, nothing else.',
    'When Lifidi asks to SEND a mail ("wyślij maila …"), you do it: Stanley prepares the mail with a preview and sends it after his yes.',
  ].join('\n')
}
