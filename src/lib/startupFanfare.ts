// Startup fanfare — plays public/Fanfares.mp3 softly ONCE per app open, and only
// the first 6 seconds (short fade-out just before the cut so it never chops mid-note).
// Anti-repeat is module-scope session memory (NOT localStorage) — a page refresh
// re-opens the app and may play again; navigating within the SPA does not.
//
// No on/off toggle: if the user doesn't want it, ANY click/tap/keypress while it's
// playing stops it immediately ("ok, enough"). If they don't interact, it finishes
// its 6 s on its own. If autoplay is blocked (mobile), it plays on the first gesture
// and only arms the stop-on-interaction listener afterwards, so that same unblocking
// gesture doesn't instantly kill it.

import { suppressAmbient } from './ambient'
import { claimOncePerSession } from './oncePerSession'

const TARGET_VOL = 0.3      // subtle
const STOP_AT_SEC = 6       // play only the first 6 s
const FADE_MS = 300         // gentle fade-out length just before the hard stop
const STOP_EVENTS: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'touchstart']

export function playStartupFanfare(): void {
  if (typeof window === 'undefined') return
  // Once per tab session, like the intro it plays with (a watcher reload must not replay it).
  if (!claimOncePerSession('fanfare')) return

  const audio = new Audio('/Fanfares.mp3')
  audio.volume = TARGET_VOL
  audio.preload = 'auto'

  let stopped = false
  let fadeTimer: ReturnType<typeof setInterval> | null = null
  let capTimer: ReturnType<typeof setTimeout> | null = null
  let ambientRelease: (() => void) | null = null   // duck ambient while fanfare plays
  let stopArmed = false

  const onInteract = () => hardStop()   // any click/tap/key while playing → stop

  const cleanup = () => {
    audio.removeEventListener('timeupdate', onTime)
    audio.removeEventListener('playing', onPlaying)
    audio.removeEventListener('ended', hardStop)
    STOP_EVENTS.forEach(e => window.removeEventListener(e, onInteract))
    if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null }
    if (capTimer) { clearTimeout(capTimer); capTimer = null }
  }

  const hardStop = () => {
    if (stopped) return
    stopped = true
    cleanup()
    audio.pause()
    try { audio.currentTime = 0 } catch { /* ignore */ }
    if (ambientRelease) { ambientRelease(); ambientRelease = null }
  }

  const beginFadeOut = () => {
    if (fadeTimer || stopped) return
    const steps = 12
    const stepMs = FADE_MS / steps
    const startVol = audio.volume
    let i = 0
    fadeTimer = setInterval(() => {
      i++
      audio.volume = Math.max(0, startVol * (1 - i / steps))
      if (i >= steps) hardStop()
    }, stepMs)
  }

  const onTime = () => {
    // Begin the fade so it completes right around the 6 s mark, then hard-stop.
    if (audio.currentTime >= STOP_AT_SEC - FADE_MS / 1000) beginFadeOut()
  }

  const onPlaying = () => {
    // Duck the ambient bed for the duration of the fanfare.
    if (!ambientRelease && !stopped) ambientRelease = suppressAmbient()
    // Arm "click anywhere to stop" only once playback is actually running, so the
    // gesture that unblocked autoplay (if any) doesn't immediately stop it.
    if (!stopArmed && !stopped) {
      stopArmed = true
      STOP_EVENTS.forEach(e => window.addEventListener(e, onInteract, { once: true }))
    }
    // Safety net if timeupdate stalls — hard cap slightly past the 6 s window.
    if (!capTimer && !stopped) {
      capTimer = setTimeout(hardStop, (STOP_AT_SEC + 0.5) * 1000)
    }
  }

  audio.addEventListener('timeupdate', onTime)
  audio.addEventListener('playing', onPlaying)
  // Files shorter than 6 s just end naturally — no error, clean stop.
  audio.addEventListener('ended', hardStop)

  audio.play().catch(() => {
    // Autoplay blocked — play on the first user gesture instead.
    const onGesture = () => {
      STOP_EVENTS.forEach(e => window.removeEventListener(e, onGesture))
      if (!stopped) audio.play().catch(() => {/* give up quietly */})
    }
    STOP_EVENTS.forEach(e => window.addEventListener(e, onGesture, { once: true }))
  })
}
