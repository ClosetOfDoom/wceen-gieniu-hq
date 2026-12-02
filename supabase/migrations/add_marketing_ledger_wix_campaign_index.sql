-- marketing_ledger: lookups by Wix campaign (marketingHistory.js: is this campaign already recorded?). Applied 2026-12-02.
create index if not exists marketing_ledger_wix_campaign on public.marketing_ledger (wix_campaign_id);
