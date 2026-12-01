// MailPreviewCard — the mail Stanley is about to send, as it will look in the inbox (Filip 2026-12-01: "pokaże u siebie
// w panelu podgląd wiadomości - treść temat nadawca itp."). The HTML is the same one that goes to Wix (link filled in);
// it is shown in a sandboxed frame (no scripts, no navigation out of the panel).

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

export function MailPreviewCard({ preview }: { preview: MailPreview }) {
  return (
    <div className="mail-preview-card" style={{ border: '1px solid var(--border-gold)', borderRadius: 8, background: 'var(--surface)', marginBottom: 14, overflow: 'hidden' }}>
      <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)', fontSize: '0.9rem', lineHeight: 1.55 }}>
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: 'var(--gold)', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 4 }}>Mail preview</div>
        <div><b>Subject:</b> {preview.subject}</div>
        <div><b>From:</b> {preview.fromName}</div>
        <div><b>To:</b> {preview.recipients ?? 'NO DATA'} e-mail subscribers</div>
        <div><b>When:</b> {fmt(preview.sendAt)}</div>
        {preview.url && <div style={{ overflowWrap: 'anywhere' }}><b>Link:</b> {preview.url}</div>}
      </div>
      {preview.html ? (
        <iframe
          title="Mail preview"
          sandbox=""
          srcDoc={preview.html}
          style={{ display: 'block', width: '100%', height: 560, border: 0, background: '#f3f4f6' }}
        />
      ) : (
        <div style={{ padding: 12, fontFamily: 'var(--font-mono)', fontSize: '0.8rem', color: 'var(--muted)' }}>NO DATA: no HTML in this preview.</div>
      )}
    </div>
  )
}
