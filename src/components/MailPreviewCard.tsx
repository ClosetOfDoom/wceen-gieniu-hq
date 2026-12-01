// MailPreviewCard — the mail Stanley is about to send, as it will look in the inbox (Filip 2026-12-01: "pokaże u siebie
// w panelu podgląd wiadomości - treść temat nadawca itp." and then: "powinienem mieć podgląd na full screen albo na
// większej jego części"). A new preview opens LARGE at once (an overlay over the whole app, the mail at inbox width,
// the subjects and the answers on top); the small card in Stanley's panel reopens it. The HTML is the one that goes to
// Wix (link filled in), in a sandboxed frame: no scripts, no navigation out of the app.

import { useEffect, useState } from 'react'

export interface MailPreview {
  subject: string
  subjects?: string[]
  fromName: string
  recipients: number | null
  sendAt: string
  url?: string
  html: string | null
}

const fmt = (iso: string) => new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))

function Details({ preview }: { preview: MailPreview }) {
  return (
    <div style={{ fontSize: '0.92rem', lineHeight: 1.55 }}>
      <div><b>Subject:</b> {preview.subject}</div>
      <div><b>From:</b> {preview.fromName} · <b>To:</b> {preview.recipients ?? 'NO DATA'} e-mail subscribers · <b>When:</b> {fmt(preview.sendAt)}</div>
      {preview.url && <div style={{ overflowWrap: 'anywhere' }}><b>Link:</b> {preview.url}</div>}
    </div>
  )
}

export function MailPreviewCard({ preview, onReply }: { preview: MailPreview; onReply?: (text: string) => void }) {
  const [full, setFull] = useState(true)
  const [change, setChange] = useState('')
  // Every NEW preview opens large.
  useEffect(() => { setFull(true); setChange('') }, [preview.html, preview.subject, preview.sendAt])
  useEffect(() => {
    if (!full) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFull(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [full])

  const reply = (text: string) => { setFull(false); onReply?.(text) }
  const subjects = preview.subjects?.length ? preview.subjects : [preview.subject]

  return (
    <>
      <div className="mail-preview-card" style={{ border: '1px solid var(--border-gold)', borderRadius: 8, background: 'var(--surface)', marginBottom: 14, padding: '10px 12px' }}>
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: 'var(--gold)', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 4 }}>Mail preview</div>
        <Details preview={preview} />
        <button type="button" className="btn-sm" style={{ marginTop: 8 }} onClick={() => setFull(true)}>⤢ Open the preview full screen</button>
      </div>

      {full && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Mail preview"
          onClick={(e) => { if (e.target === e.currentTarget) setFull(false) }}
          style={{ position: 'fixed', inset: 0, zIndex: 300, background: 'rgba(8, 14, 20, 0.72)', display: 'flex', justifyContent: 'center', alignItems: 'stretch', padding: 'min(3vh, 24px) min(3vw, 24px)' }}
        >
          <div style={{ width: '100%', maxWidth: 980, display: 'flex', flexDirection: 'column', background: 'var(--surface, #fff)', borderRadius: 10, overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.45)' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', display: 'grid', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <Details preview={preview} />
                <button type="button" className="btn-sm" onClick={() => setFull(false)} aria-label="Close the preview">✕ Close</button>
              </div>
              {onReply && (
                <>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {subjects.map((s, i) => (
                      <button key={s} type="button" className="btn-sm" style={{ textAlign: 'left' }} onClick={() => reply(i === 0 ? 'wyślij' : `wyślij ${i + 1}`)} title={`Send with this subject: ${s}`}>
                        ✉ Send with subject {i + 1}: „{s}”
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    <button type="button" className="btn-sm" onClick={() => reply('wyślij test')}>Send a test to the test inbox</button>
                    <button type="button" className="btn-sm" onClick={() => reply('nie')}>Don't send</button>
                    <form style={{ display: 'flex', gap: 6, flex: '1 1 260px', minWidth: 0 }} onSubmit={(e) => { e.preventDefault(); if (change.trim()) reply(change.trim()) }}>
                      <input
                        type="text" value={change} onChange={(e) => setChange(e.target.value)}
                        placeholder="What to change (e.g. krócej, dodaj o certyfikacie, zmień temat na …)"
                        style={{ flex: 1, minWidth: 0, padding: '8px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg, #fff)', color: 'var(--text)' }}
                      />
                      <button type="submit" className="btn-sm" disabled={!change.trim()}>Rewrite</button>
                    </form>
                  </div>
                </>
              )}
            </div>
            {preview.html ? (
              <iframe title="Mail preview (full)" sandbox="" srcDoc={preview.html} style={{ flex: 1, width: '100%', border: 0, background: '#f3f4f6', minHeight: 0 }} />
            ) : (
              <div style={{ padding: 16, fontFamily: 'var(--font-mono)' }}>NO DATA: no HTML in this preview.</div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
