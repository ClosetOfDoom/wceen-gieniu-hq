// Once per TAB SESSION, not once per page load.
//
// The intro splash and the startup fanfare used to remember "already played" in module memory only, which a page reload
// wipes. The build watcher (lib/buildVersion.ts) reloads the page a moment after start when a newer build is live, and a
// pull-to-refresh on the phone reloads too — so the intro came back after Filip had skipped it and started scrolling
// (2026-12-01). sessionStorage survives those reloads and is cleared when the app/tab is opened anew.
// Without working storage it falls back to module memory (the old behaviour), never to "never play".

const memory = new Set<string>()

/** True the first time `key` is claimed in this tab session; false on every later call (reloads included). */
export function claimOncePerSession(key: string): boolean {
  if (memory.has(key)) return false
  memory.add(key)
  try {
    const k = `stanley.once.${key}`
    if (window.sessionStorage.getItem(k)) return false
    window.sessionStorage.setItem(k, String(Date.now()))
  } catch {
    /* storage blocked: module memory above still prevents a replay within this page */
  }
  return true
}
