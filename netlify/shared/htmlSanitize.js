// htmlSanitize.js — what must never reach an inbox. The Cogni package HTML carries internal comments: COGNI_AGENT_META
// and STANLEY_META (goal, audience rule, agent instructions) and notes such as "WIX: pozostaw…" / "STANLEY: zachowaj…".
// Found in a delivered test mail on 2026-12-02. They are removed in the Wix client before ANY campaign is created
// (regular slots, event templates, webinars, Stanley). Outlook conditional comments stay: <!--[if …]> … <![endif]-->,
// <!--[if !mso]><!--> and <!--<![endif]--> carry the Outlook button (VML) and must survive intact.

export function stripInternalComments(html) {
  return String(html ?? '').replace(/<!--(?!\[if|<!|>)[\s\S]*?-->(\r?\n)?/g, '')
}

/** Throws if an internal marker survived (fail closed rather than send metadata). */
export function assertNoInternalMarkers(html) {
  const m = String(html ?? '').match(/[A-Z_]+_META\b|<!--\s*(?:WIX|STANLEY):/)
  if (m) throw new Error(`HTML zawiera wewnętrzny znacznik (${m[0]}) — kampania nie została utworzona`)
  return true
}
