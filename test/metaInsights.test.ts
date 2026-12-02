// Parsing of Meta Insights `actions` / `cost_per_action_type` into meta_ads_daily (netlify/shared/metaInsights.js).
import { describe, expect, it } from 'vitest'
import { actionCount, costPerAction, mapInsightRow, metaNumber, ACTION, COST_ACTION, fetchInsights, fetchRangeReach, upsertRows, INSIGHT_FIELDS } from '../netlify/shared/metaInsights.js'

// One ad-day shaped exactly like the Graph API answer (several names for the same event, as Meta really sends them).
const ROW = {
  date_start: '2026-11-29', campaign_id: 'c1', campaign_name: 'PP-22.06.2026', adset_id: 's1', adset_name: 'PP-22.06.2026', ad_id: 'a1', ad_name: 'PP-COLD-NOWE-WIDEO [22.06.2026]',
  spend: '242.19', impressions: '9133', clicks: '120', reach: '7012', cpm: '26.518121', frequency: '1.302482',
  inline_link_clicks: '81', inline_link_click_ctr: '0.886894', cost_per_inline_link_click: '2.99',
  actions: [
    { action_type: 'link_click', value: '81' },
    { action_type: 'landing_page_view', value: '37' },
    { action_type: 'omni_landing_page_view', value: '37' },
    { action_type: 'add_to_cart', value: '11' },
    { action_type: 'offsite_conversion.fb_pixel_add_to_cart', value: '11' },
    { action_type: 'initiate_checkout', value: '9' },
    { action_type: 'offsite_conversion.fb_pixel_initiate_checkout', value: '9' },
    { action_type: 'omni_initiated_checkout', value: '9' },
    { action_type: 'purchase', value: '3' },
    { action_type: 'offsite_conversion.fb_pixel_purchase', value: '3' },
    { action_type: 'omni_purchase', value: '3' },
  ],
  // As Meta really sends it (2026-12-01): costs under the SHORT names only, no offsite_conversion.fb_pixel_* entries.
  cost_per_action_type: [
    { action_type: 'landing_page_view', value: '6.545676' },
    { action_type: 'initiate_checkout', value: '26.91' },
    { action_type: 'omni_initiated_checkout', value: '26.91' },
    { action_type: 'purchase', value: '80.73' },
    { action_type: 'omni_purchase', value: '80.73' },
  ],
  action_values: [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: '357' }, { action_type: 'purchase', value: '357' }],
}

describe('actions / cost_per_action_type parsing', () => {
  it('reads exactly ONE action type per metric (Meta repeats the same event under several names)', () => {
    expect(actionCount(ROW.actions, ACTION.LANDING_PAGE_VIEW)).toBe(37)
    expect(actionCount(ROW.actions, ACTION.ADD_TO_CART)).toBe(11)
    expect(actionCount(ROW.actions, ACTION.INITIATE_CHECKOUT)).toBe(9) // not 27 (three names for 9 checkouts)
    expect(actionCount(ROW.actions, ACTION.PURCHASE)).toBe(3) // not 9
  })
  it('a missing type or a missing list is 0 events; a missing cost is null (never "free")', () => {
    expect(actionCount([{ action_type: 'link_click', value: '5' }], ACTION.PURCHASE)).toBe(0)
    expect(actionCount(undefined, ACTION.PURCHASE)).toBe(0)
    expect(costPerAction(ROW.cost_per_action_type, ACTION.ADD_TO_CART)).toBeNull()
    expect(costPerAction(ROW.cost_per_action_type, ACTION.PURCHASE)).toBeNull() // the fb_pixel name is not in this list
    expect(costPerAction(undefined, ACTION.PURCHASE)).toBeNull()
    expect(costPerAction(ROW.cost_per_action_type, COST_ACTION.INITIATE_CHECKOUT)).toBe(26.91)
    expect(costPerAction(ROW.cost_per_action_type, COST_ACTION.PURCHASE)).toBe(80.73)
  })
  it('numbers: strings to numbers, junk to null', () => {
    expect(metaNumber('1962.26')).toBe(1962.26)
    expect(metaNumber('')).toBeNull()
    expect(metaNumber(undefined)).toBeNull()
    expect(metaNumber('abc')).toBeNull()
  })
})

