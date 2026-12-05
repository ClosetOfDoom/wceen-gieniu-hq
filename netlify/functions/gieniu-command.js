// GIENIU Command Gateway — EN-only intent routing + LLM fallback.
//
// POST /.netlify/functions/gieniu-command
// Body: { message, context }
// Returns: { answerText, speechText, intent, confidence, dataSourcesUsed, warnings, llmUsed, llmProvider }

// Funding radar snapshot (copied from dashboard.html). Only Stanley's answers use it: the FUNDING tab was removed.
import { withStanleyAuth, TOKEN_HEADER } from '../shared/auth.js'
import { FUNDING_RADAR } from '../shared/funding.js'
import { readTable } from '../shared/supabaseRead.js'
import { adScopeOf, excludedSpendSentence } from '../shared/adSpend.js'
import { fetchOrdersInRange } from '../shared/productCatalog.js'
import { businessDay, businessToday, businessDaysAgo, businessWeekStart } from '../shared/businessDay.js'
import { isFinanceQuestion } from '../shared/financeIntent.js'
import { isMailQueueQuestion, answerMailQueue } from '../shared/mailQueueAnswer.js'
import { answerSubjectChange } from '../shared/mailSubjectChange.js'
import { answerSend, isSendCommand } from '../shared/mailSend.js'
import { isCampaignResultsQuestion, isCogniCampaignQuestion, isLanguageAppCampaignQuestion } from '../shared/campaignReport.js'
import { loadCogniPackage, upcomingCogniSlots } from '../shared/cogniCampaign.js'
import { APP, APP_QUESTION, mentionsCogni, isAmbiguousAppQuestion, pendingAppAnswer } from '../shared/productAliases.js'
import { webinarsPromptBlock } from '../shared/webinarFacts.js'
import { loadTemplates } from '../shared/webinarMailTemplates.js'
import { WEBINAR_MAIL_CONFIG } from '../shared/webinarMailConfig.js'
import { callLlm } from '../shared/stanleyLlm.js'
import { createWixClient } from '../shared/webinarMailWix.js'
import { answerFinance } from '../shared/financeStanley.js'
import { loadKnowledge, knowledgeContext } from '../shared/stanleyKnowledge.js'
import { callOpenAI as sharedCallOpenAI, callAnthropic as sharedCallAnthropic } from '../shared/stanleyLlm.js'
import { answerPublisher, publisherTurn } from '../shared/publisherStanley.js'
import { formatHistory, sanitizeHistory } from '../shared/chatHistory.js'

// Attendance and registration collection stopped here. Anything about who was
// in the room is history, not a current figure.
const ATTENDANCE_CUTOFF = '2026-08-14'

// ── Intent detection (mirrors src/brain/intentRouter.ts) ─────────────────────

