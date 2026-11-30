// "Turn on notifications" — once on the phone: the 09:00 "Daily brief ready" push (opens HOME). Shows the state when already on.
import { useEffect, useState } from 'react'
import { enablePush, pushState, type PushState } from '../lib/push'

const note = (color: string) => ({ fontSize: '0.8rem', color })

export function PushButton() {
  const [state, setState] = useState<PushState | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { pushState().then(setState).catch(() => setState('unsupported')) }, [])
  if (state === null) return null
  if (state === 'enabled') return <span style={note('var(--muted)')}>🔔 notifications on</span>
  if (state === 'unsupported') {
    return <span style={note('var(--muted)')} title="On an iPhone: first Share → Add to Home Screen, then open Stanley from the icon.">notifications are not available in this browser</span>
  }
  if (state === 'denied') return <span style={note('var(--amber)')}>notifications are blocked in the browser settings</span>
  return (
    <>
      <button
        type="button"
        className="btn-sm"
        onClick={() => { setError(null); enablePush().then(setState).catch((e: unknown) => setError(String((e as Error)?.message ?? e))) }}
      >
        🔔 Turn on notifications
      </button>
      {error && <span style={note('var(--amber)')}>{error}</span>}
    </>
  )
}
