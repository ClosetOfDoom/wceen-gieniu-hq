// mailCompose.js — Stanley writes a NEW webinar mail on command ("wyślij maila z value do wszystkich … z zaproszeniem
// ostatecznym na webinar o 18"). The model writes only the CONTENT (subjects, headline, paragraphs, value points, P.S.)
// as JSON, from the hard-coded webinar facts (webinarFacts.js); the HTML for the Wix HTML editor is built here from a
// fixed, tested layout (the one of the 12:00 invitation of 2026-12-01). So the HTML is always valid, the only tag is
// {{WEBINAR_URL}}, and nothing in the mail goes beyond the facts.

import { validateSubject, renderCampaignHtml } from './webinarMail.js'

const KOZAK_IMG = 'https://static.wixstatic.com/media/7e0e84_4c11af39d88449a08616d518ff98bd45~mv2.png'

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const P = (t, extra = '') => `<p style="margin:0 0 16px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#1f2937;${extra}">${esc(t)}</p>`
const BTN = (label, bg = '#111827', fg = '#ffffff') => `<p style="margin:12px 0 4px;"><a href="{{WEBINAR_URL}}" target="_blank" style="display:inline-block;padding:14px 26px;background:${bg};color:${fg};font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;letter-spacing:.5px;text-transform:uppercase;text-decoration:none;border-radius:12px;">${esc(label)}</a></p>`

/**
 * Images the model asked for, resolved against the webinar's own library (webinarFacts.js). Unknown ids are dropped:
 * a mail never carries an image URL the model made up. At most 2, each at most once, placed after intro / value / closing.
 */
export function pickImages(webinar, requested) {
  const lib = new Map((webinar.images ?? []).map((i) => [i.id, i]))
  const seen = new Set()
  const out = []
  for (const r of Array.isArray(requested) ? requested : []) {
    const img = lib.get(String(r?.id ?? ''))
    if (!img || seen.has(img.id)) continue
    const after = ['intro', 'value', 'closing'].includes(r?.after) ? r.after : 'intro'
    seen.add(img.id); out.push({ ...img, after })
    if (out.length === 2) break
  }
  return out
}

const IMG = (img) => `<p style="margin:4px 0 20px;text-align:center;"><img src="${esc(img.url)}" alt="${esc(img.alt)}" width="544" border="0" style="display:block;width:100%;max-width:544px;height:auto;border:0;border-radius:10px;margin:0 auto;"></p>`

/** The mail HTML (Wix HTML editor) from the content. Tuesday carries the Językozak mascot header. */
export function buildMailHtml(webinar, c) {
  const images = pickImages(webinar, c.images)
  const at = (place) => images.filter((i) => i.after === place).map(IMG).join('\n')
  const header = webinar.slot === 'tuesday'
    ? `<img src="${KOZAK_IMG}" width="600" alt="Kozak z Językozaka zagląda do Twojej skrzynki" border="0" style="display:block;width:100%;max-width:600px;height:auto;border:0;">`
    : `<div style="background:#0B1E29;padding:22px 28px;"><p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;color:#F0A532;">Fundacja WCEEN · bezpłatny webinar</p></div>`
  const items = (c.valueItems ?? []).map((i) => `<p style="margin:0 0 8px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#1f2937;"><strong>${esc(i.title)}</strong> ${esc(i.text)}</p>`).join('\n')
  return `<!DOCTYPE html><html lang="pl"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(c.subject)}</title>
  <meta name="preheader" content="${esc(c.preheader)}">
</head>
<body style="margin:0;padding:0;background-color:#f3f4f6;">
<div style="max-width:600px;margin:0 auto;background:#f3f4f6;">${header}<div style="background:#ffffff;"><div style="padding:8px 28px 8px;">
<h2 style="margin:8px 0 18px;font-family:Arial,Helvetica,sans-serif;font-size:26px;line-height:1.25;font-weight:bold;color:#111827;">${esc(c.headline)}</h2>
${P('Cześć,')}
${(c.paragraphs ?? []).map((t) => P(t)).join('\n')}
${at('intro')}
<div style="margin:8px 0 24px;padding:20px 22px;background:#fff7ed;border-radius:12px;border-left:4px solid #F0A532;">
<p style="margin:0 0 6px;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:#d97706;">Bezpłatnie · ${esc(webinar.day)} ${esc(webinar.time)} · online</p>
<p style="margin:0 0 8px;font-family:Arial,Helvetica,sans-serif;font-size:20px;line-height:1.3;font-weight:bold;color:#111827;">${esc(webinar.title)}</p>
${BTN(c.ctaLabel || 'Rezerwuję bezpłatne miejsce')}
</div>
${items ? `<div style="margin:8px 0 24px;padding:20px 22px;background:#f9fafb;border-radius:12px;">
<p style="margin:0 0 10px;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:#d97706;">${esc(c.valueTitle || 'Co zabierzesz ze sobą')}</p>
${items}
</div>` : ''}
${at('value')}
${c.closing ? P(c.closing) : ''}
${at('closing')}
${BTN(c.ctaLabel2 || `Zapisuję się na ${webinar.time}`, '#F0A532', '#111827')}
${c.ps ? P(`PS ${c.ps}`, 'font-size:14px;color:#6b7280;') : ''}
<p style="margin:8px 0 24px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#1f2937;">${esc(webinar.sender)}<br><span style="color:#6b7280;">Fundacja WCEEN</span></p>
</div><div style="padding:18px 28px;background:#f9fafb;text-align:center;"><p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#9ca3af;">Dostajesz tę wiadomość, bo zapisałeś się na nasze materiały o nauce języków i pamięci.<br>Fundacja WCEEN · <a href="https://www.wceen.com/rodo" target="_blank" style="color:#9ca3af;">Polityka prywatności</a></p></div></div></div>
</body></html>`
}

