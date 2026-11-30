// BriefCard — "Daily brief" on HOME: the newest 09:00 brief (stanley-brief), with a listen button
// (the same TTS path as the answers: Auto-speak voice). Numbers are the server's; nothing is computed here.
// Phone: the card opens as the short spoken summary only (a few lines); the sections are one tap away, so the first screen is not a wall of text.
import { useEffect, useState, type ReactNode } from 'react'
import { fetchLatestBrief, type DailyBrief } from '../services/stanleyBrief'
import { useIsMobile } from '../hooks/useIsMobile'

export function BriefCard({ onSpeak, speaking, extra }: { onSpeak: (text: string) => void; speaking: boolean; extra?: ReactNode }) {
  const mobile = useIsMobile()
  const [brief, setBrief] = useState<DailyBrief | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    fetchLatestBrief().then((b) => { setBrief(b); setError(null) }).catch((e: unknown) => setError(String((e as Error)?.message ?? e)))
  }, [])

  // Desktop shows the sales and attention sections at once; a phone shows only the summary until "Show the whole brief".
  const sections = brief
    ? (open ? brief.sections : mobile ? [] : brief.sections.filter((s) => s.id === 'sprzedaz' || s.id === 'uwaga'))
    : []
  const attention = brief?.sections.find((s) => s.id === 'uwaga')?.lines.length ?? 0

  return (
    <div className="panel-illuminate card brief-card">
      <div className="section-title section-title-gold brief-head">
        <span>Daily brief{brief ? ` · ${brief.date}` : ''}</span>
        <span className="brief-actions">
          {brief && (
            <button type="button" className="btn-sm" onClick={() => onSpeak(brief.speech)} aria-pressed={speaking}>
              {speaking ? '■ Stop' : '🔊 Listen'}
            </button>
          )}
          {extra}
        </span>
      </div>
      {error && <div className="brief-note" style={{ color: 'var(--amber)' }}>NO DATA: stanley-brief ({error})</div>}
      {brief === undefined && !error && <div className="brief-note">Loading the brief…</div>}
      {brief === null && <div className="brief-note">No brief yet. The first one is written at 09:00.</div>}
      {brief && (
        <>
          {brief.intro && <p className={`brief-intro${open ? '' : ' brief-intro-clamp'}`}>{brief.intro}</p>}
          {sections.map((s) => (
            <div key={s.id} className="brief-section">
              <div className="brief-section-title">{s.title}</div>
              <ul className="brief-lines">
                {s.lines.map((l, i) => <li key={i}>{l}</li>)}
              </ul>
            </div>
          ))}
          {mobile && !open && attention > 0 && <div className="brief-note">{attention} {attention === 1 ? 'question waits' : 'questions wait'} for you in the full brief.</div>}
          <button type="button" className="btn-sm brief-toggle" onClick={() => setOpen(!open)}>
            {open ? 'Collapse' : 'Show the whole brief'}
          </button>
          {(open || !mobile) && (
            <div className="brief-foot">
              Numbers computed by code{brief.llm.used ? `; the spoken briefing was written by the model (${brief.llm.provider}), sentences with a number outside the brief removed: ${brief.llm.removed}` : '; no model briefing'}.
            </div>
          )}
        </>
      )}
    </div>
  )
}
