// @vitest-environment jsdom
// The intro and the fanfare play once per TAB SESSION: a reload (build watcher, pull-to-refresh) must not replay them.
import { describe, expect, it, vi } from 'vitest'

describe('claimOncePerSession', () => {
  it('first claim plays, later claims in the same page do not', async () => {
    window.sessionStorage.clear()
    const { claimOncePerSession } = await import('../src/lib/oncePerSession')
    expect(claimOncePerSession('intro')).toBe(true)
    expect(claimOncePerSession('intro')).toBe(false)
    expect(claimOncePerSession('fanfare')).toBe(true)
  })
  it('after a page reload (fresh module, same sessionStorage) it does NOT play again', async () => {
    window.sessionStorage.clear()
    vi.resetModules()
    expect((await import('../src/lib/oncePerSession')).claimOncePerSession('intro')).toBe(true)
    vi.resetModules() // = the build watcher's reload: module memory gone, the tab session stays
    expect((await import('../src/lib/oncePerSession')).claimOncePerSession('intro')).toBe(false)
  })
  it('a new tab session (empty sessionStorage) plays again', async () => {
    window.sessionStorage.clear()
    vi.resetModules()
    expect((await import('../src/lib/oncePerSession')).claimOncePerSession('intro')).toBe(true)
  })
})