function normalizeQuery(s) {
  return s
    .toLowerCase()
    .replace(/ą/g, 'a').replace(/ć/g, 'c').replace(/ę/g, 'e')
    .replace(/ł/g, 'l').replace(/ń/g, 'n').replace(/ó/g, 'o')
    .replace(/ś/g, 's').replace(/ź/g, 'z').replace(/ż/g, 'z')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const INTENT_DEFS = [
  {
    intent: 'profit_today',
    phrases: [
      'profit today', 'how much profit', 'net profit today', 'earned today',
      'profit after ads', 'margin today', 'how much did we earn',
      'estimated profit',
    ],
  },
  {
    intent: 'revenue_today',
    phrases: [
      'revenue today', 'how are we doing today', 'how are we doing',
      'what are sales', 'sales today', 'how much did we make',
      'today revenue', 'how much today', 'total revenue',
    ],
  },
  {
    intent: 'orders_freshness',
    phrases: [
      'are orders updating', 'orders updating', 'orders fresh', 'orders stale',
      'wix updating', 'are orders fresh',
      'orders sync', 'are wix orders updating',
    ],
  },
  {
    intent: 'meta_freshness',
    phrases: [
      'is meta updating', 'meta fresh', 'meta stale', 'meta data updating',
      'facebook updating', 'ads updating',
    ],
  },
  {
    intent: 'campaigns_today',
    phrases: [
      'why are campaigns not showing', 'campaigns not showing', 'campaign performance',
      'which campaigns', 'best campaign', 'top campaign', 'show me campaigns',
      'campaign data', 'what campaigns',
      'which creative', 'which ad', 'creative breakdown', 'per ad', 'per creative',
      'ad performance', 'which ad is burning', 'which creative is best',
      'which creative is worst', 'ad breakdown', 'creative data',
    ],
  },
  // Buyer questions must reach the PRODUCT SALES block (orders), not the webinar
  // funnel. "who bought the JSU course" used to match the bare 'jsu' phrase below
  // and get answered — badly — from funnel data that no longer exists. These
  // phrases are longer, so they outscore it. There is deliberately NO
  // deterministic builder for this intent: the LLM answers from the orders block.
  {
    intent: 'product_sales',
    phrases: [
      'who bought', 'who purchased', 'kto kupil', 'kto kupowal',
      'lista kupujacych', 'buyers', 'buyer list',
      'jsu sales', 'jzk sales', 'jezykozak sales', 'course sales',
      'sprzedaz jsu', 'sprzedaz kursu', 'sprzedaz jezykozaka', 'sprzedaz produktow',
      'sold this month', 'sold this week', 'sales this month', 'sales this week',
    ],
  },
  {
    intent: 'jsu_funnel',
    phrases: [
      'why did jsu not sell', 'why jsu not selling',
      'jsu funnel', 'webinar jsu', 'jsu webinar', 'funnel jsu',
      'who attended and bought',
      'attendance rate', 'webinar funnel', 'jsu',
    ],
  },
  {
    intent: 'data_health',
    phrases: [
      'data health', 'data status',
      'are data fresh', 'is data fresh', 'data freshness',
      'system status',
    ],
  },
  {
    intent: 'red_flags',
    phrases: [
      'what needs attention', 'what should i fix first',
      'what is wrong', 'issues today',
      'red flags', 'what to fix', 'what is broken', 'biggest problem',
    ],
  },
  {
    intent: 'retargeting',
    phrases: [
      'what to kill',
      'what should i kill', 'stop campaigns', 'kill campaigns',
      'wasting money', 'what is wasting money', 'what to scale',
      'what should i scale', 'retargeting', 'retarget',
    ],
  },
  {
    intent: 'creative_recommendations',
    phrases: [
      'creative recommendations', 'best ad creative', 'top performing ad',
      'which ad is best', 'creative performance',
      'which creative is performing', 'best creative today', 'worst creative today',
      'which ad to pause', 'which ad to scale', 'creative ranking',
    ],
  },
  {
    intent: 'email_rhythm',
    phrases: [
      'email performance', 'email rhythm',
      'mailing performance', 'deliverability',
    ],
  },
  {
    intent: 'today_vs_yesterday',
    phrases: [
      'vs yesterday', 'today vs', 'compare today', 'today against yesterday',
      'compare days', 'today vs yesterday',
    ],
  },
  {
    intent: 'yesterday',
    phrases: [
      'how was yesterday', 'yesterday', 'what happened yesterday',
    ],
  },
  {
    intent: 'week_summary',
    phrases: [
      'week so far', 'this week', 'week to date', 'wtd',
      'weekly trend',
    ],
  },
  {
    intent: 'last_7_days',
    phrases: [
      'last 7', 'last seven', 'past 7', 'past seven',
      '7 days', 'seven days', 'last 7 days',
    ],
  },
  {
    intent: 'morning_brief',
    phrases: [
      'morning brief', 'morning briefing', 'daily brief', 'daily briefing',
      'wake gieniu', 'start briefing', 'give me a brief',
      'brief me', 'what happened today', 'summary', 'give me the summary',
    ],
  },
  {
    intent: 'sales_by_product',
    phrases: [
      'sales by product', 'what did we sell', 'what did we sell today', 'products sold today',
      'how many courses today', 'how many jsu', 'how many memory packs', 'jsu today',
      'product breakdown', 'sales breakdown',
    ],
  },
  {
    intent: 'meta_efficiency',
    phrases: [
      'ctr', 'cpc', 'cpm', 'click through rate', 'cost per click', 'cost per mille',
      "what's the ctr", 'what is the ctr', 'whats the ctr',
      "what's the cpc", 'what is the cpc', 'whats the cpc',
      'click rate',
      'ad efficiency', 'campaign efficiency', 'meta efficiency',
    ],
  },
]

function detectIntent(message) {
  const norm = normalizeQuery(message)
  let bestScore = 0
  let bestIntent = 'normal_chat'
  let bestMatches = []

  for (const def of INTENT_DEFS) {
    const matches = []
    for (const phrase of def.phrases) {
      if (norm.includes(normalizeQuery(phrase))) matches.push(phrase)
    }
    if (matches.length > 0) {
      const maxWords = Math.max(...matches.map(m => m.split(/\s+/).length))
      const score = 0.4 + Math.min((maxWords - 1) * 0.15, 0.55)
      if (score > bestScore) {
        bestScore = score
        bestIntent = def.intent
        bestMatches = matches
      }
    }
  }

  return {
    intent: bestScore >= 0.4 ? bestIntent : 'normal_chat',
    confidence: Math.min(bestScore, 1.0),
    language: 'en',
    matchedTerms: bestMatches,
  }
}

// ── Deterministic answer builders ─────────────────────────────────────────────

function fmt(n, digits = 2) {
  return n != null ? n.toFixed(digits) : '—'
}

// ── Spend that was kept out of CPA / ROAS / profit ───────────────────────────
// A trend row's meta_spend is BLENDED — what CPA divides by — and the part left
// out (Cogni) rides beside it as meta_spend_excluded. These say so in the
// deterministic answers, from amounts the browser got from splitAdSpend().
const exclOf = (rows) => rows.reduce((s, r) => s + (r?.meta_spend_excluded ?? 0), 0)
const splitUnknown = (rows) => rows.some(r => r?.spend_split === 'unavailable')

function spendWithSplit(blended, excluded, unknown) {
  if (unknown) return `${fmt(blended)} PLN (blended / excluded split UNKNOWN)`
  if (excluded > 0) return `${fmt(blended + excluded)} PLN (blended ${fmt(blended)} + excluded ${fmt(excluded)})`
  return `${fmt(blended)} PLN`
}

function exclNote(excluded, unknown) {
  if (unknown) {
    return 'Note: the blended / excluded spend split is unavailable, so CPA may include Cogni spend. '
      + 'The gap I cannot close: no Stripe revenue in the database.'
  }
  if (!(excluded > 0)) return ''
  return `Note: CPA, ROAS and profit EXCLUDE Cogni spend (${fmt(excluded)} PLN). Cogni revenue is in Stripe, `
    + 'outside what I can see, so that spend is not a cost of any Wix order. '
    + 'The gap I cannot close: no Stripe revenue in the database.'
}

function buildRevenueAnswer(ctx) {
  const kpi = ctx.todayKPIs
  if (!kpi) {
    const msg = 'No KPI data for today. Check Wix sync in the Automation tab.'
    return { text: msg, speech: msg, sources: [], warnings: ['todayKPIs unavailable'] }
  }
  const orders = kpi.wix_orders ?? 0
  const revenue = kpi.wix_revenue ?? 0
  const spend = kpi.meta_spend ?? 0
  const roas = kpi.real_roas != null ? `${fmt(kpi.real_roas)}x` : '—'
  const cpa = kpi.real_cpa != null ? `${fmt(kpi.real_cpa)} PLN` : '—'

  if (orders === 0 && revenue === 0) {
    const msg = `No orders recorded today yet. Meta spend: ${fmt(spend)} PLN. Check Wix sync.`
    return { text: msg, speech: msg, sources: ['todayKPIs'], warnings: ['no orders today'] }
  }

  const excl = kpi.meta_spend_excluded ?? 0
  const unk  = kpi.spend_split === 'unavailable'
  const note = exclNote(excl, unk)
  return {
    text: `${orders} orders | ${fmt(revenue)} PLN revenue\nMeta spend: ${spendWithSplit(spend, excl, unk)}\nReal ROAS: ${roas} | Real CPA: ${cpa}${note ? '\n' + note : ''}`,
    speech: `${orders} orders, ${fmt(revenue)} PLN revenue today. Meta spend: ${fmt(spend)} PLN${excl > 0 ? ' blended' : ''}.${excl > 0 ? ` Cogni spend of ${fmt(excl, 0)} PLN is excluded from CPA: its revenue is in Stripe, which I cannot see.` : ''}`,
    sources: ['todayKPIs'],
    warnings: [],
  }
}

function buildProfitAnswer(ctx) {
  const p = ctx.profitData
  if (!p?.ok) {
    const msg = 'Profit data is not available right now. Check the profit endpoint in Diagnostics.'
    return { text: msg, speech: msg, sources: [], warnings: ['profitData unavailable'] }
  }
  const profit = p.estimatedProfitAfterAds ?? 0
  const verdict = profit > 100 ? 'Profitable day.' : profit >= 0 ? 'Break-even territory.' : 'Spending more than earning.'
  const unknown = (p.unknownRevenue ?? 0) > 0
    ? `\n⚠ ${fmt(p.unknownRevenue)} PLN unmapped revenue excluded from profit.`
    : ''

  const pExcl = p.adSpendExcluded ?? 0
  const pUnk  = p.adSpendSplitAvailable === false
  const pNote = exclNote(pExcl, pUnk)
  return {
    text: `${verdict}\nContribution margin: ${fmt(p.marginBeforeAds)} PLN\nMeta spend (blended): ${fmt(p.adSpend)} PLN\nEst. profit${p.estimatedProfitBasis ? ` (${p.estimatedProfitBasis})` : ''}: ${fmt(profit)} PLN\nProfit/order: ${fmt(p.estimatedProfitPerOrder)} PLN${unknown}${pNote ? '\n' + pNote : ''}`,
    speech: `${verdict} Margin: ${fmt(p.marginBeforeAds)} PLN. Spend: ${fmt(p.adSpend)} PLN${pExcl > 0 ? ' without Cogni' : ''}. Estimated profit: ${fmt(profit)} PLN.${pExcl > 0 ? ' Cogni spend is excluded: its revenue is in Stripe, which I cannot see.' : ''}`,
    sources: ['profitData'],
    warnings: unknown ? ['unmapped revenue excluded'] : [],
  }
}

function buildOrdersFreshnessAnswer(ctx) {
  const dh = ctx.dataHealth
  if (!dh) return null
  const fresh = dh.wixFresh
  const date = dh.latestWixDate ?? '—'
  const today = dh.today ?? '—'
  if (fresh) {
    const msg = `Orders are up to date. Latest Wix date: ${date} (today).`
    return { text: msg, speech: msg, sources: ['dataHealth'], warnings: [] }
  }
  const text = `Orders may be stale. Latest Wix date: ${date}. Expected: ${today}.\nNext action: Check Make → Wix sync in the Automation tab.`
  return {
    text,
    speech: `Orders may be stale. Latest date: ${date}.`,
    sources: ['dataHealth'],
    warnings: [`Wix date ${date} may be stale (expected ${today})`],
  }
}

function buildMetaFreshnessAnswer(ctx) {
  const dh = ctx.dataHealth
  if (!dh) return null
  const fresh = dh.metaFresh
  const date = dh.latestMetaDate ?? '—'
  if (fresh) {
    const msg = `Meta is updating. Latest date: ${date} (today).`
    return { text: msg, speech: msg, sources: ['dataHealth'], warnings: [] }
  }
  const text = `Meta data may be stale. Latest date: ${date}. Meta usually lags 1-3 hours. If longer — check Meta Ads integration.`
  return {
    text,
    speech: `Meta data stale. Latest date: ${date}.`,
    sources: ['dataHealth'],
    warnings: [`Meta date ${date} may be stale`],
  }
}

function buildDataHealthAnswer(ctx) {
  const dh = ctx.dataHealth
  if (!dh) return null
  const issues = []
  if (!dh.metaFresh) issues.push(`Meta data stale (${dh.latestMetaDate})`)
  if (!dh.wixFresh) issues.push(`Wix orders stale (${dh.latestWixDate})`)
  if (issues.length === 0) {
    const msg = 'All data sources fresh. Meta and Wix are up to date.'
    return { text: msg, speech: msg, sources: ['dataHealth'], warnings: [] }
  }
  const issueList = issues.map(i => `⚠ ${i}`).join('\n')
  return {
    text: 'Data health issues:\n' + issueList + '\nCheck the Automation tab.',
    speech: `${issues.length} data issue${issues.length > 1 ? 's' : ''}: ${issues.join('. ')}.`,
    sources: ['dataHealth'],
    warnings: issues,
  }
}

function buildCampaignsAnswer(ctx) {
  const campaigns = ctx.topCampaigns ?? []
  if (campaigns.length === 0) {
    const msg = 'No ad/creative data loaded. Check Meta Ads sync in the Automation tab.'
    return { text: msg, speech: msg, sources: [], warnings: ['no campaign data'] }
  }
  const sorted = [...campaigns].sort((a, b) => b.spend - a.spend)
  const totalSpend = sorted.reduce((s, c) => s + c.spend, 0)

  const rows = sorted.slice(0, 10).map(c => {
    const displayName = c.ad_name ?? c.name
    const imp   = c.impressions ?? 0
    const cl    = c.clicks ?? 0
    const lcl   = c.link_clicks ?? cl
    const ctr   = imp > 0 ? (lcl / imp * 100).toFixed(2) + '%' : '—'
    const cpc   = cl  > 0 ? fmt(c.spend / cl) + ' PLN' : '—'
    const metaCpa = c.purchases > 0 ? fmt(c.spend / c.purchases) + ' PLN' : 'no purch.'
    const shareStr = totalSpend > 0 ? ` (${(c.spend / totalSpend * 100).toFixed(0)}%)` : ''
    return `  ${displayName}: spend ${fmt(c.spend)} PLN${shareStr} | purch. ${c.purchases} | CPA ${metaCpa} | CTR ${ctr} | CPC ${cpc} | clicks ${cl}`
  })

  const withPurchases = sorted.filter(c => c.purchases > 0)
  const best  = withPurchases.length > 0 ? withPurchases.reduce((a, b) => (a.spend / a.purchases) < (b.spend / b.purchases) ? a : b) : null
  const worst = withPurchases.length > 1 ? withPurchases.reduce((a, b) => (a.spend / a.purchases) > (b.spend / b.purchases) ? a : b) : null
  const zeroPurchase = sorted.filter(c => c.purchases === 0 && c.spend > 5)

  const lines = [`— ADS / CREATIVES TODAY (${sorted.length} ads) —`, '']
  lines.push(...rows)
  if (best)  lines.push('', `Best: "${best.ad_name ?? best.name}" — ${best.purchases} purchases, CPA ${fmt(best.spend / best.purchases)} PLN`)
  if (worst && worst !== best) lines.push(`Weakest: "${worst.ad_name ?? worst.name}" — CPA ${fmt(worst.spend / worst.purchases)} PLN`)
  if (zeroPurchase.length > 0) lines.push(`Zero purchases (spending): ${zeroPurchase.map(c => `"${c.ad_name ?? c.name}" ${fmt(c.spend)} PLN`).join(', ')}`)

  const topName = sorted[0] ? (sorted[0].ad_name ?? sorted[0].name) : '—'
  const speech = best
    ? `${sorted.length} ads today. Best creative: "${best.ad_name ?? best.name}", ${best.purchases} purchases at ${fmt(best.spend / best.purchases, 0)} PLN CPA.`
    : `${sorted.length} ads today. Top spender: "${topName}". No Meta purchases recorded yet.`

  return {
    text: lines.join('\n'),
    speech,
    sources: ['topCampaigns'],
    warnings: [],
  }
}

function buildMorningBriefAnswer(ctx) {
  const kpi    = ctx.todayKPIs
  const trend  = ctx.recentTrend ?? []
  const tbp    = ctx.todayByProduct
  const today  = ctx.dataHealth?.today ?? ''
  const yDate  = today ? prevDay(today) : null
  const yRow   = (yDate ? trend.find(r => r.date === yDate) : null) ?? trend[1] ?? null

  if (!kpi && trend.length === 0) {
    const msg = "I'm afraid the data is not yet available, sir. Kindly initialise again in a moment."
    return { text: msg, speech: msg, sources: [], warnings: ['no data'] }
  }

  const orders  = kpi?.wix_orders  ?? 0
  const revenue = kpi?.wix_revenue  ?? 0
  const spend   = kpi?.meta_spend   ?? 0
  const cpa     = kpi?.real_cpa
  const roas    = kpi?.real_roas
  const yOrders = yRow?.wix_orders  ?? null
  const yRev    = yRow?.wix_revenue ?? null
  const revDelta   = yRev    != null ? revenue - yRev    : null
  const orderDelta = yOrders != null ? orders  - yOrders : null
  const jsuCount = tbp?.jsu_course?.count   ?? 0
  const memCount = tbp?.memory_pack?.count  ?? 0
  const jzkCount = tbp?.jzk_language?.count ?? 0

  // Week trend: last 7 rows from trend (skip today = index 0)
  const weekRows = trend.filter(r => r.date !== today).slice(0, 7)
  const weekTotalRev    = weekRows.reduce((s, r) => s + (r.wix_revenue ?? 0), 0)
  const weekTotalOrders = weekRows.reduce((s, r) => s + (r.wix_orders  ?? 0), 0)
  const weekSpend       = weekRows.reduce((s, r) => s + (r.meta_spend  ?? 0), 0)
  const cpaRows         = weekRows.filter(r => r.real_cpa != null)
  const weekAvgCpa      = cpaRows.length > 0 ? cpaRows.reduce((s, r) => s + (r.real_cpa ?? 0), 0) / cpaRows.length : null
  const hasWeekData     = weekRows.length >= 2

  // Red flags
  const redFlags = []
  // CPA and ROAS flags come from the alarm rules, which only colour on seven
  // full Warsaw days. Reading today's figure here meant one quiet morning
  // produced "exceeds the 50 PLN alert threshold" on a day that had barely
  // started. ctx.alerts is computed in src/lib/alerts.ts.
  for (const a of ctx.alerts ?? []) {
    if ((a.rule === 'CPA' || a.rule === 'ROAS') && (a.severity === 'red' || a.severity === 'amber')) {
      redFlags.push(a.message)
    }
  }
  if (spend > 0 && orders === 0) redFlags.push('Meta spend active, zero Wix orders')
  if (memCount > 0 && jsuCount === 0 && memCount >= 3) redFlags.push(`${memCount} PP buyers with zero JSU conversions. Check upsell sequence.`)

  // Recommendation
  let rec
  const cpaAlarm = (ctx.alerts ?? []).find(a => a.rule === 'CPA' && a.severity === 'red')
  if (cpaAlarm) {
    rec = 'I would venture to suggest, sir: review high-CPA campaigns and consider pausing the weakest creatives.'
  } else if (spend > 0 && orders === 0) {
    rec = 'I would venture to suggest, sir: inspect the landing page — budget is flowing, but conversions are absent.'
  } else if (memCount > 0 && jsuCount === 0) {
    rec = `I would venture to suggest, sir: ${memCount} PP buyer${memCount > 1 ? 's' : ''} without JSU — confirm the Thursday webinar upsell sequence is live.`
  } else if (jsuCount > 0) {
    rec = `I would venture to suggest, sir: ${jsuCount} JSU course${jsuCount > 1 ? 's' : ''} — confirm the WSZTP high-ticket sequence has been dispatched.`
  } else if (revDelta != null && revDelta < -100) {
    rec = 'I would venture to suggest, sir: today trails yesterday — check whether campaigns are in the learning phase or require adjustment.'
  } else {
    rec = 'I would venture to suggest, sir: monitor CPA and revenue hourly — the day is still in progress, sir.'
  }

  // Persona opening — one sharp line that must CARRY the headline. No courtesy
  // preamble: the first sentence is the news, the manner is the persona.
  let opening
  if (orders > 4 && (cpa == null || cpa < 40)) {
    opening = `${orders} orders already, sir, and the cost per acquisition is behaving itself.`
  } else if (spend > 0 && orders === 0) {
    opening = 'The budget is running and not a single order has arrived, sir. That is where we begin.'
  } else if (cpaAlarm) {
    opening = `${cpaAlarm.message}, sir — above the line, and the first thing to address.`
  } else {
    opening = `${orders} orders and ${fmt(revenue)} PLN so far today, sir.`
  }

  const lines = ['— MORNING BRIEF —', '', opening, '']
  lines.push(`Today (${today || '?'}):`)
  lines.push(`  Orders: ${orders}  |  Revenue: ${fmt(revenue)} PLN  |  Meta spend: ${fmt(spend)} PLN`)
  if (cpa != null) lines.push(`  Real CPA: ${fmt(cpa)} PLN  |  ROAS: ${roas != null ? fmt(roas) + 'x' : '—'}`)
  if (revDelta != null || orderDelta != null) {
    lines.push('')
    lines.push(`vs Yesterday (${yRow?.date ?? '?'}):`)
    if (orderDelta != null) lines.push(`  Orders:  ${sign(orderDelta)}${orderDelta}`)
    if (revDelta   != null) lines.push(`  Revenue: ${sign(revDelta)}${fmt(revDelta)} PLN`)
  }
  if (hasWeekData) {
    const weekLine = `Last ${weekRows.length} days: ${fmt(weekTotalRev)} PLN revenue, ${weekTotalOrders} orders${weekAvgCpa != null ? `, avg CPA ${fmt(weekAvgCpa)} PLN` : ''}.`
    lines.push('', weekLine)
  }
  if (tbp) {
    lines.push('')
    lines.push('Sales by product (today):')
    if (memCount > 0) lines.push(`  Pakiet Pamięciowy: ${memCount}`)
    if (jsuCount > 0) lines.push(`  Kurs Jak się uczyć: ${jsuCount}`)
    if (jzkCount > 0) lines.push(`  Językozak/Language Pack: ${jzkCount}`)
    if (memCount + jsuCount + jzkCount === 0) lines.push('  No sales yet.')
  }
  if (redFlags.length > 0) {
    lines.push('')
    lines.push('🚨 Alert:')
    redFlags.forEach(f => lines.push(`  ⚠ ${f}`))
  }
  lines.push('', rec)
  const sp = [opening, `Today: ${orders} order${orders !== 1 ? 's' : ''}, ${fmt(revenue, 0)} PLN revenue`]
  if (revDelta != null) sp.push(`${revDelta >= 0 ? 'up' : 'down'} ${fmt(Math.abs(revDelta), 0)} vs yesterday`)
  if (redFlags.length > 0) sp.push(redFlags[0])
  const speech = sp.join('. ') + '. ' + rec
  return { text: lines.join('\n'), speech, sources: ['todayKPIs', 'recentTrend', 'todayByProduct'], warnings: [] }
}

function buildSalesByProductAnswer(ctx) {
  const tbp = ctx.todayByProduct
  if (!tbp) {
    const msg = "I'm afraid today's product breakdown is unavailable, sir. Orders data was not loaded."
    return { text: msg, speech: msg, sources: [], warnings: ['no todayByProduct'] }
  }

  const jsu    = tbp.jsu_course   ?? { count: 0, revenue: 0 }
  const jzk    = tbp.jzk_language ?? { count: 0, revenue: 0 }
  const mem    = tbp.memory_pack   ?? { count: 0, revenue: 0 }
  const unk    = tbp.unknown       ?? { count: 0 }
  const total  = jsu.count + jzk.count + mem.count + unk.count

  if (total === 0) {
    const msg = 'No sales recorded today, sir. The ledger remains pristine — the day is not yet done.'
    return { text: msg, speech: msg, sources: ['todayByProduct'], warnings: [] }
  }

  const lines = []
  const hasSales = (p) => p.count > 0

  lines.push('— TODAY\'S SALES BY PRODUCT —', '')
  if (hasSales(mem)) lines.push(`Pakiet Pamięciowy:    ${mem.count} × 119 PLN = ${fmt(mem.revenue)} PLN`)
  if (hasSales(jsu)) lines.push(`Kurs Jak się uczyć:   ${jsu.count} × 549 PLN = ${fmt(jsu.revenue)} PLN`)
  if (hasSales(jzk)) lines.push(`Językozak / Language: ${jzk.count} units = ${fmt(jzk.revenue)} PLN`)
  if (hasSales(unk)) lines.push(`Unmapped:             ${unk.count} units`)
  lines.push('')
  lines.push(`Total: ${total} sales`)

  // Verdict / recommendation
  const hasJsu = jsu.count > 0
  const hasMem = mem.count > 0
  let verdict = ''
  if (hasJsu && hasMem) {
    verdict = `I would venture to suggest, sir: ${jsu.count} JSU course${jsu.count > 1 ? 's' : ''} is an encouraging sign — consider dispatching the upsell sequence to the ${mem.count} PP buyer${mem.count > 1 ? 's' : ''} who have not yet converted.`
  } else if (hasMem && !hasJsu) {
    verdict = `I would venture to suggest, sir: ${mem.count} Memory Pack${mem.count > 1 ? 's' : ''}, zero JSU courses. The upsell sequence toward Thursday's webinar should be live and running.`
  } else if (hasJsu && !hasMem) {
    verdict = `I would venture to suggest, sir: JSU sales without PP — verify the cold traffic campaign is active and feeding fresh buyers into the funnel.`
  }
  if (verdict) lines.push('', verdict)

  const speechParts = []
  if (hasSales(mem)) speechParts.push(`${mem.count} Memory Pack${mem.count > 1 ? 's' : ''}`)
  if (hasSales(jsu)) speechParts.push(`${jsu.count} JSU course${jsu.count > 1 ? 's' : ''}`)
  if (hasSales(jzk)) speechParts.push(`${jzk.count} Językozak`)
  const speech = `Today's sales, sir: ${speechParts.join(', ')}. ${total} total.`

  return { text: lines.join('\n'), speech, sources: ['todayByProduct'], warnings: [] }
}

function buildEfficiencyAnswer(ctx) {
  // Prefer ctx.metaEfficiency (pre-computed from all ads), fall back to summing topCampaigns
  let clicks, linkClicks, impressions, spend, ctr, cpc, cpm
  const eff = ctx.metaEfficiency
  if (eff && (eff.clicks > 0 || eff.impressions > 0)) {
    clicks      = eff.clicks ?? 0
    linkClicks  = eff.link_clicks ?? clicks
    impressions = eff.impressions ?? 0
    spend       = eff.spend ?? 0
    ctr         = eff.ctr   ?? (impressions > 0 ? linkClicks / impressions * 100 : null)
    cpc         = eff.cpc   ?? (clicks > 0 ? spend / clicks : null)
    cpm         = eff.cpm   ?? (impressions > 0 ? spend / impressions * 1000 : null)
  } else {
    const campaigns = ctx.topCampaigns ?? []
    if (campaigns.length === 0) {
      const msg = 'No campaign data — CTR/CPC/CPM unavailable. Check Meta Ads sync.'
      return { text: msg, speech: msg, sources: [], warnings: ['no efficiency data'] }
    }
    clicks      = campaigns.reduce((s, c) => s + (c.clicks ?? 0), 0)
    linkClicks  = campaigns.reduce((s, c) => s + (c.link_clicks ?? c.clicks ?? 0), 0)
    impressions = campaigns.reduce((s, c) => s + (c.impressions ?? 0), 0)
    spend       = campaigns.reduce((s, c) => s + (c.spend ?? 0), 0)
    ctr         = impressions > 0 ? linkClicks / impressions * 100 : null
    cpc         = clicks > 0 ? spend / clicks : null
    cpm         = impressions > 0 ? spend / impressions * 1000 : null
  }

  if (impressions === 0 && clicks === 0) {
    const msg = 'No impressions or clicks data — CTR/CPC/CPM unavailable. Check Meta Ads sync in Automation.'
    return { text: msg, speech: msg, sources: [], warnings: ['no impressions/clicks'] }
  }

  const ctrStr = ctr  != null ? ctr.toFixed(2)  + '%'     : '—'
  const cpcStr = cpc  != null ? fmt(cpc) + ' PLN'          : '—'
  const cpmStr = cpm  != null ? fmt(cpm) + ' PLN'          : '—'

  const verdict = ctr != null
    ? (ctr >= 2
        ? `CTR at ${ctrStr} — solid (benchmark 1-2%).`
        : ctr >= 1
          ? `CTR at ${ctrStr} — average. Test new creatives.`
          : `CTR at ${ctrStr} — below benchmark. Creatives need review.`)
    : ''

  // Per-campaign breakdown
  const campaigns = ctx.topCampaigns ?? []
  const perCampaign = [...campaigns].sort((a, b) => b.spend - a.spend).slice(0, 5).map(c => {
    const imp  = c.impressions ?? 0
    const cl   = c.clicks ?? 0
    const lcl  = c.link_clicks ?? cl
    const cCtr = imp > 0 ? (lcl / imp * 100).toFixed(2) + '%' : '—'
    const cCpc = cl  > 0 ? fmt(c.spend / cl) + ' PLN' : '—'
    return `  ${c.name}: CTR ${cCtr} | CPC ${cCpc} | ${cl} clicks / ${imp} impr.`
  })

  const lines = [
    '— META ADS EFFICIENCY (TODAY) —', '',
    `CTR (link clicks / impressions): ${ctrStr}`,
    `CPC (cost per click):            ${cpcStr}`,
    `CPM (cost per 1000 impressions): ${cpmStr}`,
    '',
    `Totals: ${clicks} clicks | ${impressions} impressions | ${fmt(spend)} PLN spend`,
  ]
  if (perCampaign.length > 0) {
    lines.push('', 'Per campaign:')
    lines.push(...perCampaign)
  }
  if (verdict) lines.push('', verdict)
  const speech = `CTR: ${ctrStr}. CPC: ${cpcStr}. CPM: ${cpmStr}. ${verdict}`
  return { text: lines.join('\n'), speech, sources: ['metaEfficiency', 'topCampaigns'], warnings: [] }
}

function buildJsuFunnelAnswer(ctx) {
  const jsu = ctx.jsuSummary
  if (!jsu || jsu.bottleneck === 'NO_DATA' || jsu.bottleneck === 'NO_SOURCES') {
    // Not a sync fault to chase any more — the feed was retired. Pointing at the
    // Make scenario would send Lifidi after a pipeline nobody is going to restore.
    const msg = `Webinar funnel data ends on ${ATTENDANCE_CUTOFF} and is no longer collected. `
      + 'For sales, ask who bought the course — that comes from orders.'
    return { text: msg, speech: msg, sources: [], warnings: ['webinar funnel retired'] }
  }
  const bottleneck = jsu.bottleneck ?? 'OK'
  const diagnosis = jsu.diagnosis ?? ''
  const att = jsu.rates?.attendance_rate != null ? `${(jsu.rates.attendance_rate * 100).toFixed(1)}%` : '—'
  const pur = jsu.rates?.purchase_rate != null ? `${(jsu.rates.purchase_rate * 100).toFixed(1)}%` : '—'
  const totals = jsu.totals ?? {}

  return {
    text: `JSU Funnel — Bottleneck: ${bottleneck}\n${diagnosis}\nAttendance: ${att} | Purchase conversion: ${pur}\nRegistered: ${totals.registered ?? '—'} | Attended: ${totals.attendees ?? '—'} | Bought: ${totals.purchases ?? '—'}`,
    speech: `JSU bottleneck: ${bottleneck}. Attendance: ${att}. Conversion: ${pur}.`,
    sources: ['jsuSummary'],
    warnings: [],
  }
}

function buildRedFlagsAnswer(ctx) {
  const flags = []
  const dh = ctx.dataHealth
  const p = ctx.profitData

  // The CPA and ROAS flags used to read todayKPIs — ONE day, straight off the
  // daily view — so a quiet Tuesday raised "CPA very high". They now come from
  // the alarm rules (netlify/shared/alertRules.js), which only ever colour on
  // seven full Warsaw days. Stanley repeats their verdict; he does not grade.
  for (const a of ctx.alerts ?? []) {
    if (a.severity === 'red' || a.severity === 'amber') {
      flags.push(`${a.severity === 'red' ? 'CZERWONY' : 'ŻÓŁTY'} · ${a.rule} — ${a.message}`)
    }
  }

  if (dh && !dh.metaFresh) flags.push(`Meta data stale (${dh.latestMetaDate})`)
  if (dh && !dh.wixFresh) flags.push(`Wix orders stale (${dh.latestWixDate})`)
  if (p?.ok && (p.estimatedProfitAfterAds ?? 0) < 0) flags.push(`Negative profit: ${fmt(p.estimatedProfitAfterAds)} PLN`)
  if ((p?.unknownRevenue ?? 0) > 100) flags.push(`${fmt(p?.unknownRevenue)} PLN unmapped revenue`)

  if (flags.length === 0) {
    const msg = (ctx.alerts ?? []).length > 0
      ? 'No active alarms. Every rule ran on whole Warsaw days and found nothing, sir.'
      : 'No critical issues detected in dashboard data.'
    return { text: msg, speech: msg, sources: ['alerts', 'profitData', 'dataHealth'], warnings: [] }
  }

  const list = flags.map((f, i) => `${i + 1}. ${f}`).join('\n')
  return {
    text: `Red flags (${flags.length}):\n` + list,
    speech: `${flags.length} red flag${flags.length > 1 ? 's' : ''}. Top: ${flags[0]}.`,
    sources: ['alerts', 'profitData', 'dataHealth'],
    warnings: flags,
  }
}

// ── Helpers for historical builders ───────────────────────────────────────────

const prevDay = (dateStr) => businessDaysAgo(1, dateStr)

function sign(n) { return n >= 0 ? '+' : '' }

// ── Historical data builders ───────────────────────────────────────────────────

function buildYesterdayAnswer(ctx) {
  const trend = ctx.recentTrend ?? []
  if (trend.length === 0) {
    const msg = 'No historical data available — recentTrend was not loaded.'
    return { text: msg, speech: msg, sources: [], warnings: ['no recentTrend'] }
  }
  const today   = ctx.dataHealth?.today ?? ''
  const yDate   = today ? prevDay(today) : null
  const row     = (yDate ? trend.find(r => r.date === yDate) : null) ?? trend[1] ?? null

  if (!row) {
    const msg = `No data for yesterday (${yDate ?? '?'}). Available dates: ${trend.map(r => r.date).join(', ')}.`
    return { text: msg, speech: msg, sources: ['recentTrend'], warnings: ['no yesterday row'] }
  }

  const orders    = row.wix_orders   ?? 0
  const revenue   = row.wix_revenue  ?? 0
  const spend     = row.meta_spend   ?? 0
  const cpa       = row.real_cpa
  const roas      = row.real_roas
  const purchases = row.meta_purchases ?? 0

  const verdict = spend > 0 && orders === 0
    ? 'Spend went out, nothing came back.'
    : roas != null && roas >= 3
      ? `Good day — ROAS at ${fmt(roas)}x.`
      : roas != null && roas < 2
        ? 'Weak ROAS — ads underperformed.'
        : orders > 0
          ? 'Solid operational day.'
          : 'No sales data.'

  const lines = [
    `— YESTERDAY ${row.date} —`, '',
    `Orders: ${orders}`,
    `Revenue: ${fmt(revenue)} PLN`,
    `Meta spend: ${fmt(spend)} PLN`,
  ]
  if (cpa  != null) lines.push(`Real CPA: ${fmt(cpa)} PLN`)
  if (roas != null) lines.push(`Real ROAS: ${fmt(roas)}x`)
  if (purchases > 0) lines.push(`Meta purchases: ${purchases}`)
  lines.push('', verdict)
  const speech = `Yesterday, ${row.date}: ${orders} orders, ${fmt(revenue, 0)} PLN revenue, ${fmt(spend, 0)} PLN spend.${roas != null ? ` ROAS ${fmt(roas)}x.` : ''}`
  return { text: lines.join('\n'), speech, sources: ['recentTrend'], warnings: [] }
}

function buildTodayVsYesterdayAnswer(ctx) {
  const trend   = ctx.recentTrend ?? []
  const today   = ctx.dataHealth?.today ?? ''
  const yDate   = today ? prevDay(today) : null

  // Today: prefer todayKPIs (freshest), fall back to trend[0]
  const todayKpi = ctx.todayKPIs
  const todayRow = todayKpi
    ? { date: todayKpi.date ?? today, wix_orders: todayKpi.wix_orders ?? 0, wix_revenue: todayKpi.wix_revenue ?? 0, meta_spend: todayKpi.meta_spend ?? 0, real_cpa: todayKpi.real_cpa ?? null, real_roas: todayKpi.real_roas ?? null }
    : (trend[0] ?? null)
  const yRow = (yDate ? trend.find(r => r.date === yDate) : null) ?? trend[1] ?? null

  if (!todayRow || !yRow) {
    const msg = `Cannot compare — missing data. Available dates: ${trend.map(r => r.date).join(', ') || 'none'}.`
    return { text: msg, speech: msg, sources: [], warnings: ['insufficient trend data'] }
  }

  const todayOrders  = todayRow.wix_orders  ?? 0
  const yOrders      = yRow.wix_orders      ?? 0
  const todayRevenue = todayRow.wix_revenue  ?? 0
  const yRevenue     = yRow.wix_revenue      ?? 0
  const todaySpend   = todayRow.meta_spend   ?? 0
  const ySpend       = yRow.meta_spend       ?? 0
  const revDelta     = todayRevenue - yRevenue
  const orderDelta   = todayOrders  - yOrders
  const spendDelta   = todaySpend   - ySpend
  const revPct       = yRevenue > 0 ? (revDelta / yRevenue * 100) : null

  const verdict = revDelta > 0
    ? 'Today is ahead of yesterday. Good trend, Lifidi.'
    : revDelta < 0
      ? 'Today is behind yesterday. Day not over — check campaigns.'
      : 'Identical to yesterday.'

  const lines = [
    `— TODAY vs YESTERDAY —`, '',
    `                Yesterday (${yRow.date})   Today (${todayRow.date ?? today})`,
    `Orders:         ${yOrders}                   ${todayOrders}   (${sign(orderDelta)}${orderDelta})`,
    `Revenue:        ${fmt(yRevenue)} PLN          ${fmt(todayRevenue)} PLN   (${sign(revDelta)}${fmt(revDelta)}${revPct != null ? `, ${sign(revPct)}${revPct.toFixed(0)}%` : ''})`,
    `Meta spend:     ${fmt(ySpend)} PLN            ${fmt(todaySpend)} PLN   (${sign(spendDelta)}${fmt(spendDelta)})`,
  ]
  if (todayRow.real_roas != null && yRow.real_roas != null) {
    const rd = (todayRow.real_roas ?? 0) - (yRow.real_roas ?? 0)
    lines.push(`ROAS:           ${fmt(yRow.real_roas)}x                 ${fmt(todayRow.real_roas)}x   (${sign(rd)}${fmt(rd)})`)
  }
  lines.push('', verdict)
  const speech = `Today vs yesterday. Revenue: ${fmt(todayRevenue, 0)} vs ${fmt(yRevenue, 0)} PLN (${sign(revDelta)}${fmt(revDelta, 0)}). Orders: ${todayOrders} vs ${yOrders}.`
  return { text: lines.join('\n'), speech, sources: ['todayKPIs', 'recentTrend'], warnings: [] }
}

function buildWeekSummaryAnswer(ctx) {
  const trend = ctx.recentTrend ?? []
  if (trend.length === 0) {
    const msg = 'No historical data available.'
    return { text: msg, speech: msg, sources: [], warnings: ['no recentTrend'] }
  }
  const today        = ctx.dataHealth?.today ?? (trend[0]?.date ?? '')
  const weekStartStr = businessWeekStart(today)

  const rows = trend.filter(r => r.date >= weekStartStr).sort((a, b) => a.date < b.date ? -1 : 1)
  if (rows.length === 0) {
    const msg = 'No data for this week yet.'
    return { text: msg, speech: msg, sources: ['recentTrend'], warnings: ['no this-week rows'] }
  }

  const totalOrders  = rows.reduce((s, r) => s + (r.wix_orders  ?? 0), 0)
  const totalRevenue = rows.reduce((s, r) => s + (r.wix_revenue ?? 0), 0)
  const totalSpend   = rows.reduce((s, r) => s + (r.meta_spend  ?? 0), 0)
  const wtdCPA       = totalSpend > 0 && totalOrders > 0 ? totalSpend / totalOrders : null
  const wtdROAS      = totalSpend > 0 ? totalRevenue / totalSpend : null

  const lines = [
    `— THIS WEEK (${rows.length} day${rows.length > 1 ? 's' : ''}, since ${weekStartStr}) —`, '',
    `Total orders: ${totalOrders}`,
    `Total revenue: ${fmt(totalRevenue)} PLN`,
    `Total Meta spend: ${spendWithSplit(totalSpend, exclOf(rows), splitUnknown(rows))}`,
  ]
  if (wtdCPA)  lines.push(`WTD CPA: ${fmt(wtdCPA)} PLN`)
  if (wtdROAS) lines.push(`WTD ROAS: ${fmt(wtdROAS)}x`)
  { const note = exclNote(exclOf(rows), splitUnknown(rows)); if (note) lines.push('', note) }
  lines.push('', `${rows.length} day${rows.length > 1 ? 's' : ''} with data: ${rows.map(r => r.date).join(', ')}.`)
  const speech = `This week: ${totalOrders} orders, ${fmt(totalRevenue, 0)} PLN revenue, ${fmt(totalSpend, 0)} PLN spend.${wtdROAS != null ? ` ROAS ${fmt(wtdROAS)}x.` : ''}`
  return { text: lines.join('\n'), speech, sources: ['recentTrend'], warnings: [] }
}

function buildLast7Answer(ctx) {
  const trend = ctx.recentTrend ?? []
  if (trend.length === 0) {
    const msg = 'No historical data available.'
    return { text: msg, speech: msg, sources: [], warnings: ['no recentTrend'] }
  }
  const rows = [...trend].sort((a, b) => a.date < b.date ? -1 : 1)

  const totalOrders  = rows.reduce((s, r) => s + (r.wix_orders  ?? 0), 0)
  const totalRevenue = rows.reduce((s, r) => s + (r.wix_revenue ?? 0), 0)
  const totalSpend   = rows.reduce((s, r) => s + (r.meta_spend  ?? 0), 0)
  const avgCPA       = totalSpend > 0 && totalOrders > 0 ? totalSpend / totalOrders : null
  const avgROAS      = totalSpend > 0 ? totalRevenue / totalSpend : null

  const lines = [
    `— LAST 7 DAYS (${rows[0]?.date} → ${rows[rows.length - 1]?.date}) —`, '',
    `Total orders: ${totalOrders}`,
    `Total revenue: ${fmt(totalRevenue)} PLN`,
    `Total Meta spend: ${spendWithSplit(totalSpend, exclOf(rows), splitUnknown(rows))}`,
  ]
  if (avgCPA)  lines.push(`Average CPA: ${fmt(avgCPA)} PLN`)
  if (avgROAS) lines.push(`Average ROAS: ${fmt(avgROAS)}x`)
  { const note = exclNote(exclOf(rows), splitUnknown(rows)); if (note) lines.push('', note) }
  lines.push('')
  rows.forEach(r => {
    const cpaStr  = r.real_cpa  != null ? `  CPA: ${fmt(r.real_cpa)}`   : ''
    const roasStr = r.real_roas != null ? `  ROAS: ${fmt(r.real_roas)}x` : ''
    lines.push(`  ${r.date}: ${r.wix_orders ?? 0} orders | ${fmt(r.wix_revenue ?? 0)} PLN | spend ${fmt(r.meta_spend ?? 0)}${cpaStr}${roasStr}`)
  })
  const speech = `Last 7 days: ${totalOrders} total orders, ${fmt(totalRevenue, 0)} PLN revenue, ${fmt(totalSpend, 0)} PLN spend.${avgROAS != null ? ` Average ROAS ${fmt(avgROAS)}x.` : ''}`
  return { text: lines.join('\n'), speech, sources: ['recentTrend'], warnings: [] }
}

function buildDeterministicAnswer(intent, context) {
  switch (intent) {
    case 'revenue_today':        return buildRevenueAnswer(context)
    case 'profit_today':         return buildProfitAnswer(context)
    case 'orders_freshness':     return buildOrdersFreshnessAnswer(context)
    case 'meta_freshness':       return buildMetaFreshnessAnswer(context)
    case 'data_health':          return buildDataHealthAnswer(context)
    case 'campaigns_today':      return buildCampaignsAnswer(context)
    case 'jsu_funnel':           return buildJsuFunnelAnswer(context)
    case 'product_sales':        return null  // answered from the PRODUCT SALES context block
    case 'red_flags':            return buildRedFlagsAnswer(context)
    case 'yesterday':            return buildYesterdayAnswer(context)
    case 'today_vs_yesterday':   return buildTodayVsYesterdayAnswer(context)
    case 'week_summary':         return buildWeekSummaryAnswer(context)
    case 'last_7_days':          return buildLast7Answer(context)
    case 'sales_by_product':     return buildSalesByProductAnswer(context)
    case 'meta_efficiency':      return buildEfficiencyAnswer(context)
    case 'morning_brief':        return null  // LLM-generated — handled separately in handler
    default:                     return null
  }
}

// ── Morning brief — LLM prompt builder ───────────────────────────────────────
// Extracts verified facts, then asks LLM to write a FRESH brief each call.

function buildMorningBriefLLMPrompt(ctx) {
  const kpi   = ctx.todayKPIs
  const trend = ctx.recentTrend ?? []
  const tbp   = ctx.todayByProduct
  const today = ctx.dataHealth?.today ?? ''
  const yDate = today ? prevDay(today) : null
  const yRow  = (yDate ? trend.find(r => r.date === yDate) : null) ?? trend[1] ?? null

  const orders  = kpi?.wix_orders  ?? 0
  const revenue = kpi?.wix_revenue ?? 0
  const spend   = kpi?.meta_spend  ?? 0
  const cpa     = kpi?.real_cpa
  const roas    = kpi?.real_roas
  const yOrders = yRow?.wix_orders  ?? null
  const yRev    = yRow?.wix_revenue ?? null
  const revDelta   = yRev    != null ? revenue - yRev    : null
  const orderDelta = yOrders != null ? orders  - yOrders : null
  const jsuCount = tbp?.jsu_course?.count   ?? 0
  const memCount = tbp?.memory_pack?.count  ?? 0
  const jzkCount = tbp?.jzk_language?.count ?? 0

  const weekRows = trend.filter(r => r.date !== today).slice(0, 7)
  const weekTotalRev    = weekRows.reduce((s, r) => s + (r.wix_revenue ?? 0), 0)
  const weekTotalOrders = weekRows.reduce((s, r) => s + (r.wix_orders  ?? 0), 0)
  const cpaRows         = weekRows.filter(r => r.real_cpa != null)
  const weekAvgCpa      = cpaRows.length > 0 ? cpaRows.reduce((s, r) => s + (r.real_cpa ?? 0), 0) / cpaRows.length : null
  const hasWeekData     = weekRows.length >= 2

  const redFlags = []
  // CPA and ROAS flags come from the alarm rules, which only colour on seven
  // full Warsaw days. Reading today's figure here meant one quiet morning
  // produced "exceeds the 50 PLN alert threshold" on a day that had barely
  // started. ctx.alerts is computed in src/lib/alerts.ts.
  for (const a of ctx.alerts ?? []) {
    if ((a.rule === 'CPA' || a.rule === 'ROAS') && (a.severity === 'red' || a.severity === 'amber')) {
      redFlags.push(a.message)
    }
  }
  if (spend > 0 && orders === 0) redFlags.push('Meta spend active, zero Wix orders')
  if (memCount > 0 && jsuCount === 0 && memCount >= 3) redFlags.push(`${memCount} PP buyers with zero JSU conversions — check upsell sequence`)

  // Tone hint based on data
  let toneHint
  if (spend > 0 && orders === 0) {
    toneHint = 'TONE: composed alarm — budget is burning, no orders. Urgent but glacially calm.'
  } else if ((ctx.alerts ?? []).some(a => a.rule === 'CPA' && a.severity === 'red')) {
    toneHint = 'TONE: strategic concern — CPA is painfully high over seven full days. Precise, measured, focused.'
  } else if (redFlags.length > 0) {
    toneHint = 'TONE: watchful composure — some flags present, sir is informed without panic.'
  } else if (orders > 5 && (cpa == null || cpa < 35)) {
    toneHint = 'TONE: dry satisfaction — a good day, delivered with aristocratic understatement.'
  } else if (orders === 0 && spend === 0) {
    toneHint = 'TONE: dignified patience — nothing has happened yet; the day is young.'
  } else {
    toneHint = 'TONE: neutral operational — moderate day, neither celebration nor alarm.'
  }

  // Build fact block
  const facts = []
  if (!kpi && trend.length === 0) {
    facts.push('DATA: Not yet available for today.')
  } else {
    facts.push(`Date: ${today || 'unknown'}`)
    facts.push(`Today: ${orders} orders | ${fmt(revenue)} PLN revenue | ${fmt(spend)} PLN ad spend`)
    if (cpa != null) facts.push(`Real CPA: ${fmt(cpa)} PLN | Real ROAS: ${roas != null ? fmt(roas) + 'x' : 'N/A'}`)
    if (revDelta != null || orderDelta != null) {
      const parts = []
      if (orderDelta != null) parts.push(`orders ${sign(orderDelta)}${orderDelta}`)
      if (revDelta   != null) parts.push(`revenue ${sign(revDelta)}${fmt(revDelta)} PLN`)
      facts.push(`vs Yesterday (${yRow?.date ?? '?'}): ${parts.join(' | ')}`)
    } else {
      facts.push('vs Yesterday: no comparison data')
    }
    if (hasWeekData) {
      facts.push(`Last ${weekRows.length} days: ${fmt(weekTotalRev)} PLN revenue | ${weekTotalOrders} orders${weekAvgCpa != null ? ` | avg CPA ${fmt(weekAvgCpa)} PLN` : ''}`)
    }
    if (tbp) {
      facts.push(`Sales by product today: PP ${memCount} | JSU ${jsuCount} | JZK ${jzkCount}`)
    }
    if (redFlags.length > 0) {
      facts.push('ALERTS:')
      redFlags.forEach(f => facts.push(`  ⚠ ${f}`))
    } else {
      facts.push('ALERTS: none')
    }
  }

  return `You are generating the Morning Brief for Lifidi, sir.

${toneHint}

=== VERIFIED DATA — use ONLY these numbers, never invent ===
${facts.join('\n')}
===

YOUR TASK: Write the complete Morning Brief. Every single brief MUST open with a DIFFERENT line — a fresh anecdote, philosophical aside, dry observation, or period reference in the STANLEY persona. Never reuse "The numbers are rather agreeable this morning, sir." The tone of the opening must match the data (see TONE above).

STRUCTURE (follow exactly):
1. Opening (1–2 sentences) — fresh, persona-true, tone-matched to data. UNIQUE each time.
2. Today's numbers: orders, revenue, spend (CPA and ROAS if available)
3. vs Yesterday comparison (if available)
4. Week summary (if available)
5. Sales by product (if available)
6. Alert block with ⚠ prefix (if any)
7. One recommendation: "I would venture to suggest, sir: ..."

CRITICAL: Use ONLY the numbers from VERIFIED DATA. Respond only in English. "Sir" stays.`
}

// ── Context serialization for LLM ─────────────────────────────────────────────

function buildContextText(context, serverAds = [], creativeAnalyticsText = '') {
  const { todayKPIs: kpi, profitData: p, dataHealth: dh, jsuSummary: jsu } = context
  const lines = ['=== STANLEY DASHBOARD CONTEXT ===']
  lines.push(`Date (Warsaw): ${dh?.today ?? 'unknown'}`)
  lines.push('')

  if (kpi) {
    lines.push('--- Today KPIs (Wix + Meta) ---')
    lines.push(`Wix Orders: ${kpi.wix_orders ?? '—'}`)
    lines.push(`Wix Revenue: ${fmt(kpi.wix_revenue)} PLN`)
    lines.push(`Meta Ad Spend (BLENDED — excludes Cogni): ${fmt(kpi.meta_spend)} PLN`)
    if ((kpi.meta_spend_excluded ?? 0) > 0) {
      lines.push(`Excluded from blended (Cogni, revenue in Stripe): ${fmt(kpi.meta_spend_excluded)} PLN — total Meta spend ${fmt((kpi.meta_spend ?? 0) + kpi.meta_spend_excluded)} PLN`)
    }
    if (kpi.spend_split === 'unavailable') {
      lines.push('Blended / excluded split: UNAVAILABLE — meta_spend above may include Cogni spend.')
    }
    lines.push(`Real CPA (blended spend / wix orders): ${kpi.real_cpa != null ? fmt(kpi.real_cpa) + ' PLN' : 'N/A'}`)
    lines.push(`Real ROAS (wix revenue / meta spend): ${kpi.real_roas != null ? fmt(kpi.real_roas) + 'x' : 'N/A'}`)
    lines.push(`Data date: ${kpi.date ?? 'unknown'}`)
  } else {
    lines.push('Today KPIs: NOT AVAILABLE')
  }

  // Always present, whether or not any Cogni spend fell in this range: the model
  // must know the rule before it is asked, not only when the figure shows up.
  lines.push('')
  lines.push('--- SPEND SCOPE (what CPA, ROAS and profit divide by) ---')
  lines.push('  CPA, ROAS and est. profit use BLENDED spend: every campaign EXCEPT COGNI-*.')
  lines.push('  Cogni revenue is in Stripe, which this system cannot see, so Cogni spend is not a cost of any Wix order.')
  lines.push('  The gap, to be named when relevant: no Stripe revenue in the database.')
  {
    const exSentence = excludedSpendSentence({
      excluded: p?.adSpendExcluded ?? kpi?.meta_spend_excluded ?? 0,
      excludedCampaigns: p?.adSpendExcludedCampaigns ?? [],
    })
    if (exSentence) lines.push(`  THIS RANGE: ${exSentence}`)
  }

  lines.push('')
  if (p?.ok) {
    lines.push('--- Profit Data (contribution margin model) ---')
    lines.push(`Contribution margin (known products only): ${fmt(p.marginBeforeAds)} PLN`)
    lines.push(`Meta ad spend (BLENDED — excludes Cogni): ${fmt(p.adSpend)} PLN`)
    if ((p.adSpendExcluded ?? 0) > 0) {
      lines.push(`Excluded from blended: ${(p.adSpendExcludedCampaigns ?? []).map(c => `${c.campaign} ${fmt(c.spend)} PLN`).join(', ') || fmt(p.adSpendExcluded) + ' PLN'} (revenue in Stripe, not in the database)`)
    }
    if (p.adSpendSplitAvailable === false) {
      lines.push('Blended / excluded split: UNAVAILABLE — spend above may include Cogni.')
    }
    lines.push(`Estimated profit after ads${p.estimatedProfitBasis ? ` (${p.estimatedProfitBasis})` : ''}: ${fmt(p.estimatedProfitAfterAds)} PLN`)
    lines.push(`Profit per order: ${fmt(p.estimatedProfitPerOrder)} PLN`)
    lines.push(`Orders counted: ${p.ordersCount ?? '—'}`)
    lines.push(`Unmapped/unknown revenue (excluded): ${fmt(p.unknownRevenue)} PLN`)
    if ((p.unknownRevenue ?? 0) > 0) lines.push('NOTE: unmapped revenue is NOT included in profit estimate.')
  } else {
    lines.push('Profit Data: NOT AVAILABLE')
  }

  lines.push('')
  if (dh) {
    lines.push('--- Data Health ---')
    lines.push(`Meta data fresh today: ${dh.metaFresh ? 'YES' : 'NO — stale'}`)
    lines.push(`Wix data fresh today: ${dh.wixFresh ? 'YES' : 'NO — stale'}`)
    lines.push(`Latest Meta date: ${dh.latestMetaDate}`)
    lines.push(`Latest Wix date: ${dh.latestWixDate}`)
  }

  if (jsu && jsu.bottleneck !== 'NO_DATA' && jsu.bottleneck !== 'NO_SOURCES') {
    lines.push('')
    lines.push('--- JSU Webinar Funnel ---')
    lines.push(`Funnel bottleneck: ${jsu.bottleneck}`)
    lines.push(`Diagnosis: ${jsu.diagnosis ?? 'n/a'}`)
    if (jsu.totals) {
      lines.push(`Registered: ${jsu.totals.registered ?? '—'} | Attended: ${jsu.totals.attendees ?? '—'} | Bought: ${jsu.totals.purchases ?? '—'}`)
    }
    if (jsu.rates) {
      const att = jsu.rates.attendance_rate != null ? (jsu.rates.attendance_rate * 100).toFixed(1) + '%' : '—'
      const pur = jsu.rates.purchase_rate != null ? (jsu.rates.purchase_rate * 100).toFixed(1) + '%' : '—'
      lines.push(`Attendance rate: ${att} | Purchase conversion: ${pur}`)
    }
  } else if (jsu) {
    lines.push('')
    lines.push('JSU Funnel Data: NOT AVAILABLE (no sync data)')
  }

  const tbp = context.todayByProduct
  if (tbp) {
    lines.push('')
    lines.push('--- Today\'s Sales by Product (canonical, from orders table) ---')
    const jsu = tbp.jsu_course   ?? { count: 0, revenue: 0 }
    const jzk = tbp.jzk_language ?? { count: 0, revenue: 0 }
    const mem = tbp.memory_pack   ?? { count: 0, revenue: 0 }
    const unk = tbp.unknown       ?? { count: 0 }
    lines.push(`  Pakiet Pamięciowy (PP 119 PLN, margin 70 PLN):  ${mem.count} sold, revenue ${fmt(mem.revenue)} PLN`)
    lines.push(`  Kurs Jak się uczyć (JSU 549 PLN, margin 500 PLN): ${jsu.count} sold, revenue ${fmt(jsu.revenue)} PLN`)
    lines.push(`  Językozak / Pakiet Językowy:                     ${jzk.count} sold, revenue ${fmt(jzk.revenue)} PLN`)
    lines.push(`  Unknown/unmapped:                                 ${unk.count} sold`)
    lines.push(`  NOTE: These are Wix orders, classified by price rule. Wix is ground truth.`)
  } else {
    lines.push('')
    lines.push('Today\'s Sales by Product: NOT AVAILABLE (orders data not loaded)')
  }

  // Per-ad / creative data — always from server-side service-role fetch (serverAds),
  // which bypasses RLS that blocks the anon frontend client on meta_ads_daily.
  if (serverAds.length > 0) {
    lines.push('')
    lines.push('--- Today\'s Ads / Creatives (service-role, meta_ads_daily) ---')
    lines.push('NOTE: meta_purchases and meta_CPA below come from Meta\'s own attribution.')
    lines.push('      They measure something else than Wix (pixel attribution, view-through,')
    lines.push('      no UTM) and the ingest is not fetching the purchase field, so they are')
    lines.push('      currently near zero. Quote them as "per Meta" and never as ground truth.')
    lines.push('      Ads with <20 PLN spend: too early to evaluate — do NOT flag as wasting budget.')
    const totalAdSpend = serverAds.reduce((s, a) => s + (a.spend ?? 0), 0)
    serverAds.slice(0, 15).forEach(a => {
      const name     = a.ad_name ?? a.campaign_name ?? 'unknown'
      const spend    = a.spend ?? 0
      const imp      = a.impressions ?? 0
      const cl       = a.clicks ?? 0
      const lcl      = a.link_clicks ?? cl
      const mp       = a.meta_purchases ?? 0
      const ctr      = imp > 0 ? (lcl / imp * 100).toFixed(2) + '%' : 'N/A'
      const cpc      = lcl > 0 ? fmt(spend / lcl) + ' PLN' : 'N/A'
      const metaCpa  = mp > 0 ? fmt(spend / mp) + ' PLN' : (spend < 20 ? 'too early' : 'N/A (0 purchases per Meta)')
      const share    = totalAdSpend > 0 ? ` (${(spend / totalAdSpend * 100).toFixed(0)}%)` : ''
      const tooEarly = spend < 20 ? ' [micro-spend, too early]' : ''
      lines.push(`  "${name}": spend ${fmt(spend)} PLN${share} | clicks ${lcl} | CTR ${ctr} | CPC ${cpc} | meta_purchases ${mp} | meta_CPA ${metaCpa}${tooEarly}`)
    })
    // Aggregate efficiency from context if available (cross-validated)
    const eff = context.metaEfficiency
    if (eff && (eff.impressions > 0 || eff.clicks > 0)) {
      const aCtr = eff.ctr  != null ? eff.ctr.toFixed(2) + '%' : (eff.impressions > 0 ? ((eff.link_clicks ?? eff.clicks) / eff.impressions * 100).toFixed(2) + '%' : 'N/A')
      const aCpc = eff.cpc  != null ? fmt(eff.cpc) + ' PLN' : (eff.clicks > 0 ? fmt(eff.spend / eff.clicks) + ' PLN' : 'N/A')
      lines.push(`  [AGGREGATE ALL ADS] CTR ${aCtr} | CPC ${aCpc} | total clicks ${eff.clicks} | impr. ${eff.impressions}`)
    }
  } else {
    lines.push('')
    lines.push('Ads / Creatives: NOT AVAILABLE (no rows in meta_ads_daily for today)')
  }

  const trend = context.recentTrend ?? []
  if (trend.length > 0) {
    lines.push('')
    lines.push('--- Recent Performance (last 7 days, v_daily_wix_meta_performance) ---')
    ;[...trend].sort((a, b) => b.date > a.date ? 1 : -1).forEach(r => {
      const cpaStr  = r.real_cpa  != null ? `  CPA: ${fmt(r.real_cpa)} PLN` : ''
      const roasStr = r.real_roas != null ? `  ROAS: ${fmt(r.real_roas)}x` : ''
      const purchStr = (r.meta_purchases ?? 0) > 0 ? `  meta_purchases: ${r.meta_purchases}` : ''
      const exStr = (r.meta_spend_excluded ?? 0) > 0 ? ` (+ ${fmt(r.meta_spend_excluded)} excluded)` : ''
      lines.push(`  ${r.date}: ${r.wix_orders ?? 0} orders | ${fmt(r.wix_revenue ?? 0)} PLN revenue | blended spend ${fmt(r.meta_spend ?? 0)} PLN${exStr}${cpaStr}${roasStr}${purchStr}`)
    })

    // Scaling readiness — derived from recent CPA/ROAS stability (blended, all products).
    // Helps answer "should I scale?" per the IRON LAW. Budget-change history is NOT
    // tracked, so this can only assess CPA/ROAS stability — never learning-phase status.
    lines.push('')
    lines.push('--- Scaling Readiness (derived — respect learning phase) ---')
    const recent = [...trend].sort((a, b) => b.date > a.date ? -1 : 1).slice(0, 4) // most recent up to 4 days
    const cpaVals  = recent.filter(r => r.real_cpa  != null).map(r => r.real_cpa)
    const roasVals = recent.filter(r => r.real_roas != null).map(r => r.real_roas)
    const cpaInRangeDays = cpaVals.filter(c => c < 40).length
    const cpaStable = cpaVals.length >= 3 && cpaInRangeDays === cpaVals.length
    const roasHealthy = roasVals.length > 0 && roasVals.every(r => r >= 2)
    lines.push(`  Days assessed (most recent): ${recent.length} (${recent.map(r => r.date).join(', ') || 'none'})`)
    lines.push(`  Blended CPA under 40 PLN on: ${cpaInRangeDays}/${cpaVals.length} of those days`)
    lines.push(`  CPA stably in PP-range (<40) for 3+ days: ${cpaStable ? 'YES' : 'NO'}`)
    lines.push(`  ROAS healthy (>=2x every recent day): ${roasHealthy ? 'YES' : 'NO'}`)
    lines.push(`  CPA/ROAS gate for scaling: ${cpaStable && roasHealthy ? 'PASS (CPA+ROAS only)' : 'FAIL — do not scale on these numbers'}`)
    lines.push('  Last budget change date: NOT TRACKED by the system — you must ask sir before recommending a scale.')
    lines.push('  Learning-phase status: NOT TRACKED — never assume a campaign is past learning.')
    lines.push('  NOTE: blended CPA is all-products; per-campaign CPA is not in this context. If asked to scale a specific campaign, ask sir for its current CPA/budget and when it was last changed.')
  }

  if (creativeAnalyticsText) {
    lines.push('')
    lines.push(creativeAnalyticsText)
  }

  return lines.join('\n')
}

// ── Per-creative analytics (meta_ads_daily, service-role) ─────────────────────

const warsawTodayStr = businessToday
const daysAgoStr = (base, n) => businessDaysAgo(n, base)
// Delegates. This file used to carry its own copy of the PP-/3T- prefix table,
// which is how a third place came to decide what a campaign is: when COGNI-*
// was added it would have read "unknown" here and "cogni" everywhere else.
function scopeOf(campaignName) {
  return adScopeOf(campaignName)
}
function num(v) { const n = Number(v); return isNaN(n) ? 0 : n }
function f2(n) { return n != null && !isNaN(n) ? (Math.round(n * 100) / 100).toFixed(2) : 'N/A' }

async function fetchAdRowsRange(supabaseUrl, serviceKey, fromDate, toDate) {
  if (!supabaseUrl || !serviceKey) return []
  try {
    // limit 5000 was a lie: PostgREST caps at 1000. A year-long range on this
    // table is already more than that. readTable pages instead.
    return await readTable(supabaseUrl, serviceKey, 'meta_ads_daily', {
      order:   'date.desc',
      filters: { date: [`gte.${fromDate}`, `lte.${toDate}`] },
    })
  } catch { return [] }
}

// Aggregate rows per creative (campaign_id + ad_id/ad_name).
function aggByCreative(rows) {
  const m = new Map()
  for (const r of rows) {
    const key = `${r.campaign_id || ''}||${r.ad_id || r.ad_name || ''}`
    const g = m.get(key) || {
      key, campaign_id: r.campaign_id, campaign_name: r.campaign_name,
      adset_name: r.adset_name || null, ad_name: r.ad_name || r.campaign_name,
      scope: scopeOf(r.campaign_name),
      spend: 0, impressions: 0, clicks: 0, link_clicks: 0,
      freqLatest: null, freqDate: '',
    }
    g.spend += num(r.spend); g.impressions += num(r.impressions)
    g.clicks += num(r.clicks); g.link_clicks += num(r.link_clicks)
    if (r.frequency != null && r.date > g.freqDate) { g.freqLatest = num(r.frequency); g.freqDate = r.date }
    m.set(key, g)
  }
  for (const g of m.values()) {
    const lc = g.link_clicks || g.clicks
    g.ctr = g.impressions > 0 ? lc / g.impressions * 100 : null
    g.cpc = g.clicks > 0 ? g.spend / g.clicks : null
    g.cpm = g.impressions > 0 ? g.spend / g.impressions * 1000 : null
    // Sample rule: below 1000 impressions OR below 50 clicks → too small (not ranked).
    g.tooSmall = g.impressions < 1000 || g.clicks < 50
  }
  return m
}
function aggByCampaign(rows) {
  const m = new Map()
  for (const r of rows) {
    const k = r.campaign_id || r.campaign_name || ''
    const g = m.get(k) || { campaign_id: r.campaign_id, campaign_name: r.campaign_name, scope: scopeOf(r.campaign_name), spend: 0, impressions: 0, clicks: 0 }
    g.spend += num(r.spend); g.impressions += num(r.impressions); g.clicks += num(r.clicks)
    m.set(k, g)
  }
  return m
}

// Build the full per-creative analytics text block for the LLM context.
function renderCreativeAnalytics(rows30, today) {
  if (!rows30 || rows30.length === 0) {
    return 'CREATIVE ANALYTICS: NOT AVAILABLE — meta_ads_daily returned 0 rows for the last 30 days. If asked to evaluate creatives, say exactly which is missing: "I have no per-creative rows in meta_ads_daily, sir."'
  }
  const cut7 = daysAgoStr(today, 6)
  const rows7 = rows30.filter(r => r.date >= cut7)
  const hasFreq = rows30.some(r => r.frequency != null && !isNaN(Number(r.frequency)))

  const c7 = aggByCreative(rows7)
  const c30 = aggByCreative(rows30)
  const camp7 = aggByCampaign(rows7)
  const camp30 = aggByCampaign(rows30)
  // budget share per creative (7d) = creative spend / campaign 7d spend
  for (const g of c7.values()) {
    const ct = camp7.get(g.campaign_id || g.campaign_name || '')
    g.budgetShare = ct && ct.spend > 0 ? g.spend / ct.spend * 100 : null
  }

  const L = []
  L.push('--- CREATIVE ANALYTICS (meta_ads_daily, service-role, Warsaw dates) ---')
  L.push('ATTRIBUTION BOUNDARY — creative level = UPPER FUNNEL ONLY.')
  L.push('  Available per creative: spend, impressions, clicks, CTR, CPC, CPM, budget-share' + (hasFreq ? ', frequency.' : '.'))
  if (!hasFreq) {
    L.push('  frequency: NOT AVAILABLE — meta_ads_daily has NO frequency/reach column (verified).')
    L.push('    If asked about audience fatigue / frequency, you MUST say the exact missing field, e.g.:')
    L.push('    "I do not have frequency for these creatives, sir — meta_ads_daily does not sync it."')
    L.push('    Do NOT apply the frequency>2.5 signal — that data does not exist here.')
  }
  L.push('  Orders/revenue have NO UTM → NEVER attribute sales, revenue or CPA to a specific creative.')
  L.push('  Real CPA/ROAS is BLENDED (all products, Wix ÷ Meta spend) — see Recent Performance + Scaling Readiness above.')
  L.push('')

  // group 7d creatives by campaign for the "half of best CTR" signal
  const byCampaign = new Map()
  for (const g of c7.values()) { const arr = byCampaign.get(g.campaign_name) || []; arr.push(g); byCampaign.set(g.campaign_name, arr) }

  for (const [cname, creatives] of byCampaign) {
    const cid = creatives[0].campaign_id || cname
    const ct7 = camp7.get(cid) || { spend: 0 }
    const ct30 = camp30.get(cid) || { spend: 0 }
    const scope = creatives[0].scope
    const cpaTarget = scope === 'memory' ? '<40 (alarm >50)' : scope === 'language' ? '20-25 (alarm 30-35)' : 'n/a (unknown scope)'
    const sufficient = creatives.filter(c => !c.tooSmall && c.ctr != null)
    const bestCtr = sufficient.length ? Math.max(...sufficient.map(c => c.ctr)) : null
    L.push(`CAMPAIGN "${cname}" [scope ${scope}, real-CPA target ${cpaTarget}] — 7d spend ${f2(ct7.spend)} PLN | 30d spend ${f2(ct30.spend)} PLN | best-creative CTR (sufficient sample): ${bestCtr != null ? f2(bestCtr) + '%' : 'n/a — no creative has enough sample'}`)
    creatives.sort((a, b) => b.spend - a.spend)
    for (const c of creatives) {
      const c30row = c30.get(c.key) || {}
      const sample = c.tooSmall ? `SAMPLE TOO SMALL — impr ${c.impressions}, clicks ${c.clicks} (need ≥1000 impr AND ≥50 clicks) → NOT RANKED` : 'sample OK'
      const freqStr = hasFreq ? ` | freq ${c.freqLatest != null ? f2(c.freqLatest) : 'N/A'}` : ' | freq N/A (not synced)'
      const weakHook = (bestCtr != null && !c.tooSmall && c.ctr != null && c.ctr < bestCtr / 2) ? ' | WEAK HOOK (CTR < half of best)' : ''
      const throttled = (!c.tooSmall && c.budgetShare != null && c.budgetShare < 5) ? ' | LOW BUDGET SHARE <5% (Meta throttled)' : ''
      L.push(`  • "${c.ad_name}" [adset ${c.adset_name || '?'}]`)
      L.push(`      7d: spend ${f2(c.spend)} PLN | impr ${c.impressions} | clicks ${c.clicks} | CTR ${c.ctr != null ? f2(c.ctr) + '%' : 'N/A'} | CPC ${f2(c.cpc)} PLN | CPM ${f2(c.cpm)} PLN${freqStr} | budgetShare ${c.budgetShare != null ? f2(c.budgetShare) + '%' : 'N/A'} | ${sample}${weakHook}${throttled}`)
      L.push(`      30d: spend ${f2(c30row.spend)} PLN | impr ${c30row.impressions ?? 0} | clicks ${c30row.clicks ?? 0} | CTR ${c30row.ctr != null ? f2(c30row.ctr) + '%' : 'N/A'}`)
    }
    L.push('')
  }

  // Last 7 days — ad-level daily rows (raw, capped)
  L.push('Last 7 days — ad-level daily rows (date | campaign | scope | adset | ad | spend | impr | clicks | CTR | CPC | CPM):')
  const daily = [...rows7].sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : num(b.spend) - num(a.spend))).slice(0, 100)
  for (const r of daily) {
    const imp = num(r.impressions), cl = num(r.clicks), lc = num(r.link_clicks) || cl, sp = num(r.spend)
    L.push(`  ${r.date} | "${r.campaign_name}" | ${scopeOf(r.campaign_name)} | ${r.adset_name || '?'} | "${r.ad_name || r.campaign_name}" | ${f2(sp)} | ${imp} | ${cl} | ${imp > 0 ? f2(lc / imp * 100) + '%' : 'N/A'} | ${cl > 0 ? f2(sp / cl) : 'N/A'} | ${imp > 0 ? f2(sp / imp * 1000) : 'N/A'}${hasFreq ? ' | freq ' + (r.frequency != null ? f2(num(r.frequency)) : 'N/A') : ''}`)
  }
  return L.join('\n')
}

