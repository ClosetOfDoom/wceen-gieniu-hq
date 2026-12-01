// Fetch helper for the gieniu-command Netlify function.
import type { LlmMeta } from '../types'
import { isFinanceQuestion } from '../../netlify/shared/financeIntent.js'
import { mayBePublisherTurn } from '../../netlify/shared/publisherIntent.js'
import { inPublisherConversation, type ChatMessage } from '../../netlify/shared/chatHistory.js'
import type { FinanceBlock } from '../../netlify/shared/financeBlocks.js'
import { stanleyFetch } from './stanleyAuth'
import { isTaskCommand } from '../../netlify/shared/stanleyTasks.js'

export interface TrendRow {
  date: string
  /** BLENDED — what CPA divides by. */
  meta_spend: number
  /** Kept out of blended (Cogni). */
  meta_spend_excluded?: number
  wix_orders: number
  wix_revenue: number
  real_cpa: number | null
  real_roas: number | null
  meta_purchases?: number | null
  meta_purchase_value?: number | null
}

export interface GieniuCommandContext {
  /**
   * Alarm verdicts from the one rules module (src/lib/alerts.ts), already
   * computed over WHOLE Warsaw days. Stanley reads these instead of grading a
   * single day himself — a one-day CPA is noise, and he used to flag on it.
   */
  alerts?: Array<{ severity: 'red' | 'amber' | 'none'; rule: string; message: string }>
  todayKPIs: {
    wix_orders?: number | null
    wix_revenue?: number | null
    /** BLENDED — what CPA divides by. */
    meta_spend?: number | null
    /** Kept out of blended (Cogni). */
    meta_spend_excluded?: number | null
    /** 'unavailable' = the split could not be fetched, so meta_spend may include Cogni. */
    spend_split?: 'applied' | 'unavailable' | null
    real_cpa?: number | null
    real_roas?: number | null
    date?: string | null
  } | null
  /** Last 7 days from v_daily_wix_meta_performance, newest-first */
  recentTrend?: TrendRow[]
  profitData: {
    ok: boolean
    marginBeforeAds?: number
    /** BLENDED ad spend — profit, CPA and ROAS use this. */
    adSpend?: number
    adSpendTotal?: number | null
    adSpendExcluded?: number
    adSpendExcludedCampaigns?: Array<{ campaign: string; scope: string; spend: number }>
    adSpendSplitAvailable?: boolean | null
    /** 'bez Cogni' when est. profit leaves Cogni's spend out. */
    estimatedProfitBasis?: string | null
    estimatedProfitAfterAds?: number
    estimatedProfitPerOrder?: number | null
    unknownRevenue?: number
    ordersCount?: number
  } | null
  dataHealth: {
    metaFresh: boolean
    wixFresh: boolean
    latestMetaDate: string
    latestWixDate: string
    today: string
  }
  jsuSummary: {
    bottleneck?: string
    diagnosis?: string
    totals?: {
      registered?: number
      attendees?: number
      purchases?: number
      revenue?: number
    }
    rates?: {
      attendance_rate?: number | null
      purchase_rate?: number | null
    }
  } | null
  topCampaigns: {
    name: string
    ad_name?: string
    spend: number
    clicks: number
    link_clicks: number
    impressions: number
    purchases: number
  }[]
  metaEfficiency?: {
    clicks: number
    link_clicks: number
    impressions: number
    spend: number
    ctr: number | null
    cpc: number | null
    cpm: number | null
  } | null
  todayByProduct?: {
    jsu_course:   { count: number; revenue: number }
    jzk_language: { count: number; revenue: number }
    memory_pack:  { count: number; revenue: number }
    unknown:      { count: number }
  } | null
  currentRoute?: string
  /** Reel Publisher: the signed preview Stanley asked Filip to confirm (sent back with his "yes"). */
  pendingPublisher?: string | null
  /** The last few messages of this conversation (the gateway is stateless; this is its only memory). */
  history?: ChatMessage[]
}

export interface GieniuCommandResult {
  /** Plain text of the answer; for finance answers generated from `blocks` (same figures), kept as the fallback. */
  answerText: string
  /** Finance answers: structured blocks (table, text, lists, comment sections) the panel renders. */
  blocks?: FinanceBlock[]
  speechText: string
  intent: string
  confidence: number
  language?: 'en' | 'pl' | 'mixed'
  dataSourcesUsed: string[]
  warnings: string[]
  llm?: LlmMeta
  // Legacy flat fields — kept for backward compat; prefer llm.used / llm.active
  llmUsed?: boolean
  llmProvider?: string
  /** Reel Publisher: a change waiting for Filip's "yes" (signed, expires in 10 minutes); null / absent = nothing waiting. */
  pendingPublisher?: string | null
  /** A mail Stanley prepared to send: the panel shows it (subject, sender, recipients, time, rendered HTML). */
  mailPreview?: import('../components/MailPreviewCard').MailPreview | null
}

const TIMEOUT_MS = 9000
// Finance questions run a tool loop (up to 6 get_finance calls) plus an analytical answer on the server: the model
// loop has a 40 s deadline there and Netlify stops synchronous functions at 60 s, so the client waits up to 52 s.
const FINANCE_TIMEOUT_MS = 52000
// Reel Publisher turns (tool loop + Publisher API on the server) get the same long wait.
// So do mail turns: writing a mail, its preview and the send (a model call + Wix) take longer than a plain answer.
const MAIL_TURN = /\b(wy[sś]l\w*|send|roześl\w*|rozesl\w*|mail\w*|e-?mail\w*|temat\w*|subject)\b/i
export function isMailTurn(message: string, history: ChatMessage[] = []): boolean {
  const last = [...history].reverse().find((m) => m.role === 'assistant')
  return MAIL_TURN.test(message) || /\[(SEND OFFER|SUBJECT OPTIONS) /.test(String(last?.content ?? ''))
}

export async function fetchGieniuCommand(
  message: string,
  context: GieniuCommandContext,
): Promise<GieniuCommandResult> {
  // Task commands ("dodaj zadanie …", "zrobione …", "co dziś?") go to the tasks store (stanley-tasks, Blobs), not to the model.
  if (isTaskCommand(message)) return fetchTaskCommand(message)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), isFinanceQuestion(message) || isMailTurn(message, context.history ?? []) || mayBePublisherTurn(message, Boolean(context.pendingPublisher) || inPublisherConversation(context.history ?? [])) ? FINANCE_TIMEOUT_MS : TIMEOUT_MS)

  try {
    const res = await stanleyFetch('/.netlify/functions/gieniu-command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, context }),
      signal: controller.signal,
    })
    if (!res.ok) {
      const body = await res.text().catch(() => res.status.toString())
      throw new Error(`gieniu-command ${res.status}: ${body.slice(0, 200)}`)
    }
    return res.json() as Promise<GieniuCommandResult>
  } finally {
    clearTimeout(timer)
  }
}

/** A task command of the Q&A, answered by stanley-tasks with the same result shape as gieniu-command. */
export async function fetchTaskCommand(message: string): Promise<GieniuCommandResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await stanleyFetch('/.netlify/functions/stanley-tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'command', message }),
      signal: controller.signal,
    })
    if (!res.ok) {
      const body = await res.text().catch(() => res.status.toString())
      throw new Error(`stanley-tasks ${res.status}: ${body.slice(0, 200)}`)
    }
    return res.json() as Promise<GieniuCommandResult>
  } finally {
    clearTimeout(timer)
  }
}
