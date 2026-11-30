import { useState, useEffect, useCallback, useRef } from 'react'
import {
  ReactionSystem,
  tryTriggerMicroSales,
  tryTriggerWebinarFull,
} from './components/ReactionSystem'
import { IntroSplash } from './components/IntroSplash'
import { PondBackground } from './components/PondBackground'
import { initAmbient, setAmbientEnabled, setAmbientPeriod } from './lib/ambient'
import { useTheme } from './hooks/useTheme'
import { KPICard } from './components/KPICard'
import { DayDigest } from './components/DayDigest'
import { StatusBadge } from './components/StatusBadge'
import { GieniuAvatar } from './components/GieniuAvatar'
import { WebinarFunnelPanel } from './components/WebinarFunnelPanel'
import { WebinarMailPanel, MailAlertLines, useWebinarMailAlerts } from './components/WebinarMailPanel'
import { MailPanel } from './components/MailPanel'
import { RevenueTrendChart } from './components/RevenueTrendChart'
import { InsightChart } from './components/InsightChart'
import { CampaignsPanel } from './components/CampaignsPanel'
import { DiagnosticsPanel } from './components/DiagnosticsPanel'
import { StanleyOwl } from './components/StanleyOwl'
import { CampaignInspector } from './components/CampaignInspector'
import { MetaWorldPanel } from './components/MetaWorldPanel'
import { GoalBar } from './components/GoalBar'
import { TodayPanel } from './components/TodayPanel'
import { BriefCard } from './components/BriefCard'
import { PushButton } from './components/PushButton'
import {
  ppOrdersGoal, revenueGoal, cpaGoal, roasGoal, MONTHLY_REVENUE_TARGET,
  daysInMonthOf, PP_ORDERS_TARGET,
} from './lib/goalProgress'
import { businessHoursSinceMidnight, businessToday } from './lib/businessDay'
import { evaluateAlerts, todayContext, ALERT_RULES, isNotifying } from './lib/alerts'
import { totalSpendOf, CREATIVE_ALARM_NOTE } from './lib/adSpend'
import { countOrdersInWindow, assessSyncHealth, SYNC_BACKLOG_DETECTOR_ACTIVE, META_WORLD_ACTIVE } from './lib/orderWindow'
import {
  fetchTodayPerformance, fetchTopAds, fetchAutomationRuns,
  fetchRecentPerformance, fetchMetaStatsToday, fetchPerformanceBetween,
  computeStatus,
  type DailyPerformance, type MetaAdDaily, type AutomationRun,
  type DataStatus, type MetaStatsToday,
} from './services/data'
import {
  loadJsuWebinarFunnel, loadJsuParticipantJourney,
  type JsuFunnelSummary, type JsuParticipantRow,
} from './services/webinarFunnel'
import { fetchOpsWeekReport, type OpsWeekReport } from './lib/opsWeekReport'
import { fetchOrdersData, type OrdersData } from './lib/ordersData'
import { fetchProfitData, mapProfitToSummary, type ProfitData } from './lib/profitData'
import {
  buildJsuWebinarReport, buildWhyCourseNotSelling, buildJsuFunnelReport,
  buildCompareJsuWebinars, buildDeliverabilityReport, buildMailingDiagnosis,
  buildAttendanceRateReport, buildWhoAttendedAndBought,
  wrapResponse,
  type JsuCommandKey,
  type GieniuResponse,
  type InsightChartSpec,
} from './brain/responses'
import { fetchCampaignRows } from './lib/campaignDiagnosis'
import { resolveIntent } from './brain/intent'
import {
  speak, stopAudio, prewarmAudio, unlockAudioPlayback, isElevenLabsPaused, resetElevenLabs,
  getAvailableVoices, selectBrowserVoice,
  resetVoiceState,
} from './voice/tts'
import { fetchGieniuCommand, type GieniuCommandContext } from './lib/gieniuCommand'
import { fetchLatestBrief, type DailyBrief } from './services/stanleyBrief'
import { HISTORY_MAX_MESSAGES, HISTORY_WINDOW_MS, type ChatMessage } from '../netlify/shared/chatHistory.js'
import { enforceRefusal } from './lib/refusalGuard'
import { textToSpeak } from './lib/financeSpeech'
import { FinanceAnswer } from './components/FinanceAnswer'
import type { FinanceBlock } from '../netlify/shared/financeBlocks.js'
import {
  startListening, type SttResult,
} from './voice/stt'
import { isSpeaking as sttIsStanleySpeaking, onSpeechChange } from './lib/speechGate'

import { RangeSwitcher } from './components/RangeSwitcher'
import { KpiDetailChart } from './components/KpiDetailChart'
import { KPI_METRICS } from './lib/kpiMetrics'
import { rangeDates, rangeSubLabel, RANGE_LABELS, type TimeRange } from './lib/timeRange'
import { buildReport } from './lib/exportReport'
import { aggregatePerf, resolveRangePerf } from './lib/rangePerf'
import { copyText } from './utils/clipboard'
import { fmtPln, fmtNum, fmtRoas, fmtPct } from './utils/format'
import { logout } from './lib/stanleyAuth'
import { useIsMobile } from './hooks/useIsMobile'

// ── Constants ─────────────────────────────────────────────────────────────────


// ── Time range (panel-wide) — aggregation helpers over the daily performance view ─

// Sum a numeric field across rows (nulls treated as 0).
// Detect queries about today's performance — only these trigger day reactions
function isDayResultQuery(q: string): boolean {
  return /\b(today|dzisiaj|morning brief|brief|how are we doing|wyniki|roas dnia|jak idzie|jak posz|podsumowanie|results|how did we do|daily|dziś)\b/i.test(q)
}

/** localStorage: the date of the brief Stanley has already said (one spoken brief per day). */
const BRIEF_SPOKEN_KEY = 'stanley.briefSpokenFor'

// ── Types ─────────────────────────────────────────────────────────────────────

type NavSection =
  | 'command-center'
  | 'campaigns'
  | 'webinars'
  | 'webinar-mails'
  | 'inbox'
  | 'diagnostics'

// Format helpers live in src/utils/format.ts so the clipboard export prints the
// SAME strings these cards print — see the note in that file.

// ── Sidebar ───────────────────────────────────────────────────────────────────

const NAV_ITEMS: { key: NavSection; icon: string; label: string }[] = [
  { key: 'command-center', icon: '⚔',  label: 'Command Center' },
  { key: 'campaigns',      icon: '📜', label: 'Campaigns'       },
  { key: 'webinars',       icon: '🎙', label: 'Webinars'        },
  { key: 'webinar-mails',  icon: '✉',  label: 'Maile webinarowe' },
  { key: 'inbox',          icon: '📥', label: 'Mail'            },
  { key: 'diagnostics',    icon: '🔬', label: 'Diagnostics'     },
]

function Sidebar({
  active, onNavigate, jsuAlert, onInstall,
}: {
  active: NavSection
  onNavigate: (s: NavSection) => void
  jsuAlert: boolean
  onInstall?: () => void
}) {
  return (
    <aside className="hud-sidebar">
      <div style={{ padding: '20px 18px 12px', borderBottom: '1px solid var(--border)' }}>
        {/* Wordmark only — the duck lives once, in the STANLEY SAYS panel */}
        <div>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: '0.92rem', fontWeight: 700, color: 'var(--gold)', letterSpacing: '0.1em' }}>
            STANLEY
          </div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.55rem', color: 'var(--muted)', letterSpacing: '0.1em', textTransform: 'uppercase' }}>
            HQ Command
          </div>
        </div>
      </div>

      <nav style={{ flex: 1, paddingTop: '8px' }}>
        <div className="nav-group-label">Operations</div>
        {NAV_ITEMS.map(item => (
          <button
            key={item.key}
            className={`nav-item${active === item.key ? ' active' : ''}`}
            onClick={() => onNavigate(item.key)}
          >
            <span className="nav-icon">{item.icon}</span>
            {item.label}
            {item.key === 'webinars' && jsuAlert && (
              <span style={{ marginLeft: 'auto', width: 6, height: 6, borderRadius: '50%', background: 'var(--orange)', flexShrink: 0, display: 'inline-block' }} />
            )}
          </button>
        ))}
      </nav>

      {onInstall && (
        <div style={{ padding: '10px 16px', borderTop: '1px solid var(--border)' }}>
          <button
            className="btn-sm"
            onClick={onInstall}
            style={{ width: '100%', fontSize: '0.72rem', color: 'var(--gold)', borderColor: 'var(--border-gold)' }}
          >
            ⬇ Install STANLEY
          </button>
        </div>
      )}

      <div style={{ padding: '14px 16px', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: '10px' }}>
        <GieniuAvatar size={52} />
        <div>
          <div style={{ fontFamily: 'var(--font-serif)', fontSize: '0.82rem', color: 'var(--gold)', fontWeight: 600 }}>Stanley</div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: 'var(--muted)', marginTop: '2px' }}>Revenue Advisor</div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.65rem', color: 'var(--teal)', marginTop: '3px', letterSpacing: '0.04em' }}>● Active</div>
        </div>
      </div>
    </aside>
  )
}

// ── Mobile bottom nav ─────────────────────────────────────────────────────────

const MOBILE_NAV_ITEMS: { key: NavSection; icon: string; label: string }[] = [
  { key: 'command-center', icon: '⚔',  label: 'Home'       },
  { key: 'campaigns',      icon: '📜', label: 'Campaigns'  },
  { key: 'webinars',       icon: '🎙', label: 'Webinars'   },
  { key: 'webinar-mails',  icon: '✉',  label: 'Maile'      },
  { key: 'inbox',          icon: '📥', label: 'Inbox'      },
  { key: 'diagnostics',    icon: '🔬', label: 'Status'     },
]

function MobileNav({ active, onNavigate, jsuAlert }: {
  active: NavSection
  onNavigate: (s: NavSection) => void
  jsuAlert: boolean
}) {
  return (
    <nav className="mobile-nav">
      {MOBILE_NAV_ITEMS.map(item => (
        <button
          key={item.key}
          className={`mobile-nav-item${active === item.key ? ' active' : ''}`}
          onClick={() => onNavigate(item.key)}
        >
          <span className="mobile-nav-icon">
            {item.icon}
            {item.key === 'webinars' && jsuAlert && (
              <span style={{ position: 'absolute', top: -2, right: -4, width: 6, height: 6, borderRadius: '50%', background: 'var(--orange)', display: 'inline-block' }} />
            )}
          </span>
          <span className="mobile-nav-label">{item.label}</span>
        </button>
      ))}
    </nav>
  )
}

// ── Top bar ───────────────────────────────────────────────────────────────────