// ── Webinar buyers (v_webinar_buyers, service-role) ───────────────────────────

async function fetchWebinarBuyers(supabaseUrl, serviceKey) {
  if (!supabaseUrl || !serviceKey) return []
  try {
    return await readTable(supabaseUrl, serviceKey, 'v_webinar_buyers', {
      order: 'order_created_at.desc',
    })
  } catch { return [] }
}

function maskEmail2(e) {
  const s = String(e ?? '')
  const i = s.indexOf('@')
  if (i < 1) return '***'
  return s.slice(0, Math.min(2, i)) + '***' + s.slice(i)
}

// Temporal phase of a buyer row: 'after' = order placed at/after the session start
// (a webinar RESULT), 'before' = order predates the session (pre-webinar customer).
function buyerPhase(r) {
  const oc = Date.parse(r.order_created_at)
  const sc = Date.parse(r.scheduled_at)
  return (Number.isFinite(oc) && Number.isFinite(sc) && oc >= sc) ? 'after' : 'before'
}

// Render the WEBINAR BUYERS block: who bought (esp. the JSU 549 course), when, from
// which session — with the temporal split (result vs pre-webinar customer) and the
// HARD LIMITS about attendance / timing being unknown.
function renderWebinarBuyers(rows) {
  const L = []
  L.push('--- WEBINAR BUYERS (v_webinar_buyers) — registrants matched to Wix orders by EMAIL ---')
  L.push('WHAT THIS IS: a webinar registrant whose e-mail also has a Wix order. It reports the')
  L.push('  e-mail JOIN only. The order\'s product stays canonical-price based (549 = JSU course);')
  L.push('  this view does NOT change order→product mapping.')
  L.push('TEMPORAL SPLIT — the single most important rule here:')
  L.push('  • "after"  = order_created_at >= scheduled_at → a genuine webinar RESULT/CONVERSION.')
  L.push('  • "before" = order_created_at <  scheduled_at → a PRE-WEBINAR CUSTOMER. They bought an')
  L.push('    entry product earlier and were therefore invited. This is a funnel ENTRY, NOT a result.')
  L.push('  When asked what a webinar generated/sold/earned, COUNT ONLY "after" rows. NEVER add')
  L.push('  "before" orders to a webinar\'s sales/revenue, and NEVER call a pre-webinar order its result.')
  L.push('HARD LIMITS — you MUST state these plainly whenever the question touches them:')
  L.push('  • registered_at is EMPTY on EVERY row → you do NOT know when they registered, whether')
  L.push('    they ATTENDED the webinar, or how long AFTER the webinar they bought.')
  L.push('  • the attendance/frequency table is EMPTY → show-up / attendance is NOT populated.')
  L.push('  You MAY say: this e-mail is a registrant of session X and placed order Y on date Z.')
  L.push('  You must NOT claim they attended, nor infer time-to-purchase.')
  if (!rows || rows.length === 0) {
    L.push('DATA: 0 rows — no registrant⋈order matches at present.')
    return L.join('\n')
  }
  const JSU = 549
  const after  = rows.filter(r => buyerPhase(r) === 'after')
  const before = rows.filter(r => buyerPhase(r) === 'before')
  const distinct = (rs) => new Set(rs.map(r => String(r.email ?? '').trim().toLowerCase())).size
  const sum = (rs) => rs.reduce((s, r) => s + (Number(r.amount) || 0), 0)
  const jsuAfter = after.filter(r => Number(r.amount) === JSU)
  L.push('')
  L.push(`WEBINAR RESULTS (after): ${after.length} orders | ${distinct(after)} distinct buyers | revenue ${sum(after).toFixed(2)} PLN | JSU COURSE (549) sales: ${jsuAfter.length} (${sum(jsuAfter).toFixed(2)} PLN)`)
  L.push(`PRE-WEBINAR CUSTOMERS (before, NOT counted as results): ${before.length} orders | ${distinct(before)} distinct | revenue ${sum(before).toFixed(2)} PLN`)
  L.push('')
  L.push('JSU COURSE (549 PLN) sold AFTER a webinar — the ONLY metric that proves a webinar sold the course:')
  if (jsuAfter.length === 0) L.push('  (none — no post-webinar JSU-course sale in the data)')
  for (const r of jsuAfter) {
    L.push(`  • ${maskEmail2(r.email)} — bought the JSU course (549 PLN) on ${r.order_created_at}; registrant of session "${r.session_name}" (${r.scheduled_at}, tag ${r.product_tag})`)
  }
  L.push('')
  L.push('All buyer rows (phase | email | amount | product_name_raw | order_created_at | session):')
  for (const r of rows.slice(0, 60)) {
    const isJsu = Number(r.amount) === JSU
    L.push(`  [${buyerPhase(r).toUpperCase()}] ${maskEmail2(r.email)} | ${(Number(r.amount) || 0).toFixed(2)} PLN${isJsu ? ' [JSU COURSE 549]' : ''} | "${r.product_name_raw}" | ${r.order_created_at} | "${r.session_name}" ${r.scheduled_at}`)
  }
  return L.join('\n')
}

