export type SlotName = 'tuesday' | 'thursday'

export interface SlotConfig {
  readonly label: string
  readonly weekday: number
  readonly webinarTime: string
  readonly dir: string
  readonly fromName: string
  readonly variants: Readonly<Record<string, string>>
  readonly markers: readonly string[]
  readonly retired?: readonly string[]
}

export interface WebinarMailConfig {
  readonly timezone: string
  readonly wakeHour: number
  readonly sendAtLocal: string
  readonly minLeadMinutes: number
  readonly lowQueueThreshold: number
  readonly skipDates: readonly string[]
  readonly placeholder: string
  readonly audience: { readonly selection: string; readonly name: string; readonly contactsFilter: Readonly<Record<string, string>> }
  readonly recipientsMaxGrowth: number
  readonly recipientsBaseline: { readonly count: number; readonly at: string }
  readonly testRecipient: string
  readonly testContactId: string
  readonly testLeadMinutes: number
  readonly cron: string
  readonly autoChangedAtFallback: string
  readonly restingFromName: string
  readonly slots: Readonly<Record<SlotName, SlotConfig>>
}

export const WEBINAR_MAIL_CONFIG: WebinarMailConfig