function TopBar({
  status, loading, lastRefresh, isStale, onRefresh, theme, onToggleTheme,
  ambientOn, onToggleAmbient, onCopyReport, copyState, rangeLabel,
}: {
  status: DataStatus
  loading: boolean
  lastRefresh: Date | null
  isStale: boolean
  onRefresh: () => void
  theme: 'dark' | 'light'
  onToggleTheme: () => void
  ambientOn: boolean
  onToggleAmbient: () => void
  onCopyReport: () => void
  copyState: 'idle' | 'copied' | 'error'
  rangeLabel: string
}) {
  const [now, setNow] = useState(new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30000)
    return () => clearInterval(t)
  }, [])

  const dateStr = now.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Warsaw' })
  const timeStr = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' })

  return (
    <header className="hq-topbar">
      <div className="hq-topbar-left">
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '4px' }}>
          <h1 style={{ fontFamily: 'var(--font-display)', fontSize: '1.35rem', fontWeight: 700, color: 'var(--gold)', letterSpacing: '0.14em' }}>
            STANLEY HQ
          </h1>
          <StatusBadge status={status} />
        </div>
        <div style={{ fontFamily: 'var(--font-serif)', fontSize: '0.75rem', color: 'var(--muted)', letterSpacing: '0.1em' }}>
          Revenue &amp; Ops Command Center
        </div>
        {isStale && (
          <div className="stale-banner" style={{ marginTop: '8px' }}>
            ⚠ Meta data may be stale — no ads synced for today Warsaw time.
          </div>
        )}
      </div>

      {/* Right block: on a phone it takes the full width, the date wraps instead of being cut and the
          buttons wrap; Refresh / COPY drop their words below 480 px and keep the icon + aria-label. */}
      <div className="hq-topbar-right">
        <div className="hq-topbar-time">{timeStr}</div>
        <div className="hq-topbar-date" data-testid="topbar-date">{dateStr}</div>
        <div className="hq-topbar-actions">
          {lastRefresh && (
            <span className="hq-topbar-refreshed">
              refreshed {lastRefresh.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
          <button className="btn-sm" onClick={onRefresh} disabled={loading} aria-label="Odśwież dane" title="Odśwież dane">
            {loading ? '…' : <>↻<span className="btn-label"> Refresh</span></>}
          </button>
          <button
            className="btn-sm"
            onClick={onCopyReport}
            disabled={loading}
            aria-label={`Skopiuj raport (${rangeLabel})`}
            title={`Skopiuj pełny raport Markdown dla zakresu ${rangeLabel} — do wklejenia w zewnętrznej analizie`}
            style={copyState === 'error' ? { borderColor: 'var(--orange)', color: 'var(--orange)' } : undefined}
          >
            {copyState === 'copied' ? '✓ SKOPIOWANO' : copyState === 'error' ? '⚠ BŁĄD KOPIOWANIA' : <>⧉<span className="btn-label"> COPY</span></>}
          </button>
          <button
            className="btn-sm"
            aria-label={theme === 'dark' ? 'Tryb jasny' : 'Tryb ciemny'}
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to light mode (auto follows the clock until you override)' : 'Switch to dark mode (auto follows the clock until you override)'}
            style={{ fontSize: '0.95rem', padding: '7px 10px', minWidth: '36px' }}
          >
            {theme === 'dark' ? '☀' : '🌙'}
          </button>
          <button
            className="btn-sm"
            aria-label={ambientOn ? 'Wycisz dźwięk tła' : 'Włącz dźwięk tła'}
            onClick={onToggleAmbient}
            title={ambientOn ? 'Ambient nature sound: on — tap to mute' : 'Ambient nature sound: off — tap to enable'}
            style={{ fontSize: '0.95rem', padding: '7px 10px', minWidth: '36px', opacity: ambientOn ? 1 : 0.42, borderColor: ambientOn ? 'var(--border-gold)' : 'var(--border)' }}
          >
            🍃
          </button>
          <button className="btn-sm" data-testid="logout" onClick={logout} aria-label="Wyloguj" title="Wyloguj — usuwa zapamiętane hasło z tej przeglądarki">
            Wyloguj
          </button>
        </div>
      </div>
    </header>
  )
}

// ── Right panel — voice-first conversational interface ────────────────────────

const CHIPS = [
  'How are we doing today?',
  'How was yesterday?',
  'This week so far',
  'Today vs yesterday',
  'What needs attention?',
]

function getFallbackBanner(elevenError: string): string {
  if (!elevenError) return 'ElevenLabs paused locally — tap "Try ElevenLabs again" to retest (function not called).'
  if (/paused locally/i.test(elevenError))
    return elevenError
  if (/missing_api_key|api key missing|src:missing|len:0\b/i.test(elevenError))
    return 'API key missing in env: ELEVENLABS_API_KEY not set in Netlify (keyLen 0). Set it, then "Try ElevenLabs again". Using Browser TTS.'
  if (/elevenStatus 401/i.test(elevenError))
    return 'ElevenLabs: API key rejected (401) — update ELEVENLABS_API_KEY in Netlify env. Using Browser TTS.'
  if (/elevenStatus 429/i.test(elevenError))
    return 'ElevenLabs quota exhausted (429) — wait for monthly reset or upgrade. Using Browser TTS.'
  if (/elevenStatus 404/i.test(elevenError))
    return 'ElevenLabs: Voice not found (404) — check voice ID. Using Browser TTS.'
  if (/elevenStatus 422/i.test(elevenError))
    return 'ElevenLabs: Bad request (422) — check voice ID / model. Using Browser TTS.'
  if (/elevenStatus (\d+)/i.test(elevenError)) {
    const m = elevenError.match(/elevenStatus (\d+)/i)
    return `ElevenLabs HTTP ${m?.[1] ?? '?'} — switched to Browser TTS.`
  }
  return `ElevenLabs error — switched to Browser TTS.`
}

function getTtsErrorMessage(err: string): string {
  if (!err) return ''
  if (err === 'no-pl-voice')
    return 'Brak głosu PL w systemie — tekst dostępny, głos niedostępny. Zainstaluj głos polski lub przełącz na EN.'
  if (/NotAllowedError|play\(\) failed|autoplay|interrupted/i.test(err))
    return 'Browser blocked autoplay — click "Start voice" once to unlock.'
  if (/missing_api_key/i.test(err))
    return 'Voice unavailable: No API key found in Netlify env. Check ELEVENLABS_API_KEY.'
  if (/elevenStatus 401/i.test(err)) {
    if (/bearerPrefix/i.test(err))
      return 'Voice: API key has "Bearer" prefix — stripped. Update key if still failing.'
    if (/quotedKey/i.test(err))
      return 'Voice: API key was quoted — stripped. Update key if still failing.'
    if (/len:0|len:1[0-9]$/i.test(err))
      return 'Voice: API key too short. Check ELEVENLABS_API_KEY in Netlify env vars.'
    return 'Voice: API key rejected (401). Check ELEVENLABS_API_KEY — scope must be "All".'
  }
  if (/elevenStatus 422/i.test(err))
    return 'Voice: TTS request rejected (422). Voice ID or model may be wrong.'
  if (/browser tts:/i.test(err))
    return `Browser TTS error: ${err.replace(/browser tts:\s*/i, '').slice(0, 100)}`
  if (/elevenlabs_http_error|HTTP [45]\d\d/i.test(err))
    return `Voice unavailable: ${err.replace(/^HTTP \d+: /, '').slice(0, 120)}`
  return 'Tab may be muted. Unmute the tab in browser settings, then click Speak again.'
}

function RightPanel({
  response,
  blocks,
  chart,
  lastQuery,
  voiceUnlocked,
  onStartStanleyVoice,
  onWake,
  onQuery,
  speaking,
  thinking,
  onSpeak,
  onMic,
  listening,
  muted,
  onMuteToggle,
  transcript,
  ttsError,
  ttsLastElevenError,
  ttsFallbackActive,
  onRetryElevenLabs,
  browserVoiceInfo,
  englishVoiceCount,
  onResetVoiceState,
  sttStatus,
  sttConfidence,
  sttRejectionReason,
  sttPrefillInput,
  digestToday,
  digestYesterday,
  digestStale,
  digestDateLabel,
  digestUnmappedCount,
  digestUnmappedFields,
  digestExcludedCount,
  digestExcludedRevenue,
  digestOrdersToHour,
}: {
  response: string
  blocks?: FinanceBlock[]
  chart?: InsightChartSpec
  lastQuery?: string
  voiceUnlocked?: boolean
  onStartStanleyVoice?: () => void
  onWake?: () => void
  onQuery: (query: string) => void
  speaking: boolean
  thinking: boolean
  onSpeak: () => void
  onMic: () => void
  listening: boolean
  muted: boolean
  onMuteToggle: () => void
  transcript: string
  ttsError: string
  ttsLastElevenError: string
  ttsFallbackActive: boolean
  onRetryElevenLabs: () => void
  browserVoiceInfo: { name: string; lang: string } | null
  englishVoiceCount: number
  onResetVoiceState: () => void
  sttStatus: 'idle' | 'accepted' | 'rejected'
  sttConfidence: number | null
  sttRejectionReason: string
  sttPrefillInput: string
  digestToday: DailyPerformance | null
  digestYesterday: DailyPerformance | null
  digestStale: boolean
  digestDateLabel?: string
  digestUnmappedCount: number
  digestUnmappedFields: string[]
  digestExcludedCount: number
  digestExcludedRevenue: number
  digestOrdersToHour: { today: number; yesterday: number; hour: number } | null
}) {
  const [inputVal, setInputVal] = useState('')
  const mobile = useIsMobile()

  // Fill input when STT rejects — lets user edit and re-send manually
  useEffect(() => {
    if (sttPrefillInput) setInputVal(sttPrefillInput)
  }, [sttPrefillInput])

  function handleSubmit() {
    const q = inputVal.trim()
    if (!q) return
    onQuery(q)
    setInputVal('')
  }

  return (
    <aside className="hud-right">
      {/* Response area — scrollable */}
      <div className="stanley-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: mobile ? '12px 14px' : '20px 22px' }}>

        {/* Header row (phone: the duck is small and sits here, in the row, instead of a big block under it) */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: mobile ? '8px' : '14px', gap: 10 }}>
          <div style={{ fontFamily: 'var(--font-serif)', fontSize: mobile ? '0.95rem' : '0.78rem', color: 'var(--gold)', letterSpacing: '0.16em', textTransform: 'uppercase' }}>
            Stanley Says
          </div>
          {mobile && <StanleyOwl compact size={48} state={speaking ? 'speaking' : thinking ? 'thinking' : 'idle'} />}
          {/* Mic state only — the duck below shows Speaking…/Thinking… itself */}
          {listening && (
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: 'var(--teal)', display: 'flex', alignItems: 'center', gap: '5px' }}>
              <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: 'var(--teal)', animation: 'pulse-mic 1.2s infinite' }} />
              Listening...
            </div>
          )}
        </div>

        {/* The ONE talking Stanley — always present at the TOP of the panel, above
            the response text. Pulses + glow + "Speaking…" when active, calm breathing
            when idle. Tap to quack. */}
        {!mobile && <StanleyOwl state={speaking ? 'speaking' : thinking ? 'thinking' : 'idle'} />}

        {/* Today's numbers, from data the dashboard has already loaded — no Wake
            tap needed. On a phone they fold away (the KPI cards below show the same figures). */}
        {(() => {
          const digest = (
            <DayDigest
              today={digestToday}
              yesterday={digestYesterday}
              stale={digestStale}
              dateLabel={digestDateLabel}
              unmappedCount={digestUnmappedCount}
              unmappedFields={digestUnmappedFields}
              excludedCount={digestExcludedCount}
              excludedRevenue={digestExcludedRevenue}
              ordersToHour={digestOrdersToHour}
            />
          )
          return mobile ? (
            <details className="fold-digest" style={{ marginBottom: 8 }}>
              <summary>Today&apos;s numbers</summary>
              {digest}
            </details>
          ) : digest
        })()}

        {/* Response text — only ever a real answer. Idle and thinking states are
            rendered below instead, and neither of them is a sentence. */}
        {response ? (
          <>
            {lastQuery && (
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.7rem', color: 'var(--muted2)', marginBottom: '10px', padding: '4px 8px', background: 'var(--surface)', borderLeft: '2px solid var(--border)', borderRadius: '2px' }}>
                ↑ {lastQuery}
              </div>
            )}

            {blocks && blocks.length > 0 ? (
              /* Finance answer: structured blocks (HTML table, lists, comment sections). The plain text stays the copy / fallback source. */
              <FinanceAnswer key={response} blocks={blocks} />
            ) : (
              <pre key={response} className="gieniu-response-text" style={{ whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)', fontSize: '1.05rem', lineHeight: 1.85, color: 'var(--text)', margin: 0, marginBottom: chart ? '8px' : '14px' }}>
                {response}
              </pre>
            )}

            {chart && <InsightChart spec={chart} />}
          </>
        ) : thinking ? (
          /* Working — a pulse, not a sentence. Nothing here reaches TTS. */
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '18px 4px' }} role="status" aria-label="Working">
            <span className="stanley-dot" />
            <span className="stanley-dot" />
            <span className="stanley-dot" />
          </div>
        ) : (
          /* Idle — a readiness indicator, deliberately wordless. Any sentence here
             reads as Stanley having spoken when he has not. */
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '18px 4px' }} role="status" aria-label="Ready">
            <span style={{
              width: 6, height: 6, borderRadius: '50%', background: 'var(--gold)',
              boxShadow: '0 0 6px var(--glow-gold)', opacity: 0.75, flexShrink: 0,
            }} />
            <span style={{ height: 1, flex: 1, background: 'linear-gradient(90deg, var(--border-gold), transparent)', opacity: 0.5 }} />
          </div>
        )}

        {/* Voice controls — always available, with or without an answer on screen. */}
        <div>
            {!voiceUnlocked ? (
              <div style={{ marginTop: chart ? '14px' : '4px' }}>
                <button
                  className="wake-btn-illuminate"
                  onClick={onWake ?? onStartStanleyVoice}
                  style={{
                    display: 'block', width: '100%',
                    background: 'transparent',
                    border: '1.5px solid var(--gold)', borderRadius: '4px',
                    color: 'var(--gold)', fontFamily: 'var(--font-serif)',
                    fontSize: '1.05rem', fontWeight: 700,
                    padding: '14px 0', cursor: 'pointer',
                    letterSpacing: '0.05em',
                  }}
                >
                  🎙 Wake STANLEY
                </button>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: 'var(--muted2)', marginTop: '6px', textAlign: 'center' }}>
                  One tap · unlocks voice, opens the mic
                </div>
              </div>
            ) : (
            <div style={{ marginTop: chart ? '10px' : '4px' }}>
              {/* Controls row — the duck itself lives at the top of the panel now */}
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', marginTop: '4px' }}>
                {speaking ? (
                  <button
                    className="btn-sm"
                    onClick={onSpeak}
                    style={{ borderColor: 'var(--teal)', color: 'var(--teal)' }}
                  >
                    ⏹ Stop
                  </button>
                ) : (
                  <button className="btn-sm" onClick={onSpeak}>
                    ▶ Speak again
                  </button>
                )}

                {ttsFallbackActive && !ttsError && (
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: 'var(--muted)', lineHeight: 1.4 }}>
                    Browser TTS
                  </span>
                )}

                {ttsFallbackActive && (
                  <button
                    className="btn-sm"
                    onClick={onRetryElevenLabs}
                    style={{ fontSize: '0.65rem', padding: '4px 10px', borderColor: 'var(--muted2)', color: 'var(--muted2)' }}
                    title="Try ElevenLabs again — if quota still exhausted, will stay on Browser TTS"
                  >
                    Try ElevenLabs again
                  </button>
                )}

                {ttsError && !ttsFallbackActive && (
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.7rem', color: 'var(--orange)', lineHeight: 1.4, maxWidth: '220px' }}>
                    {getTtsErrorMessage(ttsError)}
                  </span>
                )}
              </div>
            </div>
            )}

            {/* Browser voice info — shown when fallback is active */}
            {ttsFallbackActive && (
              <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    className="btn-sm"
                    onClick={onResetVoiceState}
                    style={{ fontSize: '0.62rem', padding: '2px 8px', color: 'var(--muted2)', borderColor: 'var(--border)' }}
                    title="Clears all voice localStorage state"
                  >
                    Reset voice
                  </button>
                </div>
                {browserVoiceInfo && (
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.63rem', color: 'var(--muted2)' }}>
                    {browserVoiceInfo.name} ({browserVoiceInfo.lang})
                  </div>
                )}
                {englishVoiceCount === 0 && (
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.63rem', color: 'var(--orange)', lineHeight: 1.4 }}>
                    No English browser voice found. Install an English voice or use ElevenLabs.
                  </div>
                )}
              </div>
            )}

            {/* Fallback status notice — shows real error reason */}
            {ttsFallbackActive && (
              <div style={{ marginTop: '8px', fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: 'var(--muted2)', padding: '5px 8px', background: 'rgba(100,100,100,0.08)', borderRadius: '3px', borderLeft: '2px solid var(--border)' }}>
                {getFallbackBanner(ttsLastElevenError)}
              </div>
            )}
        </div>
      </div>

      {/* Input area — fixed at bottom */}
      <div className="stanley-input-area" style={{ flexShrink: 0, padding: mobile ? '10px 14px 12px' : '16px 20px', borderTop: '1px solid var(--border)' }}>

        {/* STT transcript display */}
        {transcript && (
          <div
            className="transcript-display"
            style={{
              marginBottom: '10px',
              borderColor: sttStatus === 'rejected' ? 'var(--orange)' : sttStatus === 'accepted' ? 'var(--teal)' : 'var(--border)',
            }}
          >
            {sttStatus === 'rejected'
              ? <>I heard: &ldquo;{transcript}&rdquo; — {sttRejectionReason}. Tap again and repeat, or edit below.</>
              : <>Heard: &ldquo;{transcript}&rdquo;{sttConfidence !== null ? ` (${(sttConfidence * 100).toFixed(0)}%)` : ''}</>
            }
          </div>
        )}

        {/* Text input */}
        <div style={{ display: 'flex', gap: '6px', marginBottom: mobile ? '8px' : '12px' }}>
          <input
            type="text"
            className="gieniu-input"
            placeholder="Ask about revenue, ads, Wix, Meta, or webinars…"
            value={inputVal}
            onChange={e => setInputVal(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleSubmit() }}
          />
          <button
            className="btn-sm"
            onClick={handleSubmit}
            disabled={!inputVal.trim()}
            style={{ flexShrink: 0, minWidth: 52 }}
          >
            Ask
          </button>
        </div>

        {/* Mic + mute row */}
        <div className="mic-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: mobile ? '12px' : '20px', marginBottom: mobile ? '8px' : '14px' }}>
          <button
            className={`btn-mic${listening ? ' listening' : ''}`}
            onClick={onMic}
            title={speaking ? 'Interrupt Stanley' : listening ? 'Stop listening' : 'Start voice input'}
          >
            {listening ? '⏹' : speaking ? '✋' : '🎙'}
          </button>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '5px' }}>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem', color: listening ? 'var(--teal)' : thinking ? 'var(--gold)' : speaking ? 'var(--teal)' : 'var(--muted2)' }}>
              {listening ? 'Listening...' : thinking ? 'Thinking...' : speaking ? 'Speaking...' : mobile ? '' : 'Tap to speak'}
            </div>
            <button
              className={`btn-mute${muted ? ' muted' : ''}`}
              onClick={onMuteToggle}
              title={muted ? 'Unmute auto-speak' : 'Mute auto-speak'}
            >
              {muted ? '🔇 Muted' : '🔊 Auto-speak'}
            </button>
          </div>
        </div>

        {/* Prompt chips */}
        {!mobile && (
          <div style={{ fontFamily: 'var(--font-serif)', fontSize: '0.65rem', color: 'var(--muted2)', letterSpacing: '0.12em', textTransform: 'uppercase', marginBottom: '7px' }}>
            Quick
          </div>
        )}
        <div className={mobile ? 'chips-scroll' : undefined} style={mobile ? undefined : { display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
          {CHIPS.map(chip => (
            <button key={chip} className="prompt-chip" onClick={() => onQuery(chip)}>
              {chip}
            </button>
          ))}
        </div>
      </div>
    </aside>
  )
}

