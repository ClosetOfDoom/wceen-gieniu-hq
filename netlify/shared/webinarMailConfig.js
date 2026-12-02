// webinarMailConfig.js — the ONE place with the settings of the automatic webinar mails.
//
// Tuesday = language webinar, Thursday = memory webinar, both at 18:00 Europe/Warsaw.
// The function wakes at 06:00 Warsaw time, builds a Wix campaign from the next unsent template
// of the slot and (only when AUTO is ON and PAUZA is OFF) publishes it with sendAt 07:00.
// AUTO / PAUZA live in Netlify Blobs (toggled in the app), not here.

export const WEBINAR_MAIL_CONFIG = Object.freeze({
  timezone: 'Europe/Warsaw',
  /** Local hour at which the run is allowed to proceed (the cron fires at two UTC hours, see CRON). */
  wakeHour: 6,
  /** Local time of the scheduled send. Wix needs sendAt to be at least 30 minutes ahead. */
  sendAtLocal: '07:00',
  minLeadMinutes: 30,
  /** Warning in the app when the queue of ready templates has this many or fewer. */
  lowQueueThreshold: 3,
  /** Local dates (Europe/Warsaw) on which nothing is sent. */
  skipDates: Object.freeze(['2026-12-24', '2026-12-31']),
  /** Placeholder for the registration link inside the templates. */
  placeholder: '{{WEBINAR_URL}}',
  /**
   * PRODUCTION RECIPIENTS — the ONE place. Only e-mail subscribers: the Wix contacts whose PRIMARY e-mail has
   * subscriptionStatus SUBSCRIBED (what the Wix panel counts as e-mail subscribers: 5854 on 2026-11-24) AND whose
   * deliverabilityStatus is VALID (P0 2026-11-24: 346 of 6952 bounced on 24.11; of the 5854 SUBSCRIBED: VALID 2976, INACTIVE 2629,
   * BOUNCED 210, NOT_SET 33, SPAM_COMPLAINT 5 → only the 2976 VALID ones). No topic split.
   * Wix has no system label and no segment with exactly these contacts (checked 2026-11-24: no SYSTEM labels via API, the
   * 13 segments in use all mix in NOT_SET / UNSUBSCRIBED), so before every publish the run asks Wix Contacts
   * (POST /contacts/v4/contacts/query, filter below) for the IDs and publishes with contactIds = exactly those IDs.
   * Wix accepted a 6440-ID contactIds publish on 2026-11-24 (test campaign 19de7f6c, only the test contact real).
   * Until 2026-11-24 production went to the label "contacts-all" (~6950 recipients incl. NOT_SET): now rejected by
   * assertProductionAudience, as is any label, segment or contact list that the subscriber query did not produce.
   * Filip 2026-12-02: webinars go to as many addresses as possible. Wix is asked for every SUBSCRIBED contact and the
   * shared filter (marketingAudience.js, MARKETING_POLICY) keeps VALID, INACTIVE and NOT_SET; BOUNCED, SPAM_COMPLAINT and
   * a second contact on the same address are dropped. Until 2026-12-02 only VALID (~2550) got the webinar mails.
   */
  audience: Object.freeze({
    selection: 'subskrybenci-email',
    name: 'Subskrybenci e-mail (SUBSCRIBED, bez odbić i spamu)',
    contactsFilter: Object.freeze({ 'primaryEmail.subscriptionStatus': 'SUBSCRIBED' }),
  }),
  /**
   * BEZPIECZNIK ODBIORCY: a production publish needs 0 < recipients ≤ recipientsMaxGrowth × the last recorded subscriber
   * count (store "recipients", written after every production publish). recipientsBaseline wins over a store entry older
   * than its `at`, so a deliberate change of the audience resets the fuse once (2026-12-02: VALID only, 2529 → the whole
   * subscribed base, 5585 counted live that day).
   */
  recipientsMaxGrowth: 1.1,
  recipientsBaseline: Object.freeze({ count: 5585, at: '2026-12-02T18:00:00Z' }),
  /**
   * "Wyślij test" = the SAME Create + Publish as production, but to exactly ONE Wix contact.
   * testContactId is the existing Wix contact whose PRIMARY e-mail is testRecipient (checked 2026-11-20: SUBSCRIBED,
   * deliverability VALID; Wix sends a contactIds publish to the primary e-mail). Until 2026-11-20 the test contact was
   * fundacja@wceen.com (b2ccc71f-…).
   * Any other audience (a label such as contacts-all, a segment, more contacts) is rejected by assertTestAudience.
   */
  testRecipient: 'fundacjawceen@gmail.com',
  testContactId: 'df6fa121-fe39-426b-bc1b-fc8734bd0812',
  /**
   * A test is scheduled this many minutes ahead (Wix minimum for sendAt is 30). It cannot be immediate: Wix answers
   * HTTP 403 to a publish without sendAt (tried live 2026-11-19, see docs/webinar-mails.md, Blokady).
   */
  testLeadMinutes: 31,
  /**
   * Two UTC hours, so that 06:00 Warsaw is hit in winter (CET = UTC+1 → 05:00 UTC) and in summer
   * (CEST = UTC+2 → 04:00 UTC). On Tue/Thu the run at the wrong hour exits straight away.
   */
  cron: '0 4,5 * * 2,4',
  /**
   * When AUTO was last switched, for a state written before autoChangedAt existed (T2): the deploy of that fix.
   * MAILE_NIE_ODPALILY only counts days whose 06:00 run came AFTER AUTO was on (state.autoChangedAt ?? this).
   */
  autoChangedAtFallback: '2026-11-19T23:01:00.000Z',
  /**
   * Sender NAME per slot (fromName of the slot below). Before every publish (production and test) createAndPublish sets it
   * with PATCH /email-marketing/v1/sender-details and confirms it by a read. Only the name changes: the sender address is
   * re-sent exactly as Wix reports it (Wix requires the field), never a different one (that would need verification).
   * Between sends Wix keeps whatever the last publish set; restingFromName is what is left after manual tests.
   */
  restingFromName: 'Marek Szurawski',
  slots: Object.freeze({
    tuesday: Object.freeze({
      label: 'Webinar językowy (wtorek)',
      weekday: 2,
      webinarTime: '18:00',
      dir: 'webinar-mails/tuesday',
      /** Sender name of the Tuesday mails (the address stays the same). */
      fromName: 'Filip Dąbrowski',
      /** Filip's rule (2026-12-01): registration for the language webinar is linked ONLY to the landing page, everywhere. */
      variants: Object.freeze({
        landing: 'https://www.wceen.com/webinar-jezyk-w-17h',
      }),
      /** Fragments that identify a mail of this slot (used by the "no send today" safeguard). */
      markers: Object.freeze(['nauka-jezykow-w-xxi-wieku', 'webinar-jezyk-w-17h']),
      /**
       * Templates written for the OLD language webinar (about 45 min, Językozak AI live, the Greek "krevati" scene). The page
       * wceen.com/webinar-jezyk-w-17h now promises 40 min, three memory methods, a 9-word test and the handouts, so these are
       * never queued. 05-08 follow the page. Retired files stay in the repo (they were sent before).
       */
      retired: Object.freeze([
        '01-2026-10-20-1000-slow-17-godzin-zero-wkuwania.html',
        '02-2026-11-03-dzis-o-18-00-zablokuj-sobie-ten-wieczor.html',
        '03-2026-11-10-krewetka-w-twoim-lozku.html',
        '04-2026-11-17-dzis-18-00.html',
        // 05: subject not about the webinar (Filip 2026-12-01). 05a: sent by hand on 2026-12-01 12:00 (Wix campaign 5cc61601-5de0-467a-bdc4-0c1ecf8fe071).
        '05-2026-12-01-recepcja-hotelu.html',
        '05a-2026-12-01-zaproszenie-jezyk-w-17-godzin.html',
      ]),
    }),
    thursday: Object.freeze({
      label: 'Webinar pamięciowy (czwartek)',
      weekday: 4,
      webinarTime: '18:00',
      dir: 'webinar-mails/thursday',
      /** Sender name of the Thursday mails (the address stays the same). */
      fromName: 'Marek Szurawski',
      /** Filip's rule (2026-12-01): registration for the memory webinar is linked ONLY to the landing page, everywhere. */
      variants: Object.freeze({
        landing: 'https://www.wceen.com/darmowy-webinar',
      }),
      markers: Object.freeze(['pamiec-czwartek', 'darmowy-webinar']),
    }),
  }),
})
