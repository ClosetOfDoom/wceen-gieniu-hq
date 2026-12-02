export const HISTORY_STREAMS: Readonly<{ webinar: 'webinar'; other: 'wix_other' }>
export const KNOWN_WEBINAR_CAMPAIGNS: readonly string[]
export const LIMIT_STREAMS: ReadonlySet<string>
export function syncWixHistory(args: {
  wix: { listPublishedCampaigns(a: { since: string }): Promise<Array<{ campaignId: string; emailSubject?: string; distributionStatus?: string | null; dateScheduled?: string | null; datePublished?: string | null }>>; campaignRecipients(id: string): Promise<string[]> }
  ledger: { hasWixCampaign(id: string): Promise<boolean>; reserve(rows: Array<Record<string, unknown>>): Promise<string[]> }
  since: string; webinarCampaignIds?: string[]; testContactId?: string | null; now?: Date
}): Promise<{ recorded: Array<{ id: string; stream: string; rows: number; subject?: string }>; skipped: Array<{ id: string; reason: string }> }>
