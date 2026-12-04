// productAliases.js — the ONE place that knows how a product is spelled when it reaches Stanley by voice or text.
//
// "Cogni" arrives as "cognate" (speech-to-text, 2026-12-04: "…promotion of our application cognate"), "Cogniś" (the
// sender), "kogni", "cogni.center". A regex copied into each route misses the next spelling, so routes ask here.
// Add a spelling by adding it to COGNI below — nowhere else.

import { norm } from './publisherIntent.js'

const COGNI = [
  /\bcogn(?:i(?!tiv|tion)|ate|ee|ie|y\b)\w*/, // cogni, cognis (Cogniś), cognate, cognee, cognie, cogny — not "cognitive"
  /\bkogni\w*/, // kogni, kognis (Polish spelling)
  /cogni\.center/,
]

/** Does the text talk about the Cogni app (any known spelling)? */
export function mentionsCogni(text) {
  const q = norm(text)
  return COGNI.some((re) => re.test(q))
}
