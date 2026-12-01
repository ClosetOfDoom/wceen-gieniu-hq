-- Migration: meta_ads_daily gains the Meta pixel funnel per ad-day
-- Raised and APPLIED 2026-12-01 (through the Supabase connector), together with 20261003_meta_reach_initiate_checkout.sql,
-- which had never been applied (reach and initiate_checkout did not exist, so every rule needing them refused).
--
-- Written by the Meta Insights ingest (netlify/shared/metaInsights.js): level=ad, time_increment=1, the account's own
-- attribution setting (use_account_attribution_setting=true, the same as Ads Manager), day in the account time zone.
--
-- Every count here is META'S OWN PIXEL COUNT: no UTM, never joinable to a Wix order, never a denominator of a CPA or ROAS
-- measured against Wix. NULL = not collected for that row (never read as 0).
--   link_clicks (existing column) = inline_link_clicks from now on.
--   reach / frequency are per ad-day and NOT additive across days: range reach is asked from Meta separately.

ALTER TABLE public.meta_ads_daily
  ADD COLUMN IF NOT EXISTS frequency numeric,
  ADD COLUMN IF NOT EXISTS link_ctr numeric,
  ADD COLUMN IF NOT EXISTS cost_per_link_click numeric,
  ADD COLUMN IF NOT EXISTS landing_page_views integer,
  ADD COLUMN IF NOT EXISTS add_to_cart integer,
  ADD COLUMN IF NOT EXISTS cost_per_initiate_checkout numeric,
  ADD COLUMN IF NOT EXISTS cost_per_purchase numeric,
  ADD COLUMN IF NOT EXISTS meta_synced_at timestamptz;

COMMENT ON COLUMN public.meta_ads_daily.frequency IS 'Meta frequency of this ad on this day (impressions / reach of the day). Not additive.';
COMMENT ON COLUMN public.meta_ads_daily.link_ctr IS 'Meta inline_link_click_ctr (%) of this ad-day.';
COMMENT ON COLUMN public.meta_ads_daily.cost_per_link_click IS 'Meta cost_per_inline_link_click (PLN) of this ad-day.';
COMMENT ON COLUMN public.meta_ads_daily.landing_page_views IS 'Meta action landing_page_view (pixel). Not a Wix figure.';
COMMENT ON COLUMN public.meta_ads_daily.add_to_cart IS 'Meta action offsite_conversion.fb_pixel_add_to_cart (pixel). Not a Wix figure.';
COMMENT ON COLUMN public.meta_ads_daily.cost_per_initiate_checkout IS 'Meta cost_per_action_type offsite_conversion.fb_pixel_initiate_checkout (PLN).';
COMMENT ON COLUMN public.meta_ads_daily.cost_per_purchase IS 'Meta cost_per_action_type offsite_conversion.fb_pixel_purchase (PLN). Never the Wix CPA.';
COMMENT ON COLUMN public.meta_ads_daily.meta_synced_at IS 'When the Meta Insights ingest last wrote this row (the Make scenario does not set it).';

DO $reg$
BEGIN
  IF to_regclass('public.applied_migrations') IS NOT NULL THEN
    INSERT INTO public.applied_migrations (filename)
      VALUES ('20261201_meta_funnel_columns.sql')
      ON CONFLICT (filename) DO NOTHING;
  END IF;
END
$reg$;