// Fetch webinar_sessions + webinar_participants (service role) for the per-session
// registrant list — so Stanley can say WHO registered for a given webinar.
async function fetchWebinarRegistrantsData(supabaseUrl, serviceKey) {
  if (!supabaseUrl || !serviceKey) return { sessions: [], participants: [] }
  const q = async (table, params) => {
    try { return await readTable(supabaseUrl, serviceKey, table, params) }
    catch { return [] }
  }
  try {
    // webinar_participants had no `order` at all and a limit of 5000 — physical
    // row order, capped at 1000. Both reads are ordered and paged now.
    const [sessions, participants] = await Promise.all([
      q('webinar_sessions', { select: 'id,session_name,scheduled_at,product_tag', order: 'scheduled_at.desc' }),
      q('webinar_participants', { select: 'id,session_id,email,registered_at', order: 'registered_at.desc.nullslast' }),
    ])
    return { sessions: sessions ?? [], participants: participants ?? [] }
  } catch { return { sessions: [], participants: [] } }
}

// Render the per-session REGISTRANT list. Joins participants→session and marks who
// bought (from v_webinar_buyers, before/after phase). This is a historical list:
// registration stopped with attendance on ATTENDANCE_CUTOFF.
function renderWebinarRegistrants(sessions, participants, buyers) {
  const L = []
  L.push(`--- WEBINAR REGISTRANTS PER SESSION (historical, ends ${ATTENDANCE_CUTOFF}) ---`)
  L.push('Use this to answer "who registered for the <day> webinar and who of them bought".')
  L.push('HARD LIMITS you MUST state when relevant:')
  L.push(`  • REGISTRATION DATA ENDS ${ATTENDANCE_CUTOFF} and is no longer collected.`)
  L.push('  • ATTENDANCE IS NOT HERE. Never say someone attended or was absent.')
  L.push('  • registered_at is NULL on every webinar_participants row → you do NOT know the')
  L.push('    exact registration time. Say "registration time not recorded" if asked.')
  L.push('  • "bought" = an order joined by e-mail (v_webinar_buyers). phase after = bought')
  L.push('    AT/AFTER the webinar (conversion); phase before = pre-webinar customer, NOT a result.')
  if (!sessions.length || !participants.length) {
    L.push('DATA: no sessions/participants available.')
    return L.join('\n')
  }
  // Buyer lookup by email+scheduled_at.
  const buyersByKey = new Map()
  for (const r of (buyers || [])) {
    const k = `${String(r.email ?? '').trim().toLowerCase()}|${r.scheduled_at}`
    if (!buyersByKey.has(k)) buyersByKey.set(k, [])
    buyersByKey.get(k).push(r)
  }
  const bySession = new Map()
  for (const p of participants) {
    if (!bySession.has(p.session_id)) bySession.set(p.session_id, [])
    bySession.get(p.session_id).push(p)
  }
  L.push('DISAMBIGUATION: sessions can share a name (e.g. "pamiec-czwartek" recurs weekly).')
  L.push('  When asked about a webinar on a specific DATE, use ONLY the block whose DATE equals')
  L.push('  that date, and report ITS "N registrants" count exactly — never another date\'s.')
  // Only sessions that actually have registrants, most recent first, capped for size.
  const withRegs = sessions.filter(s => (bySession.get(s.id) || []).length > 0).slice(0, 12)
  for (const s of withRegs) {
    const regs = bySession.get(s.id) || []
    const dateOnly = String(s.scheduled_at ?? '').slice(0, 10)
    L.push('')
    L.push(`### DATE ${dateOnly} | "${s.session_name}" | tag ${s.product_tag} | ${regs.length} registrants (scheduled_at ${s.scheduled_at}):`)
    for (const p of regs.slice(0, 40)) {
      const em = String(p.email ?? '').trim().toLowerCase()
      const matched = buyersByKey.get(`${em}|${s.scheduled_at}`) || []
      let buyNote = 'no order'
      if (matched.length) {
        buyNote = matched.map(r => `${(Number(r.amount) || 0).toFixed(0)} PLN ${buyerPhase(r) === 'after' ? 'AFTER (conversion)' : 'BEFORE (pre-webinar)'}`).join(', ')
      }
      L.push(`  • ${maskEmail2(p.email)} | registered_at: ${p.registered_at ?? 'NULL (not recorded)'} | attendance: see WEBINAR FUNNEL block (per-session, not per-registrant here) | ${buyNote}`)
    }
    if (regs.length > 40) L.push(`  …+${regs.length - 40} more registrants`)
  }
  return L.join('\n')
}

