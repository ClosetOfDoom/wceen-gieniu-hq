// cogniConfig.js — the DURABLE rules of the Cogni campaign (2026-12-03 … 2027-06-30). They override the package
// (cogni-campaign/package.json.gz), so re-importing the package can never bring back its older limits.
//
// Filip 2026-12-02 (answer to the Cogni / webinar collision):
//   · two streams: the webinar mails (Tue / Thu 07:00, their own audience rules) stay as they are; the Cogni slots stay;
//   · Cogni on Mondays and Wednesdays moves from 19:15 to 19:00 (exactly 12 h before the Tue / Thu 07:00 webinar mail);
//     Friday 19:15, Sunday 10:00 and the one-off start on 3 December 19:15 stay;
//   · instead of the package's "24 h apart, max 4 in 7 days" for everything: at least 12 h between any two marketing
//     mails, at most 6 marketing mails in 7 consecutive local dates (Europe/Warsaw), of which up to 4 regular Cogni
//     and up to 2 webinar mails; until 21 February the package's sparser Cogni rhythm stays, 4 Cogni a week from 22 Feb;
//   · event mails REPLACE a matching slot instead of adding a seventh mail;
//   · unsubscribes, delivery blocks, history and dedup stay shared — separate streams change the schedule only.

import { MARKETING_POLICY } from './marketingAudience.js'

export const COGNI_CONFIG = Object.freeze({
  /** Master switch of the automatic sends (the env COGNI_PAUSE=1 pauses without a deploy). */
  enabled: true,
  packageFile: 'cogni-campaign/package.json.gz',
  /** Durable additions applied on every load (cogniSupplements.js); survive a package re-import. */
  supplementsFile: 'cogni-campaign/supplements.json',
  stream: 'cogni',
  timezone: 'Europe/Warsaw',
  /** Local weekday → { from, to }: a slot at `from` on that weekday goes out at `to` (same date, same offset). */
  timeRemap: Object.freeze({
    Mon: Object.freeze({ from: '19:15', to: '19:00' }),
    Wed: Object.freeze({ from: '19:15', to: '19:00' }),
  }),
  /**
   * Frequency limits: OFF (Filip 2026-12-02, correction): the agreed schedule, Wix's own limits, the sender lock and the
   * dedup (one logical message per contact) are what holds a send. The values stay for a later decision only.
   */
  limits: Object.freeze({
    enforce: false,
    minGapHours: 12,
    maxPerSevenLocalDates: 6,
    maxCogniPerSevenLocalDates: 4,
    maxWebinarPerSevenLocalDates: 2,
  }),
  /** Publish window before the effective send time (Wix needs sendAt ≥ 30 min ahead). */
  publishWindowMinutes: Object.freeze({ earliest: 60, latest: 32 }),
  /**
   * Audience (Filip 2026-12-02, correction): every SUBSCRIBED contact whose address has no delivery block. INACTIVE
   * (Wix: no opens in the last 5 campaigns) and NOT_SET (never mailed) stay in; BOUNCED and SPAM_COMPLAINT are out;
   * unsubscribed / no confirmed subscription are out (marketingAudience.js). Statuses are never changed.
   */
  audience: MARKETING_POLICY,
  /** Live offer checks. Nothing is set true without a fresh read; unset → the router picks the complete fallback. */
  live: Object.freeze({}),
})

/** Effective send time of a package message (ISO with offset): Mon / Wed 19:15 → 19:00. */
export function effectiveSendAt(sendAt, config = COGNI_CONFIG) {
  const wd = new Intl.DateTimeFormat('en-GB', { timeZone: config.timezone, weekday: 'short' }).format(new Date(sendAt))
  const rule = config.timeRemap[wd]
  if (!rule) return sendAt
  const re = new RegExp(`T${rule.from}:00([+-]\\d{2}:\\d{2}|Z)$`)
  return re.test(sendAt) ? sendAt.replace(re, `T${rule.to}:00$1`) : sendAt
}