const SYSTEM = (w) => [
  `You write ONE marketing e-mail in Polish for Fundacja WCEEN: an invitation to the free online webinar "${w.title}" (${w.day} ${w.time}), host ${w.host}, signed by ${w.sender}.`,
  'Use ONLY these facts, invent nothing (no numbers, results, testimonials or promises that are not here):',
  ...w.facts.map((f) => `- ${f}`),
  'Style: warm, concrete, short sentences, second person singular ("Ty"), no exclamation marks in subjects, no prices, no "zł", no "%", no emoji, no merge tags.',
  ...((w.images ?? []).length ? ['Images you may put in the mail (0-2 that fit the text, by id only; never any other image):', ...w.images.map((i) => `- ${i.id}: ${i.alt} — fits ${i.use}`)] : []),
  'Answer with JSON only, no prose: {"subjects":[3 subject lines, max 60 chars, each names the webinar or its topic],"preheader":"max 90 chars","headline":"...","paragraphs":["2-4 short paragraphs"],"valueTitle":"short label","valueItems":[{"title":"...","text":"..."} ×3-4],"closing":"one sentence","ctaLabel":"button text","ps":"one sentence","images":[{"id":"image id from the list","after":"intro|value|closing"}]}',
].join('\n')

/** Parse the model's JSON (tolerates a ```json fence). Throws on anything unusable. */
export function parseContent(text) {
  const raw = String(text ?? '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim()
  const start = raw.indexOf('{'); const end = raw.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error('the model returned no JSON')
  const c = JSON.parse(raw.slice(start, end + 1))
  if (!Array.isArray(c.subjects) || !c.headline || !Array.isArray(c.paragraphs) || !c.paragraphs.length) throw new Error('the mail content is incomplete')
  return c
}

/**
 * Write (or rewrite) a mail. instruction = Filip's words; previous = the content of the draft being edited, if any.
 * → { subjects[], preheader, html, content } with subjects that pass the subject rules, html that renders with no raw tag.
 */
export async function composeMail({ webinar, instruction, previous = null, llm }) {
  const user = previous
    ? `Rewrite this mail as asked. Request: ${instruction}\n\nCurrent content (JSON):\n${JSON.stringify(previous)}`
    : `Request from the owner: ${instruction}`
  const out = await llm(SYSTEM(webinar), user)
  const c = parseContent(out?.text)
  const subjects = c.subjects.map((s) => String(s).replace(/\s+/g, ' ').trim()).filter((s) => s && s.length <= 80 && validateSubject(s).blocked.length === 0).slice(0, 3)
  if (!subjects.length) throw new Error('none of the written subjects passed the subject rules')
  const content = { ...c, subject: subjects[0] }
  const html = buildMailHtml(webinar, content)
  const { unresolved } = renderCampaignHtml(html, webinar.url)
  if (unresolved.length) throw new Error(`raw tags left in the mail: ${unresolved.join(', ')}`)
  return { subjects, preheader: String(c.preheader ?? '').slice(0, 140), html, content }
}

/** The mail's HTML with a different subject (the <title>). */
export function withSubject(html, subject) {
  return String(html).replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(subject)}</title>`)
}