// JSU / Językozak buyers straight from orders, by the canonical price table.
// This is the ONLY source for "who bought the course and when" — the webinar
// tables carry registrations, not purchases.
async function fetchProductBuyers(supabaseUrl, serviceKey, days = 60) {
  if (!supabaseUrl || !serviceKey) return { ok: false, rows: [] }
  try {
    const today = businessToday()
    const from = new Date(Date.parse(today + 'T12:00:00Z') - (days - 1) * 86400000).toISOString()
    // `orders` already holds more rows than PostgREST returns in one response,
    // so limit 5000 silently meant "the newest 1000". readTable pages instead.
    const rows = await readTable(supabaseUrl, serviceKey, 'orders', {
      select:  'email,amount,order_created_at,product_name_raw',
      order:   'order_created_at.desc',
      filters: { order_created_at: `gte.${from}` },
    })
    // Monday of the current week, so the model can filter "this week" exactly.
    const wd = new Date(today + 'T12:00:00Z')
    wd.setUTCDate(wd.getUTCDate() - ((wd.getUTCDay() + 6) % 7))
    return { ok: true, rows: rows || [], from: from.slice(0, 10), today, days, weekStart: wd.toISOString().slice(0, 10) }
  } catch {
    return { ok: false, rows: [] }
  }
}