// ── App ───────────────────────────────────────────────────────────────────────

export default function App() {
  const { theme, toggleTheme } = useTheme()
  const [section, setSection] = useState<NavSection>('command-center')
  // Bumped after each answer so the "Dziś" list picks up tasks added or ticked in the Q&A.
  const [dayRefresh, setDayRefresh] = useState(0)
  // Failures of the automatic webinar mails (the function writes them to Blobs; the app only shows them).
  const webinarMailAlerts = useWebinarMailAlerts()
  const webinarMailRed = webinarMailAlerts.filter(a => a.severity === 'red')
  // Reel Publisher: the signed preview waiting for Filip's "yes" (null when nothing waits).
  const pendingPublisherRef = useRef<string | null>(null)
  // The conversation so far (sent with every question; the gateway keeps no memory of its own).
  const chatHistoryRef = useRef<ChatMessage[]>([])
  // "speaking" follows the real audio (the speech gate is raised for the whole utterance), so the orb, the Stop buttons
  // and the mic guard agree with what is actually being heard.
  useEffect(() => onSpeechChange(setSpeaking), [])
  const [range, setRange] = useState<TimeRange>('today')   // panel-wide time range
  // Which KPI card is expanded into a time-series / breakdown chart below the grid.
  const [expandedMetric, setExpandedMetric] = useState<string | null>(null)

  // Subtle, SILENT mood accent for result queries — information always comes first;
  // this is a quiet visual background signal, never audio, never a full-screen event.
  const [resultMood, setResultMood]     = useState<'good' | 'bad' | null>(null)
  const [resultMoodSeq, setResultMoodSeq] = useState(0)
  const moodTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showResultMood = useCallback((roas: number | null) => {
    // ≥2.5 → good (gold), <1.5 → bad (muted), 1.5–2.5 → neutral (no accent).
    const mood = roas == null ? null : roas >= 2.5 ? 'good' : roas < 1.5 ? 'bad' : null
    setResultMood(mood)
    setResultMoodSeq(s => s + 1)
    if (moodTimerRef.current) clearTimeout(moodTimerRef.current)
    if (mood) moodTimerRef.current = setTimeout(() => setResultMood(null), 2800)
  }, [])

  // Track the current range in a ref so range-agnostic loaders (profit) can read it.
  const rangeRef = useRef(range)
  useEffect(() => { rangeRef.current = range }, [range])

  // Per-range campaign rows for the campaign inspector dropdown.
  const [campaignRows, setCampaignRows] = useState<MetaAdDaily[]>([])
  /**
   * Ungrouped ad rows with their real dates — what the alarm rules read.
   *
   * campaignRows is grouped per creative and every group carries the window's
   * LAST date, so filtering it by day answers nothing. The reach refusal did
   * exactly that and reported "3 wierszy" for TYDZIEŃ and "0 wierszy" for
   * MIESIĄC, a range that contains that week.
   */
  const [campaignDailyRows, setCampaignDailyRows] = useState<MetaAdDaily[]>([])
  /** The same split profit-data and the daily rows use, for THIS range's campaigns. */
  const [campaignSpendSplit, setCampaignSpendSplit] = useState<import('./lib/adSpend').AdSpendSplit | null>(null)
  const [campaignRowsLoading, setCampaignRowsLoading] = useState(true)
  // Kept so the exported report can say WHY there are no campaign rows rather
  // than printing an empty section that reads like "no spend".
  const [campaignFetchError, setCampaignFetchError] = useState<string | null>(null)
  useEffect(() => {
    setCampaignRowsLoading(true)
    fetchCampaignRows(rangeDates(range))
      .then(r => {
        setCampaignRows(r.rows)
        setCampaignDailyRows(r.dailyRows ?? [])
        setCampaignSpendSplit(r.spendSplit ?? null)
        setCampaignFetchError(r.fetchError ?? null)
      })
      .catch(e => {
        setCampaignRows([]); setCampaignDailyRows([]); setCampaignSpendSplit(null)
        setCampaignFetchError(String(e?.message ?? e))
      })
      .finally(() => setCampaignRowsLoading(false))
  }, [range])

  // COPY button feedback: 'copied' / 'error' for 2 s, then back to idle.
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle')

  // Revenue Trend chart data: the range's daily rows + the previous period of the
  // SAME length (comparison line), both from the daily-performance view.
  const [trendRows, setTrendRows] = useState<DailyPerformance[]>([])
  const [prevTrendRows, setPrevTrendRows] = useState<DailyPerformance[]>([])
  useEffect(() => {
    const { from, to } = rangeDates(range)
    const span = Math.max(1, Math.round((Date.parse(to + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 86400000) + 1)
    const prevTo = new Date(Date.parse(from + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10)
    const prevFrom = new Date(Date.parse(prevTo + 'T12:00:00Z') - (span - 1) * 86400000).toISOString().slice(0, 10)
    Promise.all([fetchPerformanceBetween(from, to), fetchPerformanceBetween(prevFrom, prevTo)])
      .then(([cur, prev]) => { setTrendRows(cur); setPrevTrendRows(prev) })
      .catch(() => { setTrendRows([]); setPrevTrendRows([]) })
  }, [range])

  // Ambient nature bed — default ON, session-memory toggle (not localStorage).
  const [ambientOn, setAmbientOn] = useState(true)
  useEffect(() => { initAmbient() }, [])
  function toggleAmbient() {
    setAmbientOn(prev => { const next = !prev; setAmbientEnabled(next); return next })
  }

  // Manual theme toggle also switches the ambient bed: dark → night, light → day.
  function handleToggleTheme() {
    const next: 'dark' | 'light' = theme === 'dark' ? 'light' : 'dark'
    toggleTheme()
    setAmbientPeriod(next === 'dark' ? 'night' : 'day')
  }

  // Dashboard data
  const [perf, setPerf]               = useState<DailyPerformance | null>(null)
  const [trend, setTrend]             = useState<DailyPerformance[]>([])
  const [monthTrend, setMonthTrend]   = useState<DailyPerformance[]>([])
  const [ads, setAds]                 = useState<MetaAdDaily[]>([])
  const [runs, setRuns]               = useState<AutomationRun[]>([])
  const [metaStats, setMetaStats]     = useState<MetaStatsToday>({ meta_purchases: 0, latestDate: '', isStale: false })
  const [status, setStatus]           = useState<DataStatus>('NO_DATA')
  const [loading, setLoading]         = useState(true)
  const [, setAdsLoading]             = useState(true)
  const [runsLoading, setRunsLoading] = useState(true)
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null)

  // JSU funnel — the Webinars tab no longer renders this, but Stanley's intent
  // router and the deterministic JSU reports still read the summary.
  const [jsuSummary, setJsuSummary]                   = useState<JsuFunnelSummary | null>(null)
  const [, setJsuParticipants]                        = useState<JsuParticipantRow[]>([])
  const [, setJsuLoading]                             = useState(false)
  const [, setJsuParticipantsLoading]                 = useState(false)

  // Ops week report
  const [opsWeekReport, setOpsWeekReport]       = useState<OpsWeekReport | null>(null)
  const [opsWeekLoading, setOpsWeekLoading]     = useState(false)

  // Orders data (backend, service role)
  const [ordersData, setOrdersData] = useState<OrdersData | null>(null)

  // Profit data (backend, service role — contribution margin minus ad spend)
  const [profitData, setProfitData] = useState<ProfitData | null>(null)
  /**
   * profit-data for the 7 FULL days the alarms judge on — a second window, not
   * a second definition.
   *
   * CPA and ROAS used to be computed twice: the card read profit-data's
   * realCpa (ad spend ÷ blendedOrdersCount, which leaves out WSZTP and
   * non-sales), while the goal bar's note quoted a figure App.tsx worked out
   * itself from dailySeries (orders above the 5 PLN floor, nothing else
   * excluded). Same screen, same range, two numbers — 44,44 against 45,05 for
   * the week and 37,15 against 36,71 for the month. The denominators differed.
   *
   * There is one definition now and it lives in profit-data.
   */
  const [profit7, setProfit7] = useState<ProfitData | null>(null)

  // Conversational state
  const [response, setResponse]           = useState('')
  const [responseSpoken, setResponseSpoken] = useState('')
  const [responseBlocks, setResponseBlocks]   = useState<FinanceBlock[] | undefined>(undefined)
  const [responseChart, setResponseChart]   = useState<InsightChartSpec | undefined>(undefined)
  const [speaking, setSpeaking]           = useState(false)
  const [thinking, setThinking]           = useState(false)
  const [muted, setMuted]                 = useState(false)
  const [listening, setListening]         = useState(false)
  const [transcript, setTranscript]       = useState('')
  const [ttsError, setTtsError]           = useState('')
  const [ttsFallbackActive, setTtsFallbackActive] = useState(() => isElevenLabsPaused())
  const [ttsLastElevenError, setTtsLastElevenError] = useState('')
  const [voiceUnlocked, setVoiceUnlocked] = useState(false)

  // Intent gateway diagnostics
  const [lastIntent, setLastIntent]               = useState('')
  const [lastIntentConfidence, setLastIntentConfidence] = useState(0)
  const [llmConnected, setLlmConnected]           = useState<boolean | null>(null)

  // STT (speech-to-text) state
  const [sttLastFinal, setSttLastFinal]       = useState('')
  const [sttInterim, setSttInterim]           = useState('')
  const [sttConfidence, setSttConfidence]     = useState<number | null>(null)
  const [sttStatus, setSttStatus]             = useState<'idle' | 'accepted' | 'rejected'>('idle')
  const [sttRejectionReason, setSttRejectionReason] = useState('')
  const [sttPrefillInput, setSttPrefillInput] = useState('')

  // Browser voice info — refreshed when voices are loaded
  const [englishVoiceCount, setEnglishVoiceCount] = useState(0)
  const [browserVoiceInfo, setBrowserVoiceInfo]   = useState<{ name: string; lang: string } | null>(null)
  const [lastQuery, setLastQuery]         = useState('')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognitionRef    = useRef<any>(null)
  const debounceRef       = useRef<ReturnType<typeof setTimeout> | null>(null)
  const ttsSessionRef     = useRef(0)
  // Tracks voiceUnlocked synchronously so speakAnswer sees the latest value
  // even when called immediately after setVoiceUnlocked(true) in the same tick.
  const voiceUnlockedRef  = useRef(false)

  // PWA install
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [installPrompt, setInstallPrompt] = useState<any>(null)
  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const handler = (e: any) => { e.preventDefault(); setInstallPrompt(e) }
    window.addEventListener('beforeinstallprompt', handler)
    return () => window.removeEventListener('beforeinstallprompt', handler)
  }, [])

  // ── Loaders ─────────────────────────────────────────────────────────────────

  const loadData = useCallback(async () => {
    setLoading(true)
    const [p, t, ms] = await Promise.all([
      fetchTodayPerformance(),
      fetchRecentPerformance(7),
      fetchMetaStatsToday(),
    ])
    setPerf(p)
    setTrend(t)
    setMetaStats(ms)
    setStatus(computeStatus(p))
    setLoading(false)
    setLastRefresh(new Date())
  }, [])

  const loadAds = useCallback(async () => {
    setAdsLoading(true)
    setAds(await fetchTopAds())
    setAdsLoading(false)
  }, [])

  // Month-to-date trend (up to 31 days) — drives the monthly-revenue goal bar.
  // Same read-only view as `trend`, just a wider window; summed by current month.
  const loadMonthTrend = useCallback(async () => {
    setMonthTrend(await fetchRecentPerformance(31))
  }, [])

  const loadRuns = useCallback(async () => {
    setRunsLoading(true)
    setRuns(await fetchAutomationRuns())
    setRunsLoading(false)
  }, [])

  const loadJsuFunnel = useCallback(async () => {
    setJsuLoading(true)
    setJsuSummary(await loadJsuWebinarFunnel())
    setJsuLoading(false)
  }, [])

  const loadOpsWeekReport = useCallback(async () => {
    setOpsWeekLoading(true)
    try {
      setOpsWeekReport(await fetchOpsWeekReport())
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('GIENIU ops-week-report failed:', e)
      setOpsWeekReport({ ok: false, error: String(e), range: {} as never, webinars: {} as never, orders: {} as never, attribution: {} as never, meta: {} as never, summary: {} as never, debug: {} as never })
    } finally {
      setOpsWeekLoading(false)
    }
  }, [])

  const loadJsuParticipants = useCallback(async () => {
    setJsuParticipantsLoading(true)
    setJsuParticipants(await loadJsuParticipantJourney())
    setJsuParticipantsLoading(false)
  }, [])

  const loadOrdersData = useCallback(async () => {
    try {
      setOrdersData(await fetchOrdersData())
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('GIENIU orders-data failed:', e)
    }
  }, [])

  const loadProfitData = useCallback(async () => {
    try {
      // Profit KPIs follow the selected panel range (same bounds as everything else).
      setProfitData(await fetchProfitData(rangeDates(rangeRef.current)))
      // The rolling-7 window is fixed, so this does not follow the selector.
      setProfit7(await fetchProfitData(rangeDates('week')))
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('GIENIU profit-data failed:', e)
    }
  }, [])

  // Reload profit whenever the range changes.
  useEffect(() => { loadProfitData() }, [range, loadProfitData])

  const refreshVoiceInfo = useCallback(() => {
    setEnglishVoiceCount(getAvailableVoices().length)
    const sel = selectBrowserVoice()
    setBrowserVoiceInfo(sel ? { name: sel.name, lang: sel.lang } : null)
  }, [])

  useEffect(() => { voiceUnlockedRef.current = voiceUnlocked }, [voiceUnlocked])

  useEffect(() => {
    refreshVoiceInfo()
    window.speechSynthesis?.addEventListener('voiceschanged', refreshVoiceInfo)
    return () => window.speechSynthesis?.removeEventListener('voiceschanged', refreshVoiceInfo)
  }, [refreshVoiceInfo])

  useEffect(() => {
    // eslint-disable-next-line no-console
    console.log(`GIENIU HQ build ${__BUILD_HASH__} loaded (${__BUILD_TIME__})`)
    loadData()
    loadAds()
    loadRuns()
    loadJsuFunnel()
    loadJsuParticipants()
    loadOpsWeekReport()
    loadOrdersData()
    loadProfitData()
    loadMonthTrend()
    const interval = setInterval(() => { loadData(); loadAds(); loadProfitData(); loadOrdersData(); loadMonthTrend() }, 60 * 1000)
    return () => clearInterval(interval)
  }, [loadData, loadAds, loadRuns, loadJsuFunnel, loadJsuParticipants, loadOpsWeekReport, loadOrdersData, loadProfitData, loadMonthTrend])

  // ── Reaction triggers ────────────────────────────────────────────────────────

  // Micro-sale: watch latest_20_orders for new JSU/JZK orders since last seen
  useEffect(() => {
    if (!ordersData?.latest_20_orders) return
    tryTriggerMicroSales(ordersData.latest_20_orders)
  }, [ordersData])

  // Webinar full-house: only fires when real attendance data is present
  useEffect(() => {
    if (!jsuSummary) return
    const sessionDate = jsuSummary._debug?.latestSessionDate ?? ''
    tryTriggerWebinarFull(
      jsuSummary.totals.attendees,
      jsuSummary._debug?.attendanceStatus,
      sessionDate,
    )
  }, [jsuSummary])

  // No opening line. The panel starts empty: anything printed here before a real
  // answer reads as Stanley speaking, and would be the first thing TTS said.

  // ── Stop speaking ────────────────────────────────────────────────────────────

  // ── The daily brief: Stanley says it on his own, once a day ───────────────────
  // The 09:00 brief is saved by the server. When today's is there and has not been spoken yet, Stanley plays it.
  // A browser lets audio start only after a user gesture, so: if the page has already had one (the voice is
  // unlocked) he starts at once; otherwise the first tap on an empty part of the page starts it, and a banner says so.
  const [briefReady, setBriefReady] = useState<DailyBrief | null>(null)
  const briefPlayingRef = useRef(false)
  const briefDismissedRef = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(new Date())
    const spokenFor = () => { try { return window.localStorage.getItem(BRIEF_SPOKEN_KEY) } catch { return null } }
    const check = async () => {
      if (cancelled || spokenFor() === today()) return
      try {
        const b = await fetchLatestBrief()
        // Never on its own in Polish: the voice is English; an old Polish brief is rewritten first (fetchLatestBrief)
        if (!cancelled && b && b.lang === 'en' && b.date === today() && b.speech?.trim() && spokenFor() !== b.date && briefDismissedRef.current !== b.date) setBriefReady(b)
      } catch { /* the brief card on HOME shows load errors */ }
    }
    check()
    const id = window.setInterval(check, 5 * 60 * 1000)
    return () => { cancelled = true; window.clearInterval(id) }
  }, [])

  async function startBrief() {
    const b = briefReady
    if (!b || briefPlayingRef.current || muted) return
    briefPlayingRef.current = true
    prewarmAudio()
    unlockAudioPlayback()
    voiceUnlockedRef.current = true
    setVoiceUnlocked(true)
    const session = ++ttsSessionRef.current
    setTtsError('')
    setSpeaking(true)
    const res = await speak(b.speech)
    briefPlayingRef.current = false
    if (ttsSessionRef.current !== session) return
    if (!sttIsStanleySpeaking()) setSpeaking(false)
    if (res.ok) {
      // spoken (playback started): not again today
      try { window.localStorage.setItem(BRIEF_SPOKEN_KEY, b.date) } catch { /* storage blocked: it may play again after a reload */ }
      setBriefReady(null)
    } else if (!res.aborted) {
      setTtsError(res.error ?? 'unknown error')   // blocked autoplay etc.: the banner stays, a tap on it plays the brief
    }
  }

  useEffect(() => {
    if (!briefReady || muted) return
    // The voice is already unlocked in this page and he is not mid-sentence: start now.
    if (voiceUnlockedRef.current && !sttIsStanleySpeaking()) { void startBrief(); return }
    const onTap = (e: Event) => {
      const t = e.target as HTMLElement | null
      if (t?.closest?.('button, a, input, textarea, select, [role="button"]')) return   // that tap has its own job
      void startBrief()
    }
    window.addEventListener('pointerdown', onTap)
    return () => window.removeEventListener('pointerdown', onTap)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [briefReady, muted])

  function stopSpeaking() {
    stopAudio()
    setSpeaking(false)
  }

  // ── Auto-speak every answer ──────────────────────────────────────────────────

  // THE single choke point. Every answer — model, local fallback, JSU command
  // buttons, error notices — arrives here, so the refusal validator runs here and
  // nowhere else. `question` lets the guard name the right missing column.
  async function speakAnswer(gr: GieniuResponse, question = '') {
    const session = ++ttsSessionRef.current
    stopSpeaking()
    const displayText = gr.trusted ? gr.displayText : enforceRefusal(gr.displayText, question)
    // Finance answers (blocks) speak only one or two sentences of the conclusion — never the table or a list of figures.
    const spokenText = textToSpeak(gr.trusted ? gr.spokenText : enforceRefusal(gr.spokenText, question), displayText, gr.blocks)
    setResponse(displayText)
    setResponseSpoken(spokenText)
    setResponseBlocks(gr.blocks)
    setResponseChart(gr.chart)
    setTtsError('')
    // eslint-disable-next-line no-console
    console.log('GIENIU spokenText', spokenText.slice(0, 100))
    if (muted || !voiceUnlockedRef.current || !spokenText.trim()) return
    setSpeaking(true)
    const result = await speak(spokenText)
    if (ttsSessionRef.current !== session) return
    if (!sttIsStanleySpeaking()) setSpeaking(false)   // ElevenLabs: speak() returns when playback BEGINS; the speech gate says when it ends
    if (result.ok && result.provider === 'browser') {
      setTtsFallbackActive(true)
      if (result.elevenError) setTtsLastElevenError(result.elevenError)
      else if (result.error) setTtsLastElevenError(result.error)
    } else if (!result.ok && !result.aborted) {
      if (result.provider === 'elevenlabs') setTtsLastElevenError(result.error ?? '')
      setTtsError(result.error ?? 'unknown error')
      // eslint-disable-next-line no-console
      console.log('GIENIU TTS error detail', result.error)
    }
  }

  /** Speak a given text (the brief card's listen button); a second press stops. Same TTS path as the answers. */
  function handleSpeakText(text: string) {
    if (speaking) {
      stopSpeaking()
      return
    }
    if (!text.trim()) return
    prewarmAudio()
    const session = ++ttsSessionRef.current
    setTtsError('')
    setSpeaking(true)
    speak(text).then((res) => {
      if (ttsSessionRef.current !== session) return
      if (!sttIsStanleySpeaking()) setSpeaking(false)   // ElevenLabs: speak() returns when playback BEGINS; the speech gate says when it ends
      if (!res.ok && !res.aborted) setTtsError(res.error ?? 'unknown error')
    })
  }

  function handleSpeakAgain() {
    if (speaking) {
      stopSpeaking()
      return
    }
    prewarmAudio()
    const toSpeak = textToSpeak(responseSpoken, response, responseBlocks)
    if (!toSpeak.trim()) return
    const session = ++ttsSessionRef.current
    setTtsError('')
    setSpeaking(true)
    speak(toSpeak).then(res => {
      if (ttsSessionRef.current !== session) return
      if (!sttIsStanleySpeaking()) setSpeaking(false)   // ElevenLabs: speak() returns when playback BEGINS; the speech gate says when it ends
      if (res.ok && res.provider === 'browser') {
        setTtsFallbackActive(true)
        if (res.elevenError) setTtsLastElevenError(res.elevenError)
        else if (res.error) setTtsLastElevenError(res.error)
        if (!voiceUnlocked) setVoiceUnlocked(true)
      } else if (res.ok) {
        if (!voiceUnlocked) {
          setVoiceUnlocked(true)
          // eslint-disable-next-line no-console
          console.log('GIENIU voice unlocked', true)
        }
      } else if (!res.aborted) {
        if (res.provider === 'elevenlabs') setTtsLastElevenError(res.error ?? '')
        setTtsError(res.error ?? 'unknown error')
        // eslint-disable-next-line no-console
        console.log('GIENIU TTS error detail', res.error)
      }
    })
  }

  // ── Context snapshot for gieniu-command API ───────────────────────────────────

  function buildCommandContext(): GieniuCommandContext {
    const today = businessToday()
    const latestMetaDate = ads[0]?.date ?? trend.find(r => r.meta_spend > 0)?.date ?? '—'
    const latestWixDate  = trend[0]?.date ?? '—'
    return {
      // Only alarms allowed to interrupt. Amber is a state the tiles already
      // show; having Stanley volunteer it on a quarter of all days is how a
      // briefing becomes something people stop listening to.
      alerts: alerts.notifying.map(a => ({ severity: a.severity, rule: a.rule, message: a.message })),
      todayKPIs: perf ? {
        wix_orders: perf.wix_orders,
        wix_revenue: perf.wix_revenue,
        // BLENDED — and the part left out beside it, so Stanley can say so.
        meta_spend: perf.meta_spend,
        meta_spend_excluded: perf.meta_spend_excluded ?? 0,
        spend_split: perf.spend_split ?? null,
        real_cpa: perf.real_cpa,
        real_roas: perf.real_roas,
        date: perf.date,
      } : null,
      profitData: profitData?.ok ? {
        ok: true,
        marginBeforeAds: profitData.marginBeforeAds,
        adSpend: profitData.adSpend,
        adSpendTotal: profitData.adSpendTotal ?? null,
        adSpendExcluded: profitData.adSpendExcluded ?? 0,
        adSpendExcludedCampaigns: profitData.adSpendExcludedCampaigns ?? [],
        adSpendSplitAvailable: profitData.adSpendSplitAvailable ?? null,
        estimatedProfitBasis: profitData.estimatedProfitBasis ?? null,
        estimatedProfitAfterAds: profitData.estimatedProfitAfterAds,
        estimatedProfitPerOrder: profitData.estimatedProfitPerOrder,
        unknownRevenue: profitData.unknownRevenue,
        ordersCount: profitData.ordersCount,
      } : null,
      dataHealth: {
        metaFresh: latestMetaDate === today,
        wixFresh:  latestWixDate === today,
        latestMetaDate,
        latestWixDate,
        today,
      },
      jsuSummary: jsuSummary ? {
        bottleneck: jsuSummary.bottleneck,
        diagnosis:  jsuSummary.diagnosis,
        totals: jsuSummary.totals,
        rates:  jsuSummary.rates,
      } : null,
      recentTrend: trend.map(r => ({
        date: r.date,
        meta_spend: r.meta_spend,
        meta_spend_excluded: r.meta_spend_excluded ?? 0,
        wix_orders: r.wix_orders,
        wix_revenue: r.wix_revenue,
        real_cpa: r.real_cpa,
        real_roas: r.real_roas,
        meta_purchases: r.meta_purchases ?? null,
        meta_purchase_value: r.meta_purchase_value ?? null,
      })),
      topCampaigns: ads.slice(0, 10).map(a => ({
        name: a.campaign_name ?? a.campaign_id ?? '?',
        ad_name: a.ad_name ?? undefined,
        spend: a.spend,
        clicks: a.clicks ?? 0,
        link_clicks: a.link_clicks ?? 0,
        impressions: a.impressions ?? 0,
        purchases: a.meta_purchases ?? a.purchases ?? 0,
      })),
      metaEfficiency: (() => {
        const totalClicks      = ads.reduce((s, a) => s + (a.clicks ?? 0), 0)
        const totalLinkClicks  = ads.reduce((s, a) => s + (a.link_clicks ?? 0), 0)
        const totalImpressions = ads.reduce((s, a) => s + (a.impressions ?? 0), 0)
        const totalSpend       = ads.reduce((s, a) => s + a.spend, 0)
        return {
          clicks:      totalClicks,
          link_clicks: totalLinkClicks,
          impressions: totalImpressions,
          spend:       totalSpend,
          ctr:         totalImpressions > 0 ? totalLinkClicks / totalImpressions * 100 : null,
          cpc:         totalClicks > 0      ? totalSpend / totalClicks : null,
          cpm:         totalImpressions > 0 ? totalSpend / totalImpressions * 1000 : null,
        }
      })(),
      todayByProduct: ordersData?.today_classified ?? null,
      currentRoute: section,
    }
  }

  // ── Intent handler ────────────────────────────────────────────────────────────

  async function handleIntentQuery(query: string) {
    setLastQuery(query)
    stopSpeaking()
    setThinking(true)
    // TTS speaks the final answer exactly once per query; this tracks that it has.
    let delivered = false

    try {
      const nowMs = Date.now()
      // Memory of this conversation: the last few messages, none older than half an hour.
      const history = chatHistoryRef.current.filter(m => nowMs - (m.at ?? nowMs) <= HISTORY_WINDOW_MS)
      const ctx = { ...buildCommandContext(), pendingPublisher: pendingPublisherRef.current, history }
      const cmdResult = await fetchGieniuCommand(query, ctx)
      pendingPublisherRef.current = cmdResult.pendingPublisher ?? null
      chatHistoryRef.current = [
        ...history,
        { role: 'user' as const, content: query, at: nowMs },
        { role: 'assistant' as const, content: cmdResult.answerText, intent: cmdResult.intent, at: Date.now() },
      ].slice(-HISTORY_MAX_MESSAGES)
      setLastIntent(cmdResult.intent)
      setLastIntentConfidence(cmdResult.confidence)
      if (cmdResult.llm !== undefined) {
        setLlmConnected(cmdResult.llm.active)
      } else if (cmdResult.warnings.includes('LLM not configured')) {
        setLlmConnected(false)
      } else if (cmdResult.llmUsed) {
        setLlmConnected(true)
      }
      // The one and only utterance for this query — the final answer.
      delivered = true
      speakAnswer({ displayText: cmdResult.answerText, spokenText: cmdResult.speechText, trusted: cmdResult.intent === 'finance' || cmdResult.intent === 'publisher', blocks: cmdResult.blocks }, query)
      // Then a subtle, silent visual mood accent (never audio, never blocking).
      if (isDayResultQuery(query) && perf?.real_roas != null) showResultMood(perf.real_roas)
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('gieniu-command failed — falling back to local intent resolve:', err)
      // Guard against speaking twice: if the answer was already handed to TTS and
      // something after it threw, the local fallback must stay silent.
      if (delivered) return
      const result = resolveIntent(query, { perf, status, ads, metaStats, jsuSummary, trend, opsWeekReport, ordersData, profitData })
      delivered = true
      // No second guard here — speakAnswer validates every path.
      speakAnswer(result, query)
      if (isDayResultQuery(query) && perf?.real_roas != null) showResultMood(perf.real_roas)
    } finally {
      setThinking(false)
      setDayRefresh((n) => n + 1)
    }
  }

  // ── Start Stanley voice ───────────────────────────────────────────────────────

  // Unlocks audio WITHOUT speaking. Browsers need a user gesture before audio can
  // play, which used to be satisfied by speaking a test phrase — a preamble the
  // user never asked for. A silent buffer satisfies the same gesture requirement.
  async function handleStartStanleyVoice() {
    prewarmAudio()
    unlockAudioPlayback()
    setTtsError('')
    setVoiceUnlocked(true)
    voiceUnlockedRef.current = true
    // eslint-disable-next-line no-console
    console.log('GIENIU voice unlocked (silent)')
  }

  // ── Wake STANLEY: one tap → unlock voice + open the mic ─────────────────────
  // Deliberately does NOT run the morning brief. Waking is "I am listening", not
  // "here is a report you did not ask for".

  function handleWakeAndBrief() {
    prewarmAudio()
    unlockAudioPlayback()
    setTtsError('')
    setVoiceUnlocked(true)
    voiceUnlockedRef.current = true  // so speakAnswer sees it on the first answer
    if (!listening) handleMic()
  }

  // ── Retry ElevenLabs ─────────────────────────────────────────────────────────

  async function handleRetryElevenLabs() {
    resetElevenLabs()
    setTtsFallbackActive(false)
    setTtsError('')
    prewarmAudio()
    const toSpeak = textToSpeak(responseSpoken, response, responseBlocks)
    if (!toSpeak.trim()) return   // nothing real to say — never fall back to a canned line
    const session = ++ttsSessionRef.current
    setSpeaking(true)
    const result = await speak(toSpeak)
    if (ttsSessionRef.current !== session) return
    if (!sttIsStanleySpeaking()) setSpeaking(false)   // ElevenLabs: speak() returns when playback BEGINS; the speech gate says when it ends
    if (result.ok && result.provider === 'browser') {
      // ElevenLabs still quota'd — browser fallback kicked in again silently
      setTtsFallbackActive(true)
    } else if (result.ok && result.provider === 'elevenlabs') {
      // ElevenLabs working again
      setTtsFallbackActive(false)
    } else if (!result.aborted) {
      if (result.provider === 'elevenlabs') setTtsLastElevenError(result.error ?? '')
      setTtsError(result.error ?? 'unknown error')
    }
  }

  // ── Reset all voice state ─────────────────────────────────────────────────────

  function handleResetVoiceState() {
    resetVoiceState()
    setTtsFallbackActive(false)
    setTtsError('')
    setTtsLastElevenError('')
  }

  // ── PWA install ───────────────────────────────────────────────────────────────

  async function handleInstall() {
    if (!installPrompt) return
    installPrompt.prompt()
    const { outcome } = await installPrompt.userChoice
    if (outcome === 'accepted') setInstallPrompt(null)
  }

  // ── JSU command handler ───────────────────────────────────────────────────────

  function handleJsuCommand(key: JsuCommandKey) {
    let text = ''
    switch (key) {
      case 'webinar jak się uczyć':        text = buildJsuWebinarReport(jsuSummary); break
      case 'czemu kurs się nie sprzedaje': text = buildWhyCourseNotSelling(jsuSummary); break
      case 'funnel JSU':                   text = buildJsuFunnelReport(jsuSummary); break
      case 'porównaj webinary JSU':        text = buildCompareJsuWebinars(jsuSummary); break
      case 'deliverability':               text = buildDeliverabilityReport(jsuSummary); break
      case 'czy mailing siadł':            text = buildMailingDiagnosis(jsuSummary); break
      case 'attendance rate':              text = buildAttendanceRateReport(jsuSummary); break
      case 'kto był i kupił':              text = buildWhoAttendedAndBought(jsuSummary); break
    }
    speakAnswer(wrapResponse(text), key)
  }

  // ── Speech helpers ────────────────────────────────────────────────────────────

  function normalizeSpeech(raw: string): string {
    return raw
      .toLowerCase()
      .replace(/ą/g, 'a').replace(/ć/g, 'c').replace(/ę/g, 'e')
      .replace(/ł/g, 'l').replace(/ń/g, 'n').replace(/ó/g, 'o')
      .replace(/ś/g, 's').replace(/ź/g, 'z').replace(/ż/g, 'z')
      .replace(/[.,!?;:]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  }

  function isStopCommand(normalized: string): boolean {
    const stops = ['stop', 'stop speaking', 'przestan mowic', 'stop audio', 'quiet',
      'cisza', 'milcz', 'stop talking', 'zatrzymaj', 'stop george']
    return stops.some(s => normalized === s || normalized.startsWith(s + ' ') || normalized.endsWith(' ' + s))
  }

  // ── Voice input ───────────────────────────────────────────────────────────────

  function handleMic() {
    if (speaking) stopSpeaking()

    if (listening) {
      recognitionRef.current?.stop()
      setListening(false)
      return
    }

    setSttStatus('idle')
    setSttInterim('')
    setSttPrefillInput('')
    setTranscript('')

    const controller = startListening({
      onInterim: (text) => {
        setSttInterim(text)
        setTranscript(text)
      },
      onFinal: (result: SttResult) => {
        setListening(false)
        setSttLastFinal(result.transcript)
        setSttInterim('')
        setTranscript(result.transcript)
        setSttConfidence(result.confidence)
        // eslint-disable-next-line no-console
        console.log('GIENIU STT final', result)

        if (!result.accepted) {
          setSttStatus('rejected')
          setSttRejectionReason(result.rejectionReason ?? 'unknown')
          setSttPrefillInput(result.transcript)
          setThinking(false)
          return
        }

        setSttStatus('accepted')
        setSttRejectionReason('')

        const normalized = normalizeSpeech(result.transcript)
        if (isStopCommand(normalized)) {
          stopSpeaking()
          return
        }

        // Guard against self-interruption: if Stanley is still speaking, this final
        // is almost certainly his own voice/echo caught by the mic. Ignore it so he
        // is never cut off mid-sentence. (To interrupt on purpose, tap the mic — that
        // path calls stopSpeaking explicitly.)
        if (sttIsStanleySpeaking()) {
          setThinking(false)
          return
        }

        setThinking(true)
        if (debounceRef.current) clearTimeout(debounceRef.current)
        debounceRef.current = setTimeout(() => {
          void handleIntentQuery(result.transcript)
        }, 750)
      },
      onError: (msg) => {
        setListening(false)
        setThinking(false)
        // eslint-disable-next-line no-console
        console.warn('GIENIU STT error:', msg)
      },
      onEnd: () => {
        setListening(false)
      },
    })

    if (!controller) {
      speakAnswer(wrapResponse('Voice input is not supported in this browser. Use Chrome or Edge.'))
      return
    }

    recognitionRef.current = controller
    setListening(true)
  }

  // ── Derived ──────────────────────────────────────────────────────────────────

  // Panel-wide time range — every KPI below reads the same range so the panel is
  // never a mix of periods. monthTrend (≤31 days) feeds week AND month; fall back
  // to the 7-day trend before it loads.
  const rangeRows    = monthTrend.length > 0 ? monthTrend : trend
  const displayPerf  = resolveRangePerf(range, perf, rangeRows)
  const rangeSub     = rangeSubLabel(range)

  // "blended X · wyłączone Y" — or an admission that the split is unknown. Never
  // blank when it matters: a total that might hide Cogni, shown without saying
  // so, is the thing this card used to do.
  const adSpendSublabel: string | undefined = !displayPerf ? undefined
    : displayPerf.spend_split === 'unavailable'
      ? 'podział blended / wyłączone niedostępny'
      : (displayPerf.meta_spend_excluded ?? 0) > 0
        ? `blended ${fmtPln(displayPerf.meta_spend)} · wyłączone (Cogni) ${fmtPln(displayPerf.meta_spend_excluded)}`
        : undefined

  // Interactive KPI cards — per-day series for the selected range. For 'today' the
  // live view row isn't in rangeRows, so fold it in; the detail chart filters to
  // [from,to] itself. Toggling a card open/closed drives expandedMetric.
  const { from: rangeFrom, to: rangeTo } = rangeDates(range)
  const seriesRows: DailyPerformance[] = perf && !rangeRows.some(r => r.date === perf.date)
    ? [perf, ...rangeRows]
    : rangeRows
  const activeMetric = expandedMetric ? (KPI_METRICS[expandedMetric] ?? null) : null
  const toggleMetric = (id: string) => setExpandedMetric(m => (m === id ? null : id))
  // ── Chat-panel day digest — today vs yesterday, no Wake tap required ────────
  const digestTodayISO = businessToday()
  const digestYestISO  = new Date(Date.parse(digestTodayISO + 'T12:00:00Z') - 86400000)
    .toISOString().slice(0, 10)
  const digestRows     = monthTrend.length > 0 ? monthTrend : trend
  // perf is the live view row for today; fall back to the newest trend row when
  // today's row hasn't landed yet, and say so via digestStale.
  const digestToday    = perf ?? digestRows.find(r => r.date === digestTodayISO) ?? trend[0] ?? null
  const digestYesterday = digestRows.find(r => r.date === digestYestISO) ?? null
  const digestStale    = !perf && !digestRows.some(r => r.date === digestTodayISO) && !!digestToday

  const isToday      = range === 'today'
  const perfIsStale  = isToday && !perf && trend.length > 0
  // Real CPA / ROAS come from profit-data, the only source that knows which
  // orders are excluded from the blended set. The view's own real_cpa /
  // real_roas count every order including WSZTP, so they are the fallback only.
  const cpaBlended   = profitData?.ok ? (profitData.realCpa ?? null) : (displayPerf?.real_cpa ?? null)
  const roasBlended  = profitData?.ok ? (profitData.realRoas ?? null) : (displayPerf?.real_roas ?? null)
  // The Real CPA card's warning tint follows the 7-full-day alarm, set below.
  const jsuAlert     = !!jsuSummary && jsuSummary.bottleneck !== 'OK' && jsuSummary.bottleneck !== 'NO_DATA' && jsuSummary.bottleneck !== 'NO_SOURCES'

  // ── Goal progress (Command Center bars) — whole block follows the ONE range ───
  const goalToday   = businessToday()
  const goalYyyymm  = goalToday.slice(0, 7)
  const goalDayNum  = parseInt(goalToday.slice(8, 10), 10)
  const goalDaysIn  = daysInMonthOf(goalYyyymm)
  // Range word for dynamic headers + how many days of target the range covers.
  //
  // TODAY used to be prorated by hours elapsed (hours/24) and the result
  // COLOURED, so a normal morning printed "abnormally low". The in-progress day
  // now counts as one whole day of target — the bar simply is not full yet,
  // which is the truth — and anomalies are left to the alarm rules.
  const rangeWord   = range === 'today' ? 'TODAY' : range === 'yesterday' ? 'YESTERDAY' : range === 'week' ? 'THIS WEEK' : 'THIS MONTH'
  const rangeTargetDays = range === 'today' ? 1
                        : range === 'yesterday' ? 1
                        : range === 'week' ? 7
                        : goalDayNum
  /** FULL Warsaw days the range covers — 0 for TODAY. Gates every alarm colour. */
  const rangeFullDays = range === 'today' ? 0
                      : range === 'yesterday' ? 1
                      : range === 'week' ? 7
                      : Math.max(0, goalDayNum - 1)
  // PP orders for the selected range come from profit-data's product breakdown
  // (memory_pack = Pakiet Pamięciowy), which is scoped to the same range as everything else.
  const ppOrdersRange = profitData?.ok
    ? (profitData.productBreakdown?.find(p => p.productKey === 'memory_pack')?.orders ?? 0)
    : null
  // Orders and revenue for the range come from ONE counter, shared with the
  // COPY report and with Stanley's answers (src/lib/orderWindow.ts). They used
  // to be read off v_daily_wix_meta_performance, which still buckets the day by
  // UTC: for 2026-10-09…15 the view said 79 where `orders` holds 80, because
  // two orders sit in the 22:00–24:00 UTC window. Spend, impressions and clicks
  // still come from the view — those are Meta's own figures on Meta's own day.
  const orderWindow   = countOrdersInWindow(ordersData, rangeFrom, rangeTo)
  // Windows where orders outran the sync's one-row-per-run ceiling.
  //
  // OFF since 2026-10-20. Measured against the full Wix export it was right
  // twice in 211 flags — 0.9% precision — and an amber panel that cries wolf
  // 209 times teaches people to ignore amber everywhere else. The function is
  // still there and still tested; it just no longer gets to colour the screen.
  // See SYNC_BACKLOG_DETECTOR_ACTIVE in lib/orderWindow.ts.
  const syncHealth    = SYNC_BACKLOG_DETECTOR_ACTIVE && ordersData?.dailySeries
    ? assessSyncHealth(ordersData.recentCreatedAt ?? [])
    : null
  const rangeOrders   = orderWindow?.orders ?? displayPerf?.wix_orders ?? null
  const rangeRevenue  = orderWindow?.revenue ?? displayPerf?.wix_revenue ?? 0
  const ppExpected  = PP_ORDERS_TARGET * rangeTargetDays
  const ppGoal      = ppOrdersGoal(ppOrdersRange, ppExpected)
  const revGoal     = revenueGoal(rangeRevenue, rangeTargetDays, goalDaysIn)
  // ── Alarms ─────────────────────────────────────────────────────────────────
  // Every alarm runs on WHOLE Warsaw days taken from `orders`
  // (orders-data.dailySeries) — never on the daily view, which still buckets by
  // UTC, and never on the in-progress day. CPA and ROAS take their colour from
  // the 7-full-day figure rather than from whatever range is on screen: a
  // single day's CPA is noise.
  const dailySeries = ordersData?.dailySeries ?? []
  const last7 = dailySeries.slice(-7)
  const sevenComplete = last7.length === 7 && !last7.some(d => d.missing)

  // Spend comes from meta_ads_daily.date, which Meta reports in the ad
  // account's own timezone and which this fix deliberately leaves alone.
  const spendOn = (date: string) => rangeRows.find(r => r.date === date)?.meta_spend ?? null
  // Does the window have spend on every day? Used as a completeness gate only
  // — the CPA and ROAS themselves come from profit-data below.
  const spend7Complete = sevenComplete && last7.every(d => spendOn(d.date) != null)
  // CPA and ROAS for those 7 days come from profit-data, the same module the
  // card reads — NOT recomputed here. spend7 stays: it is only used to decide
  // whether the window has complete spend, never to divide by.
  const cpaRolling7  = spend7Complete && profit7?.ok ? (profit7.realCpa ?? null) : null
  const roasRolling7 = spend7Complete && profit7?.ok ? (profit7.realRoas ?? null) : null

  const alerts = evaluateAlerts({
    series: dailySeries,
    cpa: cpaBlended, cpaRolling7,
    roas: roasBlended, roasRolling7,
    fullDays: rangeFullDays,
    adDays: campaignDailyRows.filter(r => last7.some(d => d.date === r.date)),
    recordStartsOn: ordersData?.recordStartsOn ?? null,
  })
  const alertBy = (rule: string) => alerts.all.find(a => a.rule === rule)
  const creativeLeftOutMap = alerts.all.find(a => a.rule === 'KREACJA_CTR')?.values?.leftOut as Record<string, number> | undefined
  const creativeLeftOut = creativeLeftOutMap && Object.keys(creativeLeftOutMap).length > 0
    ? Object.entries(creativeLeftOutMap).map(([sc, n]) => `${sc} ${n}`).join(', ')
    : ''

  // Where the in-progress day sits against the same hour on past days. Context,
  // never a colour — this is what replaced "18 × hours/24".
  const nowHour = Math.floor(businessHoursSinceMidnight())
  const todayCtx = ordersData?.todayHourly
    ? todayContext(
        ordersData.todayHourly.hourly.slice(0, nowHour + 1).reduce((a, b) => a + b, 0),
        nowHour,
        dailySeries,
      )
    : null

  // Today vs yesterday AT THE SAME HOUR — the Skrót dnia comparison. Against a
  // finished yesterday, every morning read as a collapse.
  const yesterdayRow = dailySeries[dailySeries.length - 1]
  const ordersToHour = ordersData?.todayHourly && yesterdayRow?.hourly
    ? {
        today: ordersData.todayHourly.hourly.slice(0, nowHour + 1).reduce((a, b) => a + b, 0),
        yesterday: yesterdayRow.hourly.slice(0, nowHour + 1).reduce((a, b) => a + b, 0),
        hour: nowHour,
      }
    : null

  const cpaGoalRes  = cpaGoal(cpaBlended, undefined, alertBy('CPA'))
  const roasGoalRes = roasGoal(roasBlended, alertBy('ROAS'))

  // Profit KPI derived states — via mapProfitToSummary for canonical ProfitSummary shape
  const profitSummary     = profitData?.ok ? mapProfitToSummary(profitData) : null
  const profitEst         = profitSummary?.estimatedProfit ?? null
  const profitPositive    = profitEst != null && profitEst > 100
  const profitWarning     = profitEst != null && profitEst >= 0 && profitEst <= 100
  const profitDanger      = profitEst != null && profitEst < 0
  const hasUnknownRevenue = (profitData?.unknownRevenue ?? 0) > 0
  const ambiguousRev      = profitData?.ambiguousRevenue ?? 0
  const ambiguousMinMar   = profitData?.ambiguousMinMargin ?? 0
  const hasAmbiguous      = ambiguousRev > 0
  const unknownMarginRev  = profitData?.unknownMarginRevenue ?? 0
  const hasUnknownMargin  = unknownMarginRev > 0
  const conflicts         = profitData?.conflicts ?? []
  const profitMismatch    = profitData?.ok && profitData.ordersCount === 0 && (ordersData?.totals.today_orders ?? 0) > 0
  // Orders in the range that earned NO margin. Est. Profit is a sum over the
  // mapped orders only, so this number has to travel with it — on the card and
  // in the digest — or the card reads as complete when it is not.
  const noMarginCount     = profitData?.ok ? (profitData.noMarginOrdersCount ?? 0) : 0
  const noMarginFields    = profitData?.ok ? (profitData.noMarginFields ?? []) : []
  // EXCLUDED is not UNMAPPED. WSZTP is out of the blended figures on purpose
  // (the camp is off the ad funnel), so it gets its own line and is never part
  // of the "bez mapowania" count that asks somebody to close a gap.
  const excludedCount     = profitData?.ok ? (profitData.excludedOrdersCount ?? 0) : 0
  const excludedRevenue   = profitData?.ok ? (profitData.excludedRevenue ?? 0) : 0
  const excludedBreakdown = profitData?.ok ? (profitData.excludedBreakdown ?? []) : []

  // ── Clipboard export ─────────────────────────────────────────────────────────
  // The report is assembled from the variables already computed above for the
  // KPI cards — displayPerf, profitData, cpaBlended, campaignRows, the goal
  // results. It issues no queries of its own, so the exported figures and the
  // rendered figures are the same values, not two derivations of them.
  const handleCopyReport = useCallback(async () => {
    const markdown = buildReport({
      range,
      from: rangeFrom,
      to: rangeTo,
      rangeSub,
      buildHash: __BUILD_HASH__,
      generatedAt: new Date().toISOString(),
      // The report prints the SAME orders/revenue the cards do — one counter,
      // not three derivations. Spend and the Meta columns stay as they were.
      perf: displayPerf ? { ...displayPerf, wix_orders: rangeOrders ?? 0, wix_revenue: rangeRevenue } : null,
      prevPerf: aggregatePerf(prevTrendRows),
      orderWindow,
      dailyRows: trendRows,
      profit: profitData,
      cpa: cpaBlended,
      roas: roasBlended,
      campaignRows,
      campaignDailyRows,
      campaignError: campaignFetchError,
      alerts: alerts.all,
      todayContext: todayCtx,
      goals: {
        pp: ppGoal,
        revenue: revGoal,
        cpa: cpaGoalRes,
        roas: roasGoalRes,
        ppOrders: ppOrdersRange,
        ppTarget: Math.max(1, Math.round(ppExpected)),
        revenueTarget: MONTHLY_REVENUE_TARGET * (rangeTargetDays / goalDaysIn),
      },
    })
    const res = await copyText(markdown)
    setCopyState(res.ok ? 'copied' : 'error')
    if (!res.ok) console.error('COPY failed:', res.error)
    setTimeout(() => setCopyState('idle'), 2000)
  }, [
    range, rangeFrom, rangeTo, rangeSub, displayPerf, prevTrendRows, trendRows,
    profitData, cpaBlended, roasBlended, campaignRows, campaignDailyRows, campaignFetchError,
    ppGoal, revGoal, cpaGoalRes, roasGoalRes, ppOrdersRange, ppExpected,
    rangeTargetDays, goalDaysIn, alerts, todayCtx,
  ])

  // ── Render ───────────────────────────────────────────────────────────────────

  return (
    <div className="hud-layout">

      {/* Subtle animated pond backdrop — under the content, switches with theme */}
      <PondBackground theme={theme} />

      {/* Epic pond-at-dusk intro — plays once per app open, in sync with the fanfare */}
      <IntroSplash />

      <Sidebar active={section} onNavigate={setSection} jsuAlert={jsuAlert} onInstall={installPrompt ? handleInstall : undefined} />

      <div className="hud-main">
        <TopBar
          status={status}
          loading={loading}
          lastRefresh={lastRefresh}
          isStale={metaStats.isStale}
          onRefresh={() => { loadData(); loadAds(); loadRuns(); loadJsuFunnel(); loadOrdersData(); loadProfitData(); loadMonthTrend() }}
          onCopyReport={handleCopyReport}
          copyState={copyState}
          rangeLabel={RANGE_LABELS[range]}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          ambientOn={ambientOn}
          onToggleAmbient={toggleAmbient}
        />

        <div style={{ flex: 1, padding: '28px 32px', display: 'flex', flexDirection: 'column', gap: '28px', overflowY: 'auto' }}>

          {/* ── COMMAND CENTER ─────────────────────────────────────── */}
          {section === 'command-center' && (
            <>
              {/* Dziś: day rhythm + tasks (stanley-tasks); refreshed after every Q&A answer (task commands go there) */}
              <BriefCard onSpeak={handleSpeakText} speaking={speaking} extra={<PushButton />} />
              <TodayPanel refreshKey={dayRefresh} />

              {/* Time-range switcher — governs every KPI in this panel (Warsaw tz) */}
              <RangeSwitcher range={range} onChange={setRange} />

              {/* Subtle, silent result-mood accent — appears AFTER the answer, fades out */}
              {resultMood && (
                <div key={resultMoodSeq} className={`result-mood result-mood--${resultMood}`} aria-hidden="true" />
              )}

              {loading ? (
                <div style={{ color: 'var(--muted)', fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }}>Loading data…</div>
              ) : (
                <>
                  {perfIsStale && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.76rem', color: 'var(--amber)', padding: '8px 14px', background: 'rgba(251,191,36,0.06)', border: '1px solid rgba(251,191,36,0.2)', borderRadius: '3px' }}>
                      No data for today yet — showing latest available: {trend[0]?.date}
                    </div>
                  )}
                  {!perfIsStale && !displayPerf && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.76rem', color: 'var(--muted)', padding: '8px 14px', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '3px' }}>
                      Brak danych dla zakresu: {RANGE_LABELS[range]}{rangeSub ? ` (${rangeSub})` : ''}.
                    </div>
                  )}
                  {/* Row 1: core metrics + profit */}
                  <div className="kpi-grid">
                    <KPICard
                      label="Wix Orders"
                      value={fmtNum(rangeOrders)}
                      sublabel={orderWindow?.partialDay
                        ? `w tym ${orderWindow.partialDay.date} w toku (stan na ${String(orderWindow.partialDay.hour).padStart(2, '0')}:00)`
                        : perfIsStale ? trend[0]?.date : undefined}
                      onClick={() => toggleMetric('wix_orders')}
                      active={expandedMetric === 'wix_orders'}
                    />
                    <KPICard
                      label="Wix Revenue"
                      value={fmtPln(rangeRevenue)}
                      accent
                      sublabel={orderWindow?.partialDay ? 'ostatnia doba w toku' : perfIsStale ? trend[0]?.date : undefined}
                      onClick={() => toggleMetric('wix_revenue')}
                      active={expandedMetric === 'wix_revenue'}
                    />
                    {/* TOTAL, with the split underneath. displayPerf.meta_spend is the
                        BLENDED part (what CPA divides by); the card shows what Meta
                        actually spent and says how much of it was kept out of the
                        blended figures — otherwise the card, the CPA and the
                        campaign section all quote slightly different spends. */}
                    <KPICard
                      label="Ad Spend"
                      value={fmtPln(displayPerf ? totalSpendOf(displayPerf) : null)}
                      sublabel={adSpendSublabel ?? (perfIsStale ? trend[0]?.date : undefined)}
                      onClick={() => toggleMetric('meta_spend')}
                      active={expandedMetric === 'meta_spend'}
                    />
                    <KPICard
                      label="Est. Profit"
                      value={profitEst != null ? fmtPln(profitEst) : '—'}
                      positive={profitPositive}
                      warning={profitWarning}
                      danger={profitDanger}
                      sublabel={[
                        profitData?.estimatedProfitBasis
                          ? `Margin − ad spend (${profitData.estimatedProfitBasis})`
                          : 'Margin − ad spend',
                        noMarginCount > 0 ? `${noMarginCount} bez mapowania` : null,
                        excludedCount > 0 ? `${excludedCount} WSZTP poza blended` : null,
                      ].filter(Boolean).join(' · ')}
                      onClick={() => toggleMetric('est_profit')}
                      active={expandedMetric === 'est_profit'}
                    />
                    <KPICard
                      label="Real CPA"
                      value={cpaBlended != null ? fmtPln(cpaBlended) : '—'}
                      warning={alertBy('CPA')?.severity === 'red' || alertBy('CPA')?.severity === 'amber'}
                      sublabel={excludedCount > 0 ? 'Ad spend ÷ zam. (bez WSZTP)' : 'Ad spend ÷ zamówienia'}
                      onClick={() => toggleMetric('real_cpa')}
                      active={expandedMetric === 'real_cpa'}
                    />
                    <KPICard
                      label="Real ROAS"
                      value={fmtRoas(roasBlended)}
                      sublabel={excludedCount > 0 ? 'Revenue ÷ ad spend (bez WSZTP)' : 'Revenue ÷ ad spend'}
                      onClick={() => toggleMetric('real_roas')}
                      active={expandedMetric === 'real_roas'}
                    />
                  </div>

                  {/* Goal progress bars — KPI realization vs business targets */}
                  <div className="panel-illuminate card">
                    <div className="section-title section-title-gold" style={{ marginBottom: '14px' }}>Goal Progress · {rangeWord}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '18px 28px' }}>
                      <GoalBar
                        label={`PP orders ${rangeWord}`}
                        valueText={`${ppOrdersRange ?? '—'} / ${Math.max(1, Math.round(ppExpected))}`}
                        pct={ppGoal.pct}
                        status={ppGoal.status}
                        note={ppGoal.note}
                      />
                      <GoalBar
                        label={`Revenue ${rangeWord}`}
                        valueText={`${fmtNum(Math.round(rangeRevenue))} PLN`}
                        pct={revGoal.pct}
                        status={revGoal.status}
                        note={revGoal.note}
                      />
                      <GoalBar
                        label="Real CPA (cel <40)"
                        valueText={displayPerf?.real_cpa != null ? `${fmtPln(displayPerf.real_cpa)}` : '—'}
                        pct={cpaGoalRes.pct}
                        status={cpaGoalRes.status}
                        note={cpaGoalRes.note}
                      />
                      <GoalBar
                        label="Real ROAS (cel ≥2x)"
                        valueText={fmtRoas(displayPerf?.real_roas)}
                        pct={roasGoalRes.pct}
                        status={roasGoalRes.status}
                        note={roasGoalRes.note}
                      />
                    </div>
                    <div style={{ marginTop: '12px', fontFamily: 'var(--font-mono)', fontSize: '0.66rem', color: 'var(--muted2)' }}>
                      Cały blok podąża za wybranym zakresem ({rangeWord}). To są CELE — postęp, nie alarmy; pasek niepełny nie znaczy, że coś jest nie tak. PP = Pakiet Pamięciowy, cel 18/pełną dobę. Revenue vs cel strategiczny 100 000 PLN/mies., prorata do długości zakresu. CPA i ROAS kolorowane WYŁĄCZNIE z 7 ostatnich pełnych dób — krótszy zakres pokazuje liczbę bez oceny. Anomalie są w sekcji ALARMY niżej.
                    </div>
                  </div>

                  {/* ── ALARMY ────────────────────────────────────────────
                      The only block allowed to be red. Everything here is
                      measured over WHOLE Warsaw days; the in-progress day
                      appears as context only. */}
                  <div className="panel-illuminate card">
                    <div className="section-title section-title-gold" style={{ marginBottom: '12px' }}>
                      Alarmy · pełne doby
                    </div>

                    {/* RED ONLY. Amber is a state, not an event — it is true about a
                        quarter of the time by construction, so putting it here would
                        make this panel permanently non-empty and stop anyone reading
                        it. See NOTIFYING_SEVERITIES in netlify/shared/alertRules.js;
                        the split lives there, not in this file. */}
                    {alerts.notifying.length === 0 && webinarMailRed.length === 0 ? (
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.76rem', color: 'var(--emerald)' }}>
                        Brak aktywnych alarmów.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <MailAlertLines alerts={webinarMailRed} />
                        {alerts.notifying.map((a, i) => (
                          <div
                            key={`${a.rule}-${i}`}
                            style={{
                              fontFamily: 'var(--font-mono)', fontSize: '0.76rem', lineHeight: 1.6,
                              padding: '8px 12px', borderRadius: '3px',
                              color: a.severity === 'red' ? 'var(--red)' : 'var(--amber)',
                              background: a.severity === 'red' ? 'rgba(239,68,68,0.07)' : 'rgba(251,191,36,0.07)',
                              border: `1px solid ${a.severity === 'red' ? 'rgba(239,68,68,0.25)' : 'rgba(251,191,36,0.25)'}`,
                            }}
                          >
                            <b>{a.rule}</b> — {a.message}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Amber, said quietly and NOT as something to act on. Without
                        this an amber tile has no explanation anywhere; with it as an
                        alarm above, the panel would never be empty. */}
                    {alerts.active.filter(a => !isNotifying(a)).length > 0 && (
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: 'var(--muted2)', marginTop: '12px', lineHeight: 1.6 }}>
                        STAN (nie wymaga reakcji):
                        {alerts.active.filter(a => !isNotifying(a)).map((a, i) => (
                          <div key={`state-${i}`} style={{ marginTop: 4 }}>
                            <b>{a.rule}</b> — {a.message}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* The in-progress day: where it sits, with no verdict. */}
                    {todayCtx && (
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.7rem', color: 'var(--muted2)', marginTop: '12px', lineHeight: 1.6 }}>
                        DZIŚ (informacyjnie, bez oceny): {todayCtx.note}
                      </div>
                    )}

                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.64rem', color: 'var(--muted2)', marginTop: '10px', lineHeight: 1.6 }}>
                      Progi z pomiaru 2026-10-20 · 130 pełnych dób od 2026-06-12 · zamówienia &gt; {ALERT_RULES.ORDER_MIN_AMOUNT_PLN} zł · po deduplikacji 15-20.08.
                      Statyczne: krocząca percentyla spada razem ze sprzedażą, więc powolny zjazd nigdy by nie odpalił alarmu.
                      Przeliczanie ręczne, raz na kwartał (<code>npm run alerts</code>).
                    </div>

                    {/* Which campaigns the creative alarms (CTR, frequency, click→checkout)
                        read — their thresholds were measured on PP. Always shown, so a
                        quiet line is not read as "every campaign checked". */}
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.64rem', color: 'var(--muted2)', marginTop: '6px', lineHeight: 1.6 }}>
                      {CREATIVE_ALARM_NOTE}
                      {creativeLeftOut ? ` — pominięto wiersze: ${creativeLeftOut}` : ''}
                    </div>

                    {/* Rules that cannot run, named rather than silently absent. */}
                    {alerts.refusals.length > 0 && (
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: 'var(--muted2)', marginTop: '10px', lineHeight: 1.6 }}>
                        {alerts.refusals.map((a, i) => (
                          <div key={`ref-${i}`} style={{ marginTop: i ? 6 : 0 }}>
                            <b>{a.rule}</b> — {a.message}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Row 2: margin/profit detail — now range-aware (profit endpoint
                      accepts from/to), so it shows for every range. */}
                  <div className="kpi-grid" style={{ marginTop: '4px' }}>
                    <KPICard
                      label="Margin Pre-Ads"
                      value={profitSummary ? fmtPln(profitSummary.marginBeforeAds) : '—'}
                      sublabel="Known margin"
                      onClick={() => toggleMetric('margin_before_ads')}
                      active={expandedMetric === 'margin_before_ads'}
                    />
                    <KPICard
                      label="Profit / Order"
                      value={profitSummary && (profitData?.ordersCount ?? 0) > 0 ? fmtPln(profitSummary.profitPerOrder) : '—'}
                      positive={profitPositive}
                      danger={profitDanger}
                      sublabel="After ad spend"
                      onClick={() => toggleMetric('profit_per_order')}
                      active={expandedMetric === 'profit_per_order'}
                    />
                    <KPICard
                      label="Margin ROAS"
                      value={profitSummary?.realRoas != null ? `${profitSummary.realRoas.toFixed(2)}×` : '—'}
                      sublabel="Revenue ÷ ad spend"
                      onClick={() => toggleMetric('margin_roas')}
                      active={expandedMetric === 'margin_roas'}
                    />
                    <KPICard
                      label="Unmapped Rev."
                      value={profitData?.ok ? fmtPln(profitData.unknownRevenue) : '—'}
                      warning={hasUnknownRevenue}
                      sublabel={hasUnknownRevenue ? 'Needs margin mapping' : 'All mapped'}
                      onClick={() => toggleMetric('unmapped_rev')}
                      active={expandedMetric === 'unmapped_rev'}
                    />
                    {excludedCount > 0 && (
                      <KPICard
                        label="WSZTP (poza blended)"
                        value={fmtPln(excludedRevenue)}
                        dim
                        sublabel={`${excludedCount} zam. · bez marży, poza CPA/ROAS`}
                        onClick={() => toggleMetric('wsztp_excluded')}
                        active={expandedMetric === 'wsztp_excluded'}
                      />
                    )}
                    <KPICard
                      label="Ambiguous Rev."
                      value={profitData?.ok ? fmtPln(ambiguousRev) : '—'}
                      warning={hasAmbiguous}
                      sublabel={hasAmbiguous ? `${profitData?.ambiguousOrdersCount ?? 0} zam. · min. ${fmtPln(ambiguousMinMar)}` : 'None ambiguous'}
                      onClick={() => toggleMetric('ambiguous_rev')}
                      active={expandedMetric === 'ambiguous_rev'}
                    />
                    <KPICard
                      label="Unknown Margin"
                      value={profitData?.ok ? fmtPln(unknownMarginRev) : '—'}
                      warning={hasUnknownMargin}
                      sublabel={hasUnknownMargin ? `${profitData?.unknownMarginOrdersCount ?? 0} zam. · marży brak w katalogu` : 'None'}
                      onClick={() => toggleMetric('unknown_margin_rev')}
                      active={expandedMetric === 'unknown_margin_rev'}
                    />
                  </div>

                  {/* Row 3: Meta ad efficiency — range-aware, derived from the daily
                      performance view (impressions/clicks/spend) for the chosen range. */}
                  {displayPerf && (displayPerf.impressions > 0 || displayPerf.clicks > 0) && (() => {
                    const totalClicks      = displayPerf.clicks ?? 0
                    const totalLinkClicks  = displayPerf.link_clicks ?? 0
                    const totalImpressions = displayPerf.impressions ?? 0
                    // TOTAL: the clicks and impressions here include Cogni's, so the
                    // spend must too. displayPerf.meta_spend alone is blended and
                    // would put CPC and CPM below the Campaigns section's by exactly
                    // Cogni's share.
                    const totalSpend       = totalSpendOf(displayPerf)
                    const ctr  = totalImpressions > 0 ? totalLinkClicks / totalImpressions * 100 : null
                    const cpc  = totalClicks > 0      ? totalSpend / totalClicks : null
                    const cpm  = totalImpressions > 0 ? totalSpend / totalImpressions * 1000 : null
                    return (
                      <div className="kpi-grid" style={{ marginTop: '4px' }}>
                        <KPICard label="CTR" value={fmtPct(ctr)} sublabel="Link clicks ÷ impr." onClick={() => toggleMetric('ctr')} active={expandedMetric === 'ctr'} />
                        <KPICard label="CPC" value={fmtPln(cpc)} sublabel="Spend / clicks" onClick={() => toggleMetric('cpc')} active={expandedMetric === 'cpc'} />
                        <KPICard label="CPM" value={fmtPln(cpm)} sublabel="Spend ÷ 1000 impr." onClick={() => toggleMetric('cpm')} active={expandedMetric === 'cpm'} />
                        <KPICard label="Total Clicks" value={fmtNum(totalClicks)} dim sublabel="All campaigns" onClick={() => toggleMetric('clicks')} active={expandedMetric === 'clicks'} />
                        <KPICard label="Impressions" value={fmtNum(totalImpressions)} dim sublabel="All campaigns" onClick={() => toggleMetric('impressions')} active={expandedMetric === 'impressions'} />
                        <KPICard label="Meta Attr." value={fmtNum(displayPerf.meta_purchases ?? 0)} dim sublabel="Meta purchases" onClick={() => toggleMetric('meta_attr')} active={expandedMetric === 'meta_attr'} />
                      </div>
                    )
                  })()}

                  {/* Interactive KPI detail — expands below the card grids for the clicked
                      metric, in the current range. ≥2-day ranges → per-day time series
                      (each day from its own components); <2 days → per-campaign breakdown. */}
                  {activeMetric && (
                    <KpiDetailChart
                      metric={activeMetric}
                      from={rangeFrom}
                      to={rangeTo}
                      dailyRows={seriesRows}
                      campaignRows={campaignRows}
                      onClose={() => setExpandedMetric(null)}
                    />
                  )}

                  {/* Profit data warnings — today-scoped like the profit endpoint */}
                  {isToday && profitMismatch && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: 'var(--orange)', padding: '6px 12px', background: 'rgba(251,146,60,0.06)', border: '1px solid rgba(251,146,60,0.2)', borderRadius: '3px' }}>
                      ⚠ Profit endpoint returned 0 orders but ordersData shows orders today — filter mismatch or stale cache.
                    </div>
                  )}
                  {hasUnknownRevenue && !profitMismatch && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: 'var(--orange)', padding: '6px 12px', background: 'rgba(251,146,60,0.06)', border: '1px solid rgba(251,146,60,0.2)', borderRadius: '3px' }}>
                      ⚠ {fmtPln(profitData!.unknownRevenue)} revenue from unmapped products — contribution margin not included in Est. Profit.
                    </div>
                  )}
                  {hasAmbiguous && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: 'var(--amber)', padding: '6px 12px', background: 'rgba(251,191,36,0.06)', border: '1px solid rgba(251,191,36,0.2)', borderRadius: '3px' }}>
                      ⚠ {fmtPln(ambiguousRev)} z {profitData?.ambiguousOrdersCount ?? 0} zamówień AMBIGUOUS — kwota powyżej ceny katalogowej, której nie tłumaczy całkowita wielokrotność (±15%). W przychodzie, NIE w EST. PROFIT. Dolne oszacowanie marży: <b>≥ {fmtPln(ambiguousMinMar)}</b> (minimum, poza EST. PROFIT).
                    </div>
                  )}
                  {hasUnknownMargin && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: 'var(--muted2)', padding: '6px 12px', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '3px' }}>
                      ℹ {fmtPln(unknownMarginRev)} z {profitData?.unknownMarginOrdersCount ?? 0} zamówień — <b>znany produkt, marży nie ma w katalogu</b> (nie „nierozpoznany"). W przychodzie, poza EST. PROFIT. Dopisz marżę w productCatalog.js, żeby weszła.
                    </div>
                  )}
                  {/* EXCLUDED is a decision, not a gap. Its own line, its own words —
                      never added to the "bez mapowania" count that asks for action. */}
                  {excludedCount > 0 && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: 'var(--muted2)', padding: '6px 12px', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '3px', lineHeight: 1.7 }}>
                      ⓘ <b>WSZTP (poza blended)</b> — {excludedCount} zam. · {fmtPln(excludedRevenue)}. Celowo poza EST. PROFIT, REAL CPA i REAL ROAS: obóz jest odcięty od lejka reklamowego, więc jedno zamówienie 3450 zł zniekształciłoby dzienny blended. To <b>nie</b> jest „bez mapowania" — nic tu nie brakuje.
                      {excludedBreakdown.map(e => (
                        <div key={e.productKey} style={{ marginLeft: 8 }}>
                          • {e.displayName}: {e.orders} zam. · {fmtPln(e.revenue)} — marża nieustalona, {e.reason}
                        </div>
                      ))}
                    </div>
                  )}
                  {conflicts.length > 0 && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: 'var(--orange)', padding: '6px 12px', background: 'rgba(251,146,60,0.06)', border: '1px solid rgba(251,146,60,0.2)', borderRadius: '3px', lineHeight: 1.7 }}>
                      ⚠ PRICE/NAME CONFLICT — {conflicts.length} zamówień zmapowano po CENIE (cena nadrzędna), choć nazwa wskazywała inny produkt:
                      {conflicts.slice(0, 6).map((c, i) => (
                        <div key={i} style={{ marginLeft: 8 }}>
                          • {c.price_amount} PLN → <b>{c.price_product}</b> (po cenie); nazwa: „{(c.product_name_raw || '').slice(0, 34)}" → {c.name_product}
                        </div>
                      ))}
                      {conflicts.length > 6 && <div style={{ marginLeft: 8 }}>…+{conflicts.length - 6} więcej</div>}
                    </div>
                  )}
                  {(profitData?.emailNormReclassified ?? 0) > 0 && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: 'var(--muted2)', padding: '6px 12px', background: 'rgba(99,211,199,0.06)', border: '1px solid rgba(99,211,199,0.2)', borderRadius: '3px' }}>
                      ℹ {profitData!.emailNormReclassified} order(s) classified via email→webinar match — treated as JSU.
                    </div>
                  )}
                </>
              )}

              {/* Campaign inspector — pick a campaign (or All) for the selected range */}
              <CampaignInspector
                rows={campaignRows}
                loading={campaignRowsLoading}
                rangeLabel={RANGE_LABELS[range]}
                wixCpa={cpaBlended}
                wixRoas={roasBlended}
                globalSpend={displayPerf ? totalSpendOf(displayPerf) : null}
                spendSplit={campaignSpendSplit}
              />

              {/* ŚWIAT META — built, not shown. meta_ads_daily holds 5 purchases
                  where Business Manager reports 46 for the same week, so the
                  section would be a panel of wrong numbers. See
                  META_WORLD_ACTIVE in lib/orderWindow.ts. */}
              {META_WORLD_ACTIVE && (
                <MetaWorldPanel rows={campaignRows} rangeLabel={RANGE_LABELS[range]} />
              )}

              <div className="panel-illuminate card">
                <div className="section-title section-title-gold" style={{ marginBottom: '10px' }}>Revenue Trend · {RANGE_LABELS[range]} ({rangeFrom} → {rangeTo})</div>
                <RevenueTrendChart rows={trendRows} prevRows={prevTrendRows} campaignRows={campaignRows} from={rangeFrom} to={rangeTo} loading={loading} />
                <div style={{ marginTop: '8px', display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: 'var(--muted2)' }}>Hover: wszystkie serie dnia · Klik punkt: rozbicie per kampania · Przełącznik serii + linia poprzedniego okresu (przerywana)</span>
                </div>
              </div>
            </>
          )}

          {/* ── CAMPAIGNS ─────────────────────────────────────────── */}
          {section === 'campaigns' && (
            <div className="panel-illuminate card">
              <CampaignsPanel />
            </div>
          )}

          {/* ── WEBINARS ──────────────────────────────────────────── */}
          {section === 'webinars' && (
            <div className="panel-illuminate card">
              <WebinarFunnelPanel
                onCommand={handleJsuCommand}
                gieniuResponse=""
              />
            </div>
          )}

          {/* ── WEBINAR MAILS ─────────────────────────────────────── */}
          {section === 'webinar-mails' && (
            <div className="panel-illuminate card">
              <WebinarMailPanel />
            </div>
          )}

          {/* ── INBOX (Gmail triage, approved replies) ─────────────── */}
          {section === 'inbox' && (
            <div className="panel-illuminate card">
              <MailPanel />
            </div>
          )}

          {/* ── DIAGNOSTICS ───────────────────────────────────────── */}
          {section === 'diagnostics' && (
            <DiagnosticsPanel
              perf={perf}
              trend={trend}
              ads={ads}
              runs={runs}
              runsLoading={runsLoading}
              jsuSummary={jsuSummary}
              opsWeekReport={opsWeekReport}
              opsWeekLoading={opsWeekLoading}
              ttsLastElevenError={ttsLastElevenError}
              ttsFallbackActive={ttsFallbackActive}
              browserVoiceInfo={browserVoiceInfo}
              englishVoiceCount={englishVoiceCount}
              lastIntent={lastIntent}
              lastIntentConfidence={lastIntentConfidence}
              llmConnected={llmConnected}
              sttLastFinal={sttLastFinal}
              sttInterim={sttInterim}
              sttConfidence={sttConfidence}
              sttStatus={sttStatus}
              sttRejectionReason={sttRejectionReason}
              lastRefresh={lastRefresh}
              profitDataDate={profitData?.ok ? profitData.dateWarsaw ?? null : null}
              profitDataOrders={profitData?.ok ? profitData.ordersCount : null}
              syncHealth={syncHealth}
              migrations={ordersData?.migrations}
              migrationRegisterMissing={ordersData?.migrationRegisterMissing}
              migrationRegisterError={ordersData?.migrationRegisterError}
            />
          )}

        </div>
      </div>

      <RightPanel
        response={response}
        blocks={responseBlocks}
        chart={responseChart}
        lastQuery={lastQuery}
        voiceUnlocked={voiceUnlocked}
        onStartStanleyVoice={handleStartStanleyVoice}
        onWake={handleWakeAndBrief}
        onQuery={handleIntentQuery}
        speaking={speaking}
        thinking={thinking}
        onSpeak={handleSpeakAgain}
        onMic={handleMic}
        listening={listening}
        muted={muted}
        onMuteToggle={() => setMuted(m => !m)}
        transcript={transcript}
        ttsError={ttsError}
        ttsLastElevenError={ttsLastElevenError}
        ttsFallbackActive={ttsFallbackActive}
        onRetryElevenLabs={handleRetryElevenLabs}
        browserVoiceInfo={browserVoiceInfo}
        englishVoiceCount={englishVoiceCount}
        onResetVoiceState={handleResetVoiceState}
        sttStatus={sttStatus}
        sttConfidence={sttConfidence}
        sttRejectionReason={sttRejectionReason}
        sttPrefillInput={sttPrefillInput}
        digestToday={digestToday}
        digestYesterday={digestYesterday}
        digestStale={digestStale}
        digestDateLabel={digestToday?.date}
        digestUnmappedCount={noMarginCount}
        digestUnmappedFields={noMarginFields}
        digestExcludedCount={excludedCount}
        digestExcludedRevenue={excludedRevenue}
        digestOrdersToHour={ordersToHour}
      />

      {/* The daily brief is ready: a tap on an empty part of the page (or this button) plays it. */}
      {briefReady && !muted && (
        <div role="status" className="brief-banner">
          <span className="brief-banner-text">The daily brief is ready, sir.</span>
          <button type="button" className="btn-sm" onClick={() => { void startBrief() }}>▶ Play it</button>
          <button type="button" className="btn-sm" onClick={() => { briefDismissedRef.current = briefReady.date; setBriefReady(null) }}>Later</button>
        </div>
      )}

      {/* Mobile bottom nav */}
      <MobileNav active={section} onNavigate={setSection} jsuAlert={jsuAlert} />

      {/* Build stamp — always visible, bottom-right */}
      <div className="build-stamp">
        STANLEY build: {__BUILD_HASH__}
      </div>

      {/* Emotional reaction system — fixed overlay, one animation at a time */}
      <ReactionSystem />

    </div>
  )
}
