export interface MetaConfig { accessToken: string; adAccountId: string; graphVersion: string; supabaseUrl: string | null; serviceRoleKey: string | null }
export interface MetaAction { action_type: string; value: string }
export interface MetaInsightRow {
  date_start: string; campaign_id?: string; campaign_name?: string; adset_id?: string; adset_name?: string; ad_id?: string; ad_name?: string
  spend?: string; impressions?: string; clicks?: string; reach?: string; cpm?: string; frequency?: string
  inline_link_clicks?: string; inline_link_click_ctr?: string; cost_per_inline_link_click?: string
  actions?: MetaAction[]; cost_per_action_type?: MetaAction[]; action_values?: MetaAction[]
}
export interface MetaAdsDailyRow {
  date: string; campaign_id: string | null; campaign_name: string | null; adset_id: string | null; adset_name: string | null; ad_id: string | null; ad_name: string | null
  spend: number; impressions: number; clicks: number; cpm: number | null; reach: number | null; frequency: number | null
  link_clicks: number; link_ctr: number | null; cost_per_link_click: number | null
  landing_page_views: number; add_to_cart: number; initiate_checkout: number; meta_purchases: number; meta_purchase_value: number
  cost_per_initiate_checkout: number | null; cost_per_purchase: number | null; meta_synced_at: string; raw_payload: MetaInsightRow
}
export interface RangeReach { reach: number | null; frequency: number | null; impressions: number | null }
type FetchLike = (url: string, init?: unknown) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>
export const DEFAULT_GRAPH_VERSION: string
export const ACTION: Readonly<{ LANDING_PAGE_VIEW: string; ADD_TO_CART: string; INITIATE_CHECKOUT: string; PURCHASE: string }>
export const COST_ACTION: Readonly<{ INITIATE_CHECKOUT: string; PURCHASE: string }>
export const INSIGHT_FIELDS: readonly string[]
export const CONFLICT_TARGET: string
export function loadMetaConfig(env: Record<string, string | undefined>): MetaConfig
export function metaNumber(v: unknown): number | null
export function actionCount(actions: MetaAction[] | undefined | null, type: string): number
export function costPerAction(costs: MetaAction[] | undefined | null, type: string): number | null
export function mapInsightRow(r: MetaInsightRow, syncedAt?: string): MetaAdsDailyRow
export function fetchInsights(cfg: MetaConfig, opts: { since: string; until: string; level?: string; daily?: boolean; fields?: readonly string[] }, fetchImpl?: FetchLike): Promise<MetaInsightRow[]>
export function fetchRangeReach(cfg: MetaConfig, since: string, until: string, fetchImpl?: FetchLike): Promise<{ adsets: Record<string, RangeReach>; ads: Record<string, RangeReach> }>
export function upsertRows(cfg: MetaConfig, rows: MetaAdsDailyRow[], fetchImpl?: FetchLike): Promise<number>
export function ingestRange(cfg: MetaConfig, since: string, until: string, fetchImpl?: FetchLike): Promise<{ since: string; until: string; fetched: number; written: number }>