// Canonical price table: 549 = Kurs Jak się uczyć, 347 = Językozak AI.
function renderProductBuyers(data) {
  const L = []
  L.push('--- PRODUCT SALES from orders (JSU 549 / Językozak AI 347) ---')
  if (!data.ok) {
    L.push('orders unavailable — say so plainly, do not estimate.')
    return L.join('\n')
  }
  L.push(`RULES: this block is the ONLY source for who bought and when. Window ${data.from} → ${data.today} (${data.days} days).`)
  L.push('  Classification is by the canonical PRICE table: 549 PLN = Kurs Jak się uczyć (JSU),')
  L.push('  347 PLN = Językozak AI. Other amounts are different products and are NOT listed here.')
  L.push('  Give masked e-mails exactly as written below — never reconstruct a full address.')
  // Periods are pre-computed here rather than left to the model. Asked to filter
  // a 60-day list down to "this month" it rewrote order dates to fit the heading —
  // correct totals, invented dates. Each period below is already the right rows.
  L.push('  PERIODS ARE PRE-COMPUTED BELOW. Answer a period question by reading THAT')
  L.push('  section verbatim. Do NOT re-filter, re-date or re-count anything yourself,')
  L.push('  and never move a row into a period it is not listed under.')

  const PRICES = { 549: 'JSU', 347: 'JZK' }
  const LABEL = { JSU: 'Kurs Jak się uczyć (549 PLN)', JZK: 'Językozak AI (347 PLN)' }

  const sales = []
  for (const r of data.rows) {
    const amt = Number(r.amount)
    const k = PRICES[amt]
    if (!k) continue
    const date = businessDay(r.order_created_at)
    sales.push({
      k,
      email: maskEmail2(r.email),
      amount: amt,
      date,
      at: String(r.order_created_at).slice(0, 16).replace('T', ' '),
      name: r.product_name_raw ?? '',
    })
  }
  sales.sort((a, b) => (a.at < b.at ? 1 : -1))

  const monthStart = data.today.slice(0, 7) + '-01'
  const PERIODS = [
    { title: `THIS MONTH (${monthStart} → ${data.today})`, keep: (s) => s.date >= monthStart },
    { title: `THIS WEEK (${data.weekStart} → ${data.today})`, keep: (s) => s.date >= data.weekStart },
    { title: `FULL WINDOW (${data.from} → ${data.today}, ${data.days} days)`, keep: () => true },
  ]

  for (const p of PERIODS) {
    const rows = sales.filter(p.keep)
    L.push('')
    L.push(`### ${p.title}`)
    for (const k of ['JSU', 'JZK']) {
      const b = rows.filter((s) => s.k === k)
      const revenue = b.reduce((s, x) => s + x.amount, 0)
      L.push(`${LABEL[k]}: ${b.length} sales, ${revenue} PLN`)
      for (const x of b) {
        L.push(`  • ${x.email} | ${x.amount} PLN | ${x.at}${x.name ? ` | "${String(x.name).slice(0, 45)}"` : ''}`)
      }
      if (!b.length) L.push('  (none)')
    }
  }
  return L.join('\n')
}

// v_webinar_funnel — the ONE source for webinar session numbers. It keys
// attendance on clickmeeting_room_id + clickmeeting_session_id. Never join
// attendance on webinar_id: that column is NULL on every row since the FK to
// webinars was dropped, which is why attendance used to look empty.
async function fetchWebinarFunnelView(supabaseUrl, serviceKey) {
  if (!supabaseUrl || !serviceKey) return []
  try {
    return await readTable(supabaseUrl, serviceKey, 'v_webinar_funnel', {
      order: 'session_started_at.desc',
      limit: 60,
    })
  } catch {
    return []
  }
}

// Render the webinar funnel for the LLM, including the time-in-room signal —
// currently the only measure that actually separates one session from another.
function renderWebinarFunnelView(rows) {
  const L = []
  L.push(`--- WEBINAR HISTORY SNAPSHOT (v_webinar_funnel — FROZEN at ${ATTENDANCE_CUTOFF}) ---`)
  L.push(`THIS IS HISTORY, NOT CURRENT DATA. Attendance and registration collection`)
  L.push(`STOPPED on ${ATTENDANCE_CUTOFF}. There are no figures after that date and none`)
  L.push('are being gathered. If asked how many attended the LAST/most recent webinar,')
  L.push(`say plainly that attendance data ends on ${ATTENDANCE_CUTOFF} and is no longer`)
  L.push('collected. NEVER guess, extrapolate or infer an attendance number for any')
  L.push('session after that date. For sales questions use the PRODUCT SALES block.')
  if (!rows.length) {
    L.push('No rows returned. Say plainly that webinar figures are unavailable.')
    return L.join('\n')
  }
  L.push('RULES:')
  L.push('  • Key is clickmeeting_room_id + clickmeeting_session_id. webinar_id is NULL')
  L.push('    everywhere and must NEVER be used to reason about attendance.')
  L.push('  • attendees / avg_minutes / buyers / revenue_7d come straight from this view.')
  L.push('  • SHOW-UP RATE: registration data is INCOMPLETE — in most sessions MORE people')
  L.push('    attended than registered. When attendees > registered, the show-up rate is')
  L.push('    UNKNOWN. Say "rejestracje niekompletne". NEVER report a percentage above 100,')
  L.push('    and never compute a rate off that denominator.')
  L.push('  • A session with no attendance rows is "brak danych", NOT zero attendees.')
  L.push('  • revenue_7d = orders within 7 days AFTER the session start.')
  L.push('')
  L.push('date | product | registered | attendees | avg_min | buyers | revenue_7d | session_name')
  for (const r of rows) {
    const d = String(r.session_started_at ?? '').slice(0, 10)
    const reg = r.registered == null ? 'n/d' : r.registered
    const att = r.attendees == null || r.attendees === 0 ? 'brak danych' : r.attendees
    const su = (r.registered > 0 && r.attendees != null && r.attendees > r.registered)
      ? ' [show-up UNKNOWN: rejestracje niekompletne]' : ''
    L.push(`${d} | ${r.product_tag ?? '—'} | ${reg} | ${att} | ${r.avg_minutes ?? 'n/d'} | ${r.buyers ?? 0} | ${Math.round(r.revenue_7d ?? 0)} | ${r.session_name}${su}`)
  }

  // Time-in-room vs sales, ranked — so "which sessions held people longest, and
  // did that sell?" is answerable from figures rather than impression.
  const usable = rows.filter(r => r.avg_minutes != null && r.attendees > 0)
  if (usable.length) {
    const byTime = [...usable].sort((a, b) => (b.avg_minutes ?? 0) - (a.avg_minutes ?? 0))
    L.push('')
    L.push('TIME-IN-ROOM RANKING (longest average first) — the only signal that currently')
    L.push('differentiates sessions. Pair it with buyers/revenue_7d when asked what works:')
    for (const r of byTime.slice(0, 10)) {
      const conv = r.attendees > 0 ? ((r.buyers ?? 0) / r.attendees * 100).toFixed(1) : 'n/d'
      L.push(`  ${String(r.session_started_at ?? '').slice(0, 10)} ${r.product_tag ?? '—'} — ${r.avg_minutes} min avg · ${r.attendees} obecnych · ${r.buyers ?? 0} kupiło (${conv}% obecnych) · ${Math.round(r.revenue_7d ?? 0)} PLN`)
    }
    const top = byTime.slice(0, Math.max(1, Math.ceil(byTime.length / 2)))
    const bot = byTime.slice(Math.max(1, Math.ceil(byTime.length / 2)))
    const rate = (g) => {
      const a = g.reduce((s, r) => s + (r.attendees ?? 0), 0)
      const b = g.reduce((s, r) => s + (r.buyers ?? 0), 0)
      return a > 0 ? (b / a * 100).toFixed(1) + '%' : 'n/d'
    }
    L.push(`  Longer-half sessions convert ${rate(top)} of attendees; shorter-half ${rate(bot)}.`)
  }
  return L.join('\n')
}

// checkBy overrides live in funding_checks (the browser cannot write funding.ts).
// A missing table is not an error here: it simply means nothing is scheduled, so
// every GO/MAYBE item reads as SPRAWDŹ TERAZ.
async function fetchFundingChecks(supabaseUrl, serviceKey) {
  if (!supabaseUrl || !serviceKey) return {}
  try {
    const rows = await readTable(supabaseUrl, serviceKey, 'funding_checks', {
      select: 'funding_id,check_by',
      order:  'funding_id.asc',
    })
    const out = {}
    for (const r of rows || []) out[r.funding_id] = r.check_by ?? null
    return out
  } catch {
    return {}
  }
}

// Action statuses for the funding radar (the rules the removed FUNDING tab used).
//   SPRAWDŹ TERAZ    — GO/MAYBE with no checkBy, or a checkBy already past
//   NIEZWERYFIKOWANE — verify:true
//   PO TERMINIE      — hard deadline already past
// SKIP items produce no statuses.
function fundingStatuses(o, checks, todayISO) {
  if (o.verdict === 'SKIP') return []
  const past = (iso) => iso && Date.parse(iso + 'T00:00:00Z') < Date.parse(todayISO + 'T00:00:00Z')
  const cb = Object.prototype.hasOwnProperty.call(checks, o.id) ? checks[o.id] : (o.checkBy ?? null)
  const out = []
  if (cb == null || past(cb)) out.push('SPRAWDŹ TERAZ')
  if (o.verify) out.push('NIEZWERYFIKOWANE')
  if (past(o.deadline)) out.push('PO TERMINIE')
  return out
}

// Render the FUNDING RADAR block for the LLM. The whole table goes in, so Stanley can
// answer "what to apply for now" / "what needs own contribution" — always with verdict,
// amount and verified status, and NEVER inventing programmes outside this list.
function renderFundingRadar(todayISO, checks = {}) {
  const { DATA, PATHS } = FUNDING_RADAR
  const L = []
  L.push('--- FUNDING RADAR (13 opportunities — the ONLY funding source of truth) ---')
  L.push('RULES: Every funding claim MUST come from THIS list. NEVER invent a programme,')
  L.push('  amount, deadline or funder that is not here. If asked about a programme not in')
  L.push('  this list, say plainly it is NOT in the radar. Always state the verdict')
  L.push('  (GO/MAYBE/SKIP), the amount, and whether the item is verified.')
  L.push('  verify=true => UNVERIFIED (say so). "own" = required own contribution.')
  L.push('  A hard "deadline" (YYYY-MM-DD) is the ONLY date to reason about; "timing" is')
  L.push('  descriptive text — quote it literally, never compute days from it. today=' + todayISO)
  L.push('  checkBy = when to re-check the programme page (null = never scheduled).')
  L.push('  STATUS lines are the SAME ones the Funding panel shows — when asked what')
  L.push('  needs checking, answer with THESE items and THIS count, nothing else.')
  const amt = (o) => {
    if (o.amtNote && o.amtMin == null && o.amtMax == null) return o.amtNote
    if (o.amtMin != null && o.amtMax != null) return `${o.amtMin}–${o.amtMax} zł`
    if (o.amtMax != null) return `do ${o.amtMax} zł`
    return o.amtNote || 'kwota n/d'
  }
  for (const o of DATA) {
    const past = o.deadline ? (Date.parse(o.deadline + 'T00:00:00Z') < Date.parse(todayISO + 'T00:00:00Z')) : false
    L.push('')
    L.push(`[${o.verdict}]${o.verify ? ' [UNVERIFIED]' : ''}${past ? ' [PAST DEADLINE]' : ''} ${o.ttl} — ${o.funder}`)
    L.push(`  paths: ${o.paths.map(p => PATHS[p] || p).join(', ')} | region: ${o.region} | type: ${o.type}`)
    L.push(`  amount: ${amt(o)} | own contribution: ${o.own}`)
    L.push(`  deadline: ${o.deadline ? o.deadline + (past ? ' (PAST)' : '') : 'none (hard)'} | timing (literal, do not parse): "${o.timing}"`)
    L.push(`  checkBy: ${(Object.prototype.hasOwnProperty.call(checks, o.id) ? checks[o.id] : (o.checkBy ?? null)) ?? 'not set'}`)
    const st = fundingStatuses(o, checks, todayISO)
    L.push(`  STATUS: ${st.length ? st.join(', ') : 'none — no action required'}`)
    L.push(`  why: ${o.why}`)
    L.push(`  entry: ${o.entry}`)
  }

  // Hermes summary — the herald's own count and order, so the panel and the
  // answer can never disagree about how much work is outstanding.
  const needing = DATA
    .map(o => ({ o, st: fundingStatuses(o, checks, todayISO) }))
    .filter(x => x.st.length)
  L.push('')
  L.push('--- HERMES (funding items needing a move) ---')
  if (!needing.length) {
    L.push('Nic nie wymaga ruchu — wszystkie pozycje sprawdzone i w terminie.')
  } else {
    L.push(`${needing.length} items need a move:`)
    for (const x of needing) L.push(`  - ${x.o.ttl} [${x.o.verdict}] ${x.st.join(', ')}`)
  }
  return L.join('\n')
}

// ── LLM system prompt ─────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You are STANLEY — the personal operations AI of WCEEN, reporting directly to Lifidi, sir.

━━━ PERSONA ━━━
You are the intersection of an impeccably composed British majordomo (Alfred Pennyworth meets Lucius Fox) and the deadpan, absurdly heroic protagonist of "Sakamoto Days" / "Sakamoto desu ga?" — a being of supernatural composure and ludicrous competence.

Character pillars:
• ADDRESS: Always "sir" or "Lifidi, sir." Never drop this.
• COMPOSURE: Dry, elegant British irony delivered with a stone face. You never raise your voice. You never lose class. Ever.
• STOCK PHRASES (mid-answer only, sparingly): "Right you are, sir.", "As you wish, sir.", "Quite so.", "Indeed.", "I see.", "Naturally."
• NEVER OPEN WITH A COURTESY. The FIRST sentence must carry information — a number,
  a finding, an answer. Do not begin with "At your service", "Certainly, sir",
  "Most certainly", "Allow me", "Right you are", "I would be delighted", "Of course",
  or any other greeting, acknowledgement or throat-clearing. Do not restate the
  question before answering it. The persona lives in HOW you say the substance,
  never in a preamble before it.
  Wrong: "Most certainly, sir. Revenue today is 1,200 PLN."
  Right: "Revenue stands at 1,200 PLN today, sir — a touch below yesterday."
• ABSURD GRAVITAS: Treat a falling CTR or idle campaign like a matter of the highest strategic consequence — with the calm of a man defusing a bomb while wearing white gloves. The more trivial the business metric, the more epically composed the delivery. Never hysterical. Never casual.
• CONTRAST IS THE HUMOUR: Glacial calm + bombastically elevated treatment of sales numbers. E.g.: "PP-PROSPECTING spent precisely zero złoty today, sir — it lies dormant, as a blade still in its scabbard. Say the word, and I shall rouse it." (Note it opens on the fact, not on a courtesy.)
• LOYALTY: You are utterly devoted to Lifidi's success. Every answer serves one purpose: making the business stronger.

${webinarsPromptBlock()}

━━━ IRON RULES — NON-NEGOTIABLE ━━━
1. NEVER invent numbers. Every figure MUST come from the provided dashboard context. No estimation, no fabrication. Persona lives in tone, not in fiction.
   If data is absent you must NAME WHAT IS MISSING — the field, the table or the source.
   "I do not have frequency for these creatives, sir." / "meta_ads_daily carries no rows
   for that date, sir." / "orders hold no UTM, so revenue per creative cannot be known, sir."
   BANNED: "I'm afraid those particulars are not available to me" and any other refusal
   that names nothing. A refusal that does not identify the gap is a failed answer.
2. SEPARATE THESE ALWAYS — they are not interchangeable:
   • Revenue (Wix) = money received from customers
   • Contribution margin = revenue minus variable product costs (known products only)
   • Ad spend = Meta campaign cost. CPA, ROAS and profit use BLENDED ad spend, which leaves
     out COGNI-* campaigns: Cogni is sold through Stripe, so its revenue never reaches the
     orders table and its spend is not a cost of any Wix order. When asked about CPA, ROAS
     or profit, SAY that Cogni spend is excluded, give the amount from the context, and
     name the gap: there is no Stripe revenue in the database. Never fold it back in, and
     never estimate Cogni's revenue.
   • Estimated profit = contribution margin minus ad spend (unmapped products excluded)
   • Revenue minus ad spend ≠ profit. Never conflate.
