// cogniSupplements.js — durable additions to the Cogni package (cogni-campaign/supplements.json), applied every time the
// package is loaded. The package (cogni-campaign/package.json.gz) can be re-imported at any time; this file is separate,
// so the additions survive a re-import.
//
// Rule "clone" (Filip 2026-12-02): a slot type (e.g. every Cogni "sale") has no variant for some non-Pro profiles
// (ogolny, nieaktywny), so these subscribers got nothing from an offer meant for everybody without Pro. The rule adds,
// for each such slot, a variant for the target profile built from the slot's NEUTRAL source variant (hot: method + Pro
// benefits + offer, no claim of an account, a test or a purchase). Same logical_id, sender, time, subject, CTA, price
// rules (primary priced / fallback without a verified price); only campaign_id / profile fields / utm_content change.
//   · the package already has an active variant for (logical_id, target) → the package wins, nothing is added;
//   · the source text contains a claim the target cannot carry (account, test, purchase, a product) → nothing is added and
//     the problem is reported (pkg.supplement_report.issues, shown by the readiness check);
//   · the source changed since approval (sha256) → the clone is still made and the change is reported.

import { createHash } from 'node:crypto'

/** Claims a neutral offer must not make (the target has no account / test / purchase on record). */
export const NOT_NEUTRAL = /\b(Twoje konto|masz (już )?konto|Twoim koncie|swoim koncie|zalogowa|po teście|Twój test|z testu|wynik testu|kupił|zakupił|Twój zakup|Twoja książk|Twój kurs|Twojego kursu|Językozak|turnus|uczestnik|Twój plan Pro|Twoja subskrypcj|Twój abonament)/i

const sha = (s) => createHash('sha256').update(String(s ?? '')).digest('hex')
const text = (h) => String(h ?? '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ')

function cloneVariant(src, target, name, rule) {
  const lid = src.logical_id
  const swap = (s) => String(s ?? '')
    .split(`${lid}__${src.profile_id}`).join(`${lid}__${target}`)
    .split(`${lid}_${src.profile_id}_`).join(`${lid}_${target}_`)
    .split(`"profile_id": "${src.profile_id}"`).join(`"profile_id": "${target}"`)
    .split(`"profile_name": "${src.profile_name}"`).join(`"profile_name": "${name}"`)
  const html = swap(src.html)
  const fallback_html = swap(src.fallback_html)
  return {
    ...src,
    campaign_id: `${lid}__${target}`,
    profile_id: target,
    profile_name: name,
    url: swap(src.url),
    fallback_url: swap(src.fallback_url),
    html, fallback_html,
    html_sha256: sha(html), fallback_sha256: sha(fallback_html),
    html_file: null, fallback_file: null,
    goal: rule.goal,
    audience_rule: `fresh routeContact profile equals profile_id; current SUBSCRIBED; not grant; one logical message per contact (supplement ${rule.id})`,
    supplement: { rule: rule.id, approved: rule.approved, source_campaign_id: src.campaign_id, source_html_sha256: sha(src.html), source_fallback_sha256: sha(src.fallback_html) },
  }
}

/** → the package with the additions (a new object; the input is not changed) and pkg.supplement_report. */
export function applySupplements(pkg, supplements) {
  const report = { added: [], kept_from_package: [], issues: [], changed_sources: [] }
  const messages = [...pkg.messages]
  const active = (m) => m.active !== false && m.status !== 'SUPERSEDED_DO_NOT_SEND'
  const has = new Set(messages.filter(active).map((m) => `${m.logical_id}/${m.profile_id}`))
  for (const rule of supplements?.rules ?? []) {
    if (rule.type !== 'clone') { report.issues.push(`${rule.id}: unknown rule type ${rule.type}`); continue }
    const sources = messages.filter((m) => active(m) && m.era_id === rule.era_id && m.slot === rule.slot && m.profile_id === rule.source_profile)
    if (!sources.length) report.issues.push(`${rule.id}: no ${rule.era_id}/${rule.slot} slot has a ${rule.source_profile} variant`)
    for (const src of sources) {
      const bad = [src.subject_a, src.preheader, src.fallback_subject_a, src.fallback_preheader, text(src.html), text(src.fallback_html)].join(' ').match(NOT_NEUTRAL)
      const approved = rule.approved_sources?.[src.logical_id]
      if (approved && (approved.html !== sha(src.html) || approved.fallback_html !== sha(src.fallback_html))) report.changed_sources.push(src.logical_id)
      for (const [target, name] of Object.entries(rule.targets ?? {})) {
        if (has.has(`${src.logical_id}/${target}`)) { report.kept_from_package.push(`${src.logical_id}/${target}`); continue }
        if (bad) { report.issues.push(`${src.logical_id}/${target}: not added — the ${rule.source_profile} text is not neutral ("${bad[0]}")`); continue }
        messages.push(cloneVariant(src, target, name, rule))
        has.add(`${src.logical_id}/${target}`)
        report.added.push(`${src.logical_id}/${target}`)
      }
    }
  }
  return { ...pkg, messages, supplement_report: report }
}