describe('mapInsightRow → meta_ads_daily', () => {
  it('maps one ad-day with ids, names and the whole funnel', () => {
    expect(mapInsightRow(ROW as never, 'T')).toEqual({
      date: '2026-11-29', campaign_id: 'c1', campaign_name: 'PP-22.06.2026', adset_id: 's1', adset_name: 'PP-22.06.2026', ad_id: 'a1', ad_name: 'PP-COLD-NOWE-WIDEO [22.06.2026]',
      spend: 242.19, impressions: 9133, clicks: 120, cpm: 26.518121, reach: 7012, frequency: 1.302482,
      link_clicks: 81, link_ctr: 0.886894, cost_per_link_click: 2.99,
      landing_page_views: 37, add_to_cart: 11, initiate_checkout: 9, meta_purchases: 3, meta_purchase_value: 357,
      cost_per_initiate_checkout: 26.91, cost_per_purchase: 80.73, meta_synced_at: 'T', raw_payload: ROW,
    })
  })
  it('link_clicks are inline_link_clicks (the Ads Manager "link clicks"), not the link_click action', () => {
    expect(mapInsightRow({ ...ROW, inline_link_clicks: '80' } as never).link_clicks).toBe(80)
  })
  it('a row with no actions at all: zero events, no costs, reach stays as Meta gave it', () => {
    const r = mapInsightRow({ date_start: '2026-11-29', ad_id: 'a', adset_id: 's', campaign_id: 'c', spend: '1.2', impressions: '40' } as never)
    expect(r).toMatchObject({ initiate_checkout: 0, meta_purchases: 0, landing_page_views: 0, cost_per_purchase: null, cost_per_initiate_checkout: null, reach: null, frequency: null })
  })
})

describe('requests', () => {
  const cfg = { accessToken: 'TOKEN', adAccountId: 'act_1', graphVersion: 'v21.0', supabaseUrl: 'https://sb', serviceRoleKey: 'KEY' }
  const ok = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) })
  it('daily ad-level request uses the account attribution setting, time_increment=1 and follows paging', async () => {
    const urls: string[] = []
    const f = async (u: string) => { urls.push(u); return urls.length === 1 ? ok({ data: [ROW], paging: { next: 'https://graph.facebook.com/next' } }) : ok({ data: [ROW] }) }
    const rows = await fetchInsights(cfg, { since: '2026-11-01', until: '2026-11-30' }, f as never)
    expect(rows).toHaveLength(2)
    const u = new URL(urls[0])
    expect(u.searchParams.get('level')).toBe('ad')
    expect(u.searchParams.get('time_increment')).toBe('1')
    expect(u.searchParams.get('use_account_attribution_setting')).toBe('true')
    expect(u.searchParams.get('fields')!.split(',')).toEqual([...INSIGHT_FIELDS])
    for (const f of ['cpm', 'frequency', 'inline_link_clicks', 'inline_link_click_ctr', 'cost_per_inline_link_click', 'cost_per_action_type']) expect(INSIGHT_FIELDS).toContain(f)
  })
  it('range reach: a separate request per level WITHOUT time_increment (daily reach is never summed)', async () => {
    const urls: string[] = []
    const f = async (u: string) => {
      urls.push(u)
      const level = new URL(u).searchParams.get('level')
      return ok({ data: level === 'adset' ? [{ adset_id: 's1', reach: '30000', frequency: '2.1', impressions: '63000' }] : [{ ad_id: 'a1', reach: '26156', frequency: '1.9', impressions: '49696' }] })
    }
    const r = await fetchRangeReach(cfg, '2026-11-24', '2026-11-30', f as never)
    expect(urls.every((u) => !new URL(u).searchParams.has('time_increment'))).toBe(true)
    expect(r.adsets.s1).toEqual({ reach: 30000, frequency: 2.1, impressions: 63000 })
    expect(r.ads.a1.reach).toBe(26156)
  })
  it('upsert goes on the table key (date, campaign, ad set, ad) and refuses rows without ids', async () => {
    const calls: string[] = []
    const f = async (u: string) => { calls.push(u); return { ok: true, status: 201, text: async () => '' } }
    await upsertRows(cfg, [mapInsightRow(ROW as never)], f as never)
    expect(calls[0]).toBe('https://sb/rest/v1/meta_ads_daily?on_conflict=date,campaign_id,adset_id,ad_id')
    await expect(upsertRows(cfg, [{ ...mapInsightRow(ROW as never), adset_id: null }], f as never)).rejects.toThrow(/refusing/)
  })
})