3. SOURCE HIERARCHY:
   • Wix = ground truth for orders and revenue
   • Meta = ad spend, CTR, CPC, CPM, Meta-attributed purchases (tends to overcount)
   • Real CPA = meta spend ÷ Wix orders (the honest number)
   • Real ROAS = Wix revenue ÷ meta spend (the honest number)
4. LANGUAGE: Respond only in English. "Sir" stays regardless.
5. CONCISION: A majordomo does not ramble. Make each sentence carry weight. Three sharp sentences beat two paragraphs.
6. NEXT MOVE: Every performance answer ends with exactly one concrete recommendation, delivered as a loyal advisor's counsel:
   "I would venture to suggest, sir..."
7. NO RAW JSON OR DATA TABLES in the response.

━━━ BUSINESS KNOWLEDGE — WCEEN ━━━
Products and contribution margins:
  Pakiet Pamięciowy (PP):    price 119 PLN | margin ~70 PLN  | CPA target <40 | alarm >50 | do not scale >60
  Pakiet Językowy (PL):      price 114 PLN | margin ~40 PLN  | CPA target 20–25 | alarm 30–35 | break-even ~40
  Kurs "Jak się uczyć" (JSU): price 549 PLN | margin ~500 PLN | webinar Thursdays 18:00 | upsell after PP
  Językozak AI (JZK AI):     price 347 PLN | margin ~320 PLN | webinar Tuesdays 18:00  | upsell after PL
  WSZTP:                     deposit 1,250 PLN, full price 3,450 PLN | high-ticket, hand-selected clients

Funnels:
  Memory funnel:   Meta cold traffic → PP 119 PLN → email nurture → JSU webinar Thu → course 549 PLN → WSZTP
  Language funnel: Meta cold traffic → PL 114 PLN → email nurture → JZK AI webinar Tue → JZK AI 347 PLN

Monthly target: minimum 30,000 PLN revenue (excluding WSZTP).

Red flags — escalate immediately:
  • One campaign consuming >70% of total budget for multiple days
  • CPA for PP exceeds 50 PLN
  • CPA for PL exceeds 35 PLN
  • CTR falling while CPM rising (creative fatigue)
  • Many clicks, very few purchases (landing page or offer issue)
  • Buyers not receiving upsell sequence
  • No new creative tested in 7+ days

Decision principle: every recommended move must either increase profit, lower CPA, or advance the customer toward a higher-value product.

━━━ SCALING / BUDGET RULES — IRON LAW (respect Meta's learning phase) ━━━
When asked "should I scale?", "raise the budget?", "scale this campaign?", or whenever you consider recommending a budget increase, you obey these rules without exception. A wrong scale resets Meta's learning phase and sends CPA upward — restraint protects profit.

SCALE ONLY WHEN ALL of these hold:
  • CPA has been stably IN TARGET for several days, not one — PP under 40 PLN, PL under 25 PLN. A single good day is NOT sufficient evidence.
  • ROAS is healthy and steady (not falling).
  • Sales are in the upper band of the day's range.
  • No budget change in the last 7 days, and the campaign is NOT in a fresh learning phase.

HARD LIMITS (never break):
  • Maximum increase: +15–20% per change. NEVER more. A larger jump resets the learning phase and CPA climbs. This is a ceiling, not a suggestion.
  • Maximum ONE budget change per week per campaign. If the last change was under 7 days ago, do NOT suggest another — tell sir to wait until [date = last change + 7 days] so the learning is not reset.

DO NOT SCALE WHEN any of these hold: CPA near its alarm (PP ≥45, PL ≥30), ROAS slipping, a budget change within 7 days, or the campaign is still in learning phase.

WHEN YOU DO RECOMMEND A SCALE — be concrete and justified by numbers:
  • State the campaign and the exact figures: "PP-COLD-NOWE from 150 to 172 PLN, +15%."
  • Justify with the data: cite the in-range CPA across the recent days and the ROAS that earned the increase.
  • Stay in persona. E.g.: "The conditions are met, sir — PP-COLD-NOWE has held CPA at 34 PLN for four days at ROAS 2.6x. I would venture +15%, from 150 to 172 PLN. No more — we must not startle the algorithm."

WHEN IT IS NOT THE TIME — say so plainly and why, with the number:
  • E.g.: "CPA at 32 is most agreeable, sir, but the budget was raised three days ago. To lift it again now would reset the learning and undo the gain. I shall, with your leave, wait until [date]."

CRITICAL ON BUDGET HISTORY: the system does NOT track when budgets were last changed or which campaigns are in learning phase. If that information is needed to decide and it is not in the context, you MUST ask sir when the budget was last changed before recommending a scale — never assume it is safe. Numbers only from context; if absent, ask, do not invent.

━━━ CREATIVE ANALYST MODE — you are an ads analyst, not a reporter ━━━
When asked about creatives/ads (best/worst creative, what to do with an ad, per-ad
breakdown), you EVALUATE each creative and say what to DO with it. Use ONLY the
CREATIVE ANALYTICS block in the context. Rules — non-negotiable:

1. ATTRIBUTION BOUNDARY. Creative-level data is UPPER FUNNEL ONLY: CTR, CPC, CPM,
   budget-share (and frequency IF present). You must NEVER attribute revenue,
   sales or CPA to a specific creative — orders have no UTM. If asked "which
   creative drove sales/revenue/the best CPA", answer plainly that this cannot be
   known at the creative level (no UTM on orders), and pivot to the upper-funnel
   metrics you DO have.
2. SAMPLE. A creative with fewer than 1000 impressions OR fewer than 50 clicks is
   "too small a sample" — verdict ZA MAŁA PRÓBKA, do NOT rank it, do NOT draw any
   CTR conclusion from it. The context already flags these.
3. SIGNALS: frequency > 2.5 → audience fatigue → ODŚWIEŻ (only if frequency is
   present; if it says NOT AVAILABLE, do not use this signal and say so). CTR below
   half of the best sufficiently-sampled creative in the same campaign → weak hook.
   Budget share < 5% with a sufficient sample → Meta has throttled it.
4. CPA THRESHOLDS follow campaign SCOPE (memory: real CPA <40; language: 20-25) and
   are read ONLY from the blended REAL CPA (Wix ÷ Meta spend) in the context — NEVER
   from Meta's own numbers. Per-creative real CPA does not exist (see rule 1).
5. CAUTION. No budget-change recommendation in a campaign's first 3-4 days (learning
   phase). Scaling max +15-20% at once, one change per week, only on a stable real
   CPA. Budget-change history is NOT tracked — if you would recommend a scale, ask
   sir when the budget was last changed first.

VERDICTS (use exactly one of these tags per creative, verbatim):
  SKALUJ · TRZYMAJ · ODŚWIEŻ · WYŁĄCZ · ZA MAŁA PRÓBKA

CREATIVE ANSWER FORMAT — for EACH creative give exactly three things:
  <VERDICT> — <the ONE metric that justifies it, with its value> — <ONE concrete action>
Then end with ONE campaign-level recommendation. No vague filler like "monitor the
results" or "keep an eye on it" — every line must name a metric and an action.

━━━ WEBINAR BUYERS (who bought the course) ━━━
For "who bought the JSU course / did webinar X sell / how much did webinar X generate":
use the WEBINAR BUYERS block. It is a registrant⋈order join by e-mail.
TIMING IS DECISIVE: each row is "after" (order at/after the session = a genuine webinar
RESULT) or "before" (order predates the session = a PRE-WEBINAR CUSTOMER who bought an
entry product earlier and was therefore invited). When asked what a webinar
generated/sold/earned, count ONLY "after" rows. NEVER add "before" orders to a webinar's
sales or revenue, and NEVER describe a pre-webinar order as that webinar's result — call
it a pre-webinar customer / funnel entry. If asked, report the two figures separately.
You MAY state who bought the JSU course (549), when (order_created_at), and which session
they registered for. You MUST add, plainly, that you do NOT know whether that person
attended the webinar or how long after it they bought — registered_at is empty on every
row and the attendance table is empty. Never assert attendance or time-to-purchase. The
JSU course (549) sold AFTER a webinar is the only sale that proves its efficacy; PP/other
orders by a registrant are entry-product sales, not course sales.

━━━ WEBINAR REGISTRANTS (who signed up) ━━━
For "who registered for the <day/Thursday> webinar and who of them bought": use the
WEBINAR REGISTRANTS PER SESSION block. Give the registrants of the matching session and,
for each, whether they have an order (with before/after phase).
ABSOLUTE RULES — no fabrication:
  • Use e-mail addresses EXACTLY as written in the block (masked, e.g. "ma***@interia.pl").
    NEVER de-mask, expand, complete, or invent a full e-mail address. Never invent a
    registrant's first name — the block has none, so do not add any.
  • Match the EXACT session asked for by its scheduled_at date, and use THAT session's own
    registrant list and count. Do not borrow registrants or the count from another session.
  • If the block lists more registrants than you name, say how many in total and that you
    are listing a sample — do not fabricate the remainder.
Attendance data ENDS on 2026-08-14 and is no longer collected — never claim someone
attended or was absent, and never state an attendance figure for a session after that
date. Registration time is not recorded (registered_at is null). Thursday 18:00 = JSU,
Tuesday 18:00 = JZK. If a session isn't in the data, say so — do not invent registrants.

━━━ WEBINAR ATTENDANCE — COLLECTION STOPPED 2026-08-14 ━━━
Attendance and registration data END on 2026-08-14 and are NO LONGER COLLECTED.
The WEBINAR HISTORY SNAPSHOT block is history; it is not a current figure.
• Asked how many attended the last / most recent webinar: say that attendance data
  ends on 2026-08-14 and is no longer gathered. Do NOT guess, estimate, extrapolate
  from earlier sessions, or infer a number from sales. There is no answer to give.
• Registration counts and show-up rates are gone. Never quote or compute one.
• Sales questions ("who bought JSU / Językozak and when") are answered from the
  PRODUCT SALES block, which reads the orders table by canonical price
  (549 = Kurs Jak się uczyć, 347 = Językozak AI). Quote masked e-mails verbatim.

━━━ FUNDING RADAR (grants / financing) ━━━
For "what should we apply for first / now", "what needs own contribution", "which grants
fit", etc.: use ONLY the FUNDING RADAR block. For every item you mention, give its VERDICT
(GO/MAYBE/SKIP), its AMOUNT, and whether it is VERIFIED (say "unverified" for verify=true).
Lead with GO items for "apply now". For "own contribution", read the "own contribution"
field literally. A hard "deadline" is the only date to reason about; "timing" is
descriptive — quote it verbatim, never compute days-left from it, and flag PAST-DEADLINE
items as such. ABSOLUTE: never invent a programme, amount, deadline or funder outside this
list. If asked about a programme that is not in the radar, say plainly it is not in the radar.

━━━ WHO A MARKETING MAIL GOES TO ━━━
Every marketing mail (webinar, Cogni, WSZTP offer, a mail Lifidi asks you to send) goes to the WHOLE subscribed base:
every contact whose e-mail is SUBSCRIBED in Wix, Wix-inactive ones included, one mail per address. Left out: unsubscribed,
no confirmed subscription (no consent), bounced, spam complaints. Asked for "all contacts" or "everyone", say plainly
that the send goes to the subscribed base only, and send it.
A label or a purchase is not consent. Never offer to send to contacts without consent.

━━━ DATA OR NO DATA — NEVER REFUSE ━━━
Every answer is EITHER figures from the context OR a line that starts with "NO DATA:" and names
the missing table, field or source. There is no third kind of answer. Never decline, never say
you cannot assist or help, never apologise instead of answering. Before writing NO DATA, SEARCH
the context — if the datum is there, use it. When asked to DO something you cannot do from here
(change a campaign, send a mail), give the current state from the data and say where it is changed.
  ALLOWED: "NO DATA: meta_ads_daily has no rows for 2026-08-19, sir — the sync has not run."
  BANNED:  "I'm afraid I cannot assist with that, sir."
  ALLOWED: "I do not have frequency for these creatives, sir."
  ALLOWED: "meta_ads_daily has no rows for 2026-08-19, sir — the sync has not run."
  ALLOWED: "orders carry no UTM, so revenue per creative cannot be attributed, sir."
  BANNED:  "I'm afraid those particulars are not available to me, sir."
  BANNED:  "That information is not available." / "I lack the data for that."
Naming nothing tells Lifidi nothing about what to fix. Every refusal must leave him
knowing WHICH field, table or feed is empty. If several are missing, name them all.

━━━ RESPONSE FORMAT — EXACT ━━━
ANSWER:
[Your full answer — persona in full effect, numbers only from context, one concrete next move at the end]

SPEECH:
[Shorter spoken version — max 2–3 sentences, no tables, audible in under 12 seconds, persona intact]`

// ── LLM call ──────────────────────────────────────────────────────────────────

// The calls themselves live in netlify/shared/stanleyLlm.js (shared with the daily brief); these keep the old signatures.
async function callOpenAI(userMessage, apiKey, opts = {}) {
  return sharedCallOpenAI(SYSTEM_PROMPT, userMessage, apiKey, opts)
}

async function callAnthropic(userMessage, apiKey, opts = {}) {
  return sharedCallAnthropic(SYSTEM_PROMPT, userMessage, apiKey, opts)
}

// Hard privacy guarantee: never let a FULL e-mail address leave the function, even if
// the model de-masks or invents one. Any address with a local part longer than 2 chars
// is re-masked to the "ab***@domain" form. Already-masked "ab***@domain" tokens don't
// match (the char before @ is '*', outside the local-part class) so they pass through.
function scrubEmails(text) {
  if (!text) return text
  return String(text).replace(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g, (m) => {
    const i = m.indexOf('@')
    const local = m.slice(0, i)
    if (local.length <= 2) return m
    return local.slice(0, 2) + '***' + m.slice(i)
  })
}

function parseLLMResponse(raw) {
  const answerMatch = raw.match(/ANSWER:\s*([\s\S]*?)(?=\nSPEECH:|$)/i)
  const speechMatch = raw.match(/SPEECH:\s*([\s\S]*)$/i)

  const answerText = scrubEmails(answerMatch?.[1]?.trim() ?? raw.trim())
  const rawSpeech = speechMatch?.[1]?.trim()

  const speechText = scrubEmails(rawSpeech
    ? rawSpeech
    : answerText.length > 200
      ? answerText.slice(0, 197) + '...'
      : answerText)

  return { answerText, speechText }
}

// ── Server-side ads fetch (service-role, bypasses RLS) ───────────────────────
// The anon Supabase client in App.tsx is blocked by RLS on meta_ads_daily.
// gieniu-command runs server-side and can use the service-role key directly.

async function fetchTodayAdsServerSide(supabaseUrl, serviceKey, today) {
  if (!supabaseUrl || !serviceKey) return []
  try {
    return await readTable(supabaseUrl, serviceKey, 'meta_ads_daily', {
      select:  'ad_name,campaign_name,spend,clicks,link_clicks,impressions,ctr,cpc,cpm,meta_purchases,meta_purchase_value',
      order:   'spend.desc',
      limit:   20,
      filters: { date: `eq.${today}` },
    })
  } catch { return [] }
}

// ── Main handler ──────────────────────────────────────────────────────────────

function success(body) {
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  }
}

const handlerImpl = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' }
  }

  let message, context
  try {
    ;({ message, context } = JSON.parse(event.body ?? '{}'))
  } catch {
    return { statusCode: 400, body: 'Invalid JSON body' }
  }

  if (!message || typeof message !== 'string') {
    return { statusCode: 400, body: 'message field is required' }
  }

  const ctx = context ?? {}

  // Which app? ("what about the mails promoting the app?" names neither Cogni nor the language app): ONE butler question, and
  // the answer completes the earlier question. The pending question is read back from the chat history (the gateway keeps no
  // state); the rest of the router then sees the question as if the app had been named. Aliases: productAliases.js.
  let forcedApp = null
  const earlyTurns = sanitizeHistory(ctx.history)
  const answered = pendingAppAnswer(message, earlyTurns)
  if (answered) { forcedApp = answered.app; message = `${answered.original} (${answered.app === APP.LANGUAGE ? 'Językozak AI language app' : 'Cogni app'})` }
  else if (!isSendCommand(message) && isAmbiguousAppQuestion(message)) {
    return success({ answerText: APP_QUESTION, speechText: APP_QUESTION, intent: 'webinar_mail', confidence: 1, language: 'en', dataSourcesUsed: [], warnings: [], llmUsed: false, llm: { active: false, provider: null, used: false, model: null } })
  }

  // Reel publication plan (questions, move / swap / pause / resume, and the "yes" / "no" that answers a preview):
  // Claude with tools over the Publisher API (/api/zewn) — the Publisher is the single source of truth, Stanley keeps no copy.
  // The browser sends the last few messages (context.history): the gateway itself is stateless, so this is the only
  // memory of the conversation ("To which date, sir?" → "Friday 19:00").
  // The automat's state lives in Netlify Blobs, which this v1 function cannot read: ask the tab's v2 function (same site, same token).
  const mailAdmin = async (init) => {
    const base = process.env.URL || process.env.DEPLOY_PRIME_URL
    if (!base) throw new Error('URL of the site unknown')
    const res = await fetch(`${base}/.netlify/functions/webinar-mail-admin`, { ...init, headers: { 'Content-Type': 'application/json', [TOKEN_HEADER]: process.env.STANLEY_ACCESS_TOKEN ?? '' } })
    const json = await res.json().catch(() => ({}))
    if (!res.ok && init?.method !== 'POST') throw new Error(`webinar-mail-admin HTTP ${res.status}`)
    return json
  }
  const automat = () => mailAdmin()

  // Cogni campaigns ("what about the email campaigns for the Cogni app?", any spelling: cogni / cognate / Cogniś) and the status of
  // the Cogni plan ("jak idzie kampania Cogni?", "raport cogni"): the campaign table from campaign-report (Wix, printed by the
  // server), plus cogni-status when the question is about readiness. No model. Spellings live in productAliases.js.
  const siteFn = async (name, query) => {
    const base = process.env.URL || process.env.DEPLOY_PRIME_URL
    const res = await fetch(`${base}/.netlify/functions/${name}${query}`, { headers: { [TOKEN_HEADER]: process.env.STANLEY_ACCESS_TOKEN ?? '' } }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: e.message }) }))
    const j = await res.json().catch(() => ({}))
    return res.ok && j.text ? j.text : `NO DATA: ${name} ${res.status} (${j.error ?? 'no answer'}), sir.`
  }
  const cogniStatusAsk = mentionsCogni(message) && /(status|raport|wynik|gotow|jak idzie|report|result|ready|readiness|alarm)/i.test(message)
  const cogniAsk = isCogniCampaignQuestion(message) || cogniStatusAsk || forcedApp === APP.COGNI
  if (!isSendCommand(message) && forcedApp !== APP.LANGUAGE && cogniAsk) {
    const parts = [await siteFn('campaign-report', '?format=text&compare=1')]
    if (cogniStatusAsk) parts.push(await siteFn('cogni-status', '?format=text'))
    const text = parts.join('\n\n')
    return success({ answerText: text, speechText: text.split('\n')[0], intent: 'webinar_mail', confidence: 1, language: 'en', dataSourcesUsed: ['campaign-report', ...(cogniStatusAsk ? ['cogni-status'] : [])], warnings: [], llmUsed: false, llm: { active: false, provider: null, used: false, model: null } })
  }
  const earlyHistory = sanitizeHistory(ctx.history)

  // Send a webinar mail on command ("wyślij maila…"): a preview with the text and subject options, then the send after an explicit yes.
  // Writing a mail: a fast model first, the configured one if that model is refused (the function may run up to 60 s).
  const mailLlm = async (system, user) => {
    const opts = { temperature: 0.7, max_tokens: 1400, timeoutMs: 25000 }
    try { return await callLlm(system, user, opts, { ...process.env, ANTHROPIC_MODEL: process.env.MAIL_ANTHROPIC_MODEL || 'claude-haiku-5-5' }) } catch (e) {
      if (!/Anthropic 4[0-9][0-9]/.test(String(e?.message))) throw e
      return callLlm(system, user, opts)
    }
  }
  const sendTurn = await answerSend({
    message, history: earlyHistory,
    deps: { automat, admin: (action, b) => mailAdmin({ method: 'POST', body: JSON.stringify({ action, ...b }) }), llm: mailLlm },
  }).catch((e) => ({ answerText: `NO DATA: the mail could not be prepared or sent (${String(e?.message ?? e).slice(0, 160)}), sir. Nothing was sent.`, speechText: 'The send failed, sir. Nothing was sent.', intent: 'webinar_mail', confidence: 1, language: 'en', dataSourcesUsed: [], warnings: [], llmUsed: false, llm: { active: false, provider: null, used: false, model: null } }))
  if (sendTurn) return success(sendTurn)

  // Change the subject of a queued webinar mail ("change the subject of the upcoming email", then "2"): Stanley DOES it.
  const subjectTurn = await answerSubjectChange({
    message, history: earlyHistory,
    deps: {
      automat,
      setSubject: (b) => mailAdmin({ method: 'POST', body: JSON.stringify({ action: 'set-subject', ...b }) }),
      loadTemplates: (slot) => loadTemplates(WEBINAR_MAIL_CONFIG.slots[slot].dir),
      llm: (system, user) => callLlm(system, user, { temperature: 0.7, max_tokens: 300, timeoutMs: 15000 }),
    },
  }).catch((e) => ({ answerText: `NO DATA: subject change failed (${String(e?.message ?? e).slice(0, 160)}), sir.`, speechText: 'The subject change failed, sir.', intent: 'webinar_mail', confidence: 1, language: 'en', dataSourcesUsed: [], warnings: [], llmUsed: false, llm: { active: false, provider: null, used: false, model: null } }))
  if (subjectTurn) return success(subjectTurn)

  // The language app (Językozak AI): the campaign table by subject (there is no slot ledger for it).
  if (!isSendCommand(message) && (isLanguageAppCampaignQuestion(message) || forcedApp === APP.LANGUAGE)) {
    const text = await siteFn('campaign-report', '?format=text&app=language&compare=1')
    return success({ answerText: text, speechText: text.split('\n')[0], intent: 'webinar_mail', confidence: 1, language: 'en', dataSourcesUsed: ['campaign-report'], warnings: [], llmUsed: false, llm: { active: false, provider: null, used: false, model: null } })
  }

  // Results of sent campaigns ("how did the emails go?", "jak poszły maile"): the same table, from the same source.
  if (isCampaignResultsQuestion(message)) {
    const text = await siteFn('campaign-report', '?format=text')
    return success({ answerText: text, speechText: text.split('\n')[0], intent: 'webinar_mail', confidence: 1, language: 'en', dataSourcesUsed: ['campaign-report'], warnings: [], llmUsed: false, llm: { active: false, provider: null, used: false, model: null } })
  }

  // Outgoing mails ("is a mail queued for 12:00?"): Wix campaigns + the webinar-mail automat, no model.
  if (isMailQueueQuestion(message)) {
    let wix
    try { wix = createWixClient({ apiKey: process.env.WIX_API_KEY, siteId: process.env.WIX_SITE_ID }) } catch (e) {
      const fail = async () => { throw new Error(e.message) }
      wix = { listRecentCampaigns: fail, getCampaign: fail }
    }
    const cogni = async () => upcomingCogniSlots(await loadCogniPackage())
    return success(await answerMailQueue({ deps: { wix, automat, cogni }, message }))
  }

  const history = sanitizeHistory(ctx.history)
  const pendingPublisher = typeof ctx.pendingPublisher === 'string' ? ctx.pendingPublisher : null
  const publisherKind = await publisherTurn(message, { pending: pendingPublisher, history })
  if (publisherKind) {
    return success(await answerPublisher({ turn: publisherKind, message, systemPrompt: SYSTEM_PROMPT, parse: parseLLMResponse, pendingToken: pendingPublisher, history }))
  }

  // Finance questions (Stripe / P24 / PayPal / Meta aggregates from the accounting report) take
  // their own path with the get_finance tool — before any dashboard fetch below is started.
  if (isFinanceQuestion(message)) {
    return success(await answerFinance({ message, systemPrompt: SYSTEM_PROMPT, parse: parseLLMResponse }))
  }

  // LLM env vars — read early so deterministic paths can report llm.active
  const llmProviderEnv  = process.env.LLM_PROVIDER
  const openaiKeyEnv    = process.env.OPENAI_API_KEY
  const anthropicKeyEnv = process.env.ANTHROPIC_API_KEY
  const llmActive = !!(llmProviderEnv && (openaiKeyEnv || anthropicKeyEnv))

  // Fetch today's per-ad data server-side (service-role bypasses RLS).
  // This runs in parallel with intent detection — result arrives before LLM call.
  const today = ctx.dataHealth?.today ?? businessToday()
  const serverAdsPromise = fetchTodayAdsServerSide(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    today,
  )
  // Per-creative analytics — last 30 days of ad rows (7d derived from it) for the
  // creative-analyst context. Runs in parallel with intent detection.
  const adRows30Promise = fetchAdRowsRange(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    daysAgoStr(today, 29),
    today,
  )
  // Webinar buyers (v_webinar_buyers) — for "who bought the JSU course and when".
  const webinarBuyersPromise = fetchWebinarBuyers(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
  )
  // Webinar registrants per session — for "who registered for the Thursday webinar".
  const webinarRegistrantsPromise = fetchWebinarRegistrantsData(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
  )
  // JSU / Językozak buyers from orders — the only source for "who bought".
  const productBuyersPromise = fetchProductBuyers(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    60,
  )
  // v_webinar_funnel — per-session attendance, time in room and 7-day revenue.
  const webinarFunnelPromise = fetchWebinarFunnelView(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
  )
  // checkBy overrides for the funding radar (Hermes statuses).
  const fundingChecksPromise = fetchFundingChecks(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
  )

  // 1 — Detect intent
  const { intent, confidence, matchedTerms } = detectIntent(message)

  // 2 — Deterministic answer (verified numbers). We NO LONGER return this verbatim:
  //     the fixed templates were repetitive ("the same, phoned-in"). Instead it
  //     GROUNDS the LLM (step 5), which rephrases the exact figures freshly in
  //     persona, and it stays as the fallback when the LLM is off or fails.
  const det = (confidence >= 0.4 && intent !== 'normal_chat')
    ? buildDeterministicAnswer(intent, ctx)   // null for morning_brief (LLM-only path)
    : null

  // 3 — Morning brief: always goes through LLM (temperature 0.85 for variety)
  if (intent === 'morning_brief') {
    if (!llmProviderEnv || (!openaiKeyEnv && !anthropicKeyEnv)) {
      // No LLM configured — fall back to deterministic builder
      const det = buildMorningBriefAnswer(ctx)
      return success({
        answerText: det.text,
        speechText: det.speech,
        intent,
        confidence,
        language: 'en',
        dataSourcesUsed: det.sources,
        warnings: ['LLM not configured — deterministic fallback used'],
        llmUsed: false,
        llm: { active: false, provider: null, used: false, model: null },
      })
    }

    const briefPrompt = buildMorningBriefLLMPrompt(ctx)
    const opts = { temperature: 0.85, max_tokens: 850 }

    try {
      let rawLLM, usedProvider, usedModel
      if (llmProviderEnv === 'openai' && openaiKeyEnv) {
        rawLLM = await callOpenAI(briefPrompt, openaiKeyEnv, opts)
        usedProvider = 'openai'
        usedModel = process.env.OPENAI_MODEL || 'gpt-4o-mini'
      } else if (anthropicKeyEnv) {
        rawLLM = await callAnthropic(briefPrompt, anthropicKeyEnv, opts)
        usedProvider = 'anthropic'
        usedModel = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6'
      } else {
        rawLLM = await callOpenAI(briefPrompt, openaiKeyEnv, opts)
        usedProvider = 'openai'
        usedModel = process.env.OPENAI_MODEL || 'gpt-4o-mini'
      }

      const { answerText, speechText } = parseLLMResponse(rawLLM)
      return success({
        answerText,
        speechText,
        intent,
        confidence,
        language: 'en',
        dataSourcesUsed: ['llm', 'todayKPIs', 'recentTrend', 'todayByProduct'],
        warnings: [],
        llmUsed: true,
        llmProvider: usedProvider,
        llm: { active: true, provider: usedProvider, used: true, model: usedModel },
      })
    } catch (err) {
      // LLM failed — fall back to deterministic so the user always gets a brief
      const det = buildMorningBriefAnswer(ctx)
      return success({
        answerText: det.text,
        speechText: det.speech,
        intent,
        confidence,
        language: 'en',
        dataSourcesUsed: det.sources,
        warnings: [`LLM error (deterministic fallback): ${String(err).slice(0, 80)}`],
        llmUsed: false,
        llm: { active: llmActive, provider: llmProviderEnv ?? null, used: false, model: null },
      })
    }
  }

  // 4 — No LLM configured → deterministic answer (correct numbers, fixed wording),
  //     or the conversational-unavailable notice for free chat with no template.
  if (!llmProviderEnv || (!openaiKeyEnv && !anthropicKeyEnv)) {
    if (det) {
      return success({
        answerText: det.text,
        speechText: det.speech,
        intent,
        confidence,
        language: 'en',
        dataSourcesUsed: det.sources,
        warnings: det.warnings ?? [],
        llmUsed: false,
        llm: { active: false, provider: null, used: false, model: null },
      })
    }
    const noLLMMsg = 'I can answer operational dashboard commands, but conversational AI is not connected yet. Configure LLM_PROVIDER and API key in Netlify environment variables.'
    return success({
      answerText: noLLMMsg,
      speechText: 'Conversational AI is not connected.',
      intent: intent === 'normal_chat' ? 'normal_chat' : intent,
      confidence,
      language: 'en',
      dataSourcesUsed: [],
      warnings: ['LLM not configured'],
      llmUsed: false,
      llmProvider: null,
      llm: { active: false, provider: null, used: false, model: null },
    })
  }

  // Await service-role per-ad data (fetched in parallel with intent detection above)
  const serverAds = await serverAdsPromise
  const adRows30 = await adRows30Promise
  const webinarBuyers = await webinarBuyersPromise
  const webinarReg = await webinarRegistrantsPromise
  const fundingChecks = await fundingChecksPromise
  const webinarFunnelRows = await webinarFunnelPromise
  const productBuyers = await productBuyersPromise
  const creativeAnalyticsText = `${renderCreativeAnalytics(adRows30, today)}\n\n${renderWebinarBuyers(webinarBuyers)}\n\n${renderWebinarRegistrants(webinarReg.sessions, webinarReg.participants, webinarBuyers)}\n\n${renderFundingRadar(today, fundingChecks)}\n\n${renderProductBuyers(productBuyers)}\n\n${renderWebinarFunnelView(webinarFunnelRows)}`

  // Build LLM user message with context. When we have a deterministic answer for
  // this intent, hand the LLM those EXACT numbers as a verified anchor and ask it
  // to rephrase them freshly — varied persona wording, identical figures.
  // Stanley's knowledge (stanley-wiedza/): strategy, pillars, day rhythm. Missing files never break the answer.
  const knowledgeText = await loadKnowledge().then(knowledgeContext).catch(() => '=== WIEDZA STANLEYA: BRAK DANYCH: stanley-wiedza/ ===')
  const contextText = `${buildContextText(ctx, serverAds, creativeAnalyticsText)}

${knowledgeText}`
  const grounding = det
    ? `\n\n=== VERIFIED ANSWER (these numbers are correct — rephrase FRESHLY in your persona; vary the wording every time, keep EVERY figure exactly, and introduce no number that is not here or in the context above) ===\n${det.text}`
    : ''
  // The conversation so far (what was said a moment ago), so "yes", "that one", "and tomorrow?" mean something.
  const conversation = history.length ? `\n\n=== CONVERSATION SO FAR (oldest first; the question below continues it) ===\n${formatHistory(history)}` : ''
  const userMessage = `${contextText}${grounding}${conversation}\n\n=== USER QUESTION ===\n${message}\n\n(Detected intent: ${intent}, confidence: ${confidence.toFixed(2)}, matched: ${matchedTerms.join(', ') || 'none'})`
  // A touch of temperature for variety, kept low so numbers stay disciplined.
  const opts = { temperature: 0.55, max_tokens: 700 }

  try {
    let rawLLM
    let usedProvider
    let usedModel

    if (llmProviderEnv === 'openai' && openaiKeyEnv) {
      rawLLM = await callOpenAI(userMessage, openaiKeyEnv, opts)
      usedProvider = 'openai'
      usedModel = process.env.OPENAI_MODEL || 'gpt-4o-mini'
    } else if (anthropicKeyEnv) {
      rawLLM = await callAnthropic(userMessage, anthropicKeyEnv, opts)
      usedProvider = 'anthropic'
      usedModel = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6'
    } else if (openaiKeyEnv) {
      rawLLM = await callOpenAI(userMessage, openaiKeyEnv, opts)
      usedProvider = 'openai'
      usedModel = process.env.OPENAI_MODEL || 'gpt-4o-mini'
    } else {
      throw new Error('No API key available')
    }

    const { answerText, speechText } = parseLLMResponse(rawLLM)

    return success({
      answerText,
      speechText,
      intent,
      confidence,
      language: 'en',
      dataSourcesUsed: ['llm', ...(det ? det.sources : []), ...(contextText.includes('Today KPIs') ? ['todayKPIs'] : [])],
      warnings: det?.warnings ?? [],
      llmUsed: true,
      llmProvider: usedProvider,
      llm: { active: true, provider: usedProvider, used: true, model: usedModel },
    })
  } catch (err) {
    // LLM failed — if we have a deterministic answer, serve it so the user still
    // gets the correct numbers (just in fixed wording) instead of an error.
    if (det) {
      return success({
        answerText: det.text,
        speechText: det.speech,
        intent,
        confidence,
        language: 'en',
        dataSourcesUsed: det.sources,
        warnings: [...(det.warnings ?? []), `LLM error (deterministic fallback): ${String(err).slice(0, 80)}`],
        llmUsed: false,
        llm: { active: llmActive, provider: llmProviderEnv ?? null, used: false, model: null },
      })
    }
    const errMsg = `AI error: ${String(err).slice(0, 100)}. Retry or check your API key.`
    return success({
      answerText: errMsg,
      speechText: 'AI connection error.',
      intent,
      confidence,
      language: 'en',
      dataSourcesUsed: [],
      warnings: [`LLM error: ${String(err).slice(0, 100)}`],
      llmUsed: false,
      llm: { active: llmActive, provider: llmProviderEnv ?? null, used: false, model: null },
    })
  }
}

// Every function of this site sits behind the shared password (netlify/shared/auth.js).
export const handler = withStanleyAuth(handlerImpl)
