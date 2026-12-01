// @vitest-environment jsdom
// The mail preview opens LARGE (Filip 2026-12-01: "podgląd na full screen albo na większej jego części"), and its
// buttons answer Stanley the same way as typing.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MailPreviewCard } from '../src/components/MailPreviewCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PREVIEW = { subject: 'Webinar Język w 17 godzin', subjects: ['Webinar Język w 17 godzin', 'Dziś o 18:00: Język w 17 godzin'], fromName: 'Filip Dąbrowski', recipients: 2495, sendAt: '2026-12-01T16:30:00.000Z', url: 'https://www.wceen.com/webinar-jezyk-w-17h', html: '<html><body><h2>Przypomnienie</h2></body></html>' }
let host: HTMLDivElement
let root: Root
const mount = async (onReply = vi.fn()) => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<MailPreviewCard preview={PREVIEW} onReply={onReply} />) })
  return onReply
}
const dialog = () => host.querySelector('[role="dialog"]')
const btn = (t: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(t)) as HTMLButtonElement
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('MailPreviewCard', () => {
  it('a new preview opens full screen with the mail at full height, subject, sender, recipients', async () => {
    await mount()
    expect(dialog()).not.toBeNull()
    expect((dialog() as HTMLElement).style.position).toBe('fixed')
    expect(dialog()!.querySelector('iframe')!.getAttribute('srcdoc')).toContain('Przypomnienie')
    expect(dialog()!.querySelector('iframe')!.getAttribute('sandbox')).toBe('')
    expect(dialog()!.textContent).toContain('Filip Dąbrowski')
    expect(dialog()!.textContent).toContain('2495 e-mail subscribers')
  })
  it('the buttons answer Stanley: subject 2 → "wyślij 2", test, don\'t send, a change', async () => {
    const onReply = await mount()
    await click(btn('Send with subject 2'))
    expect(onReply).toHaveBeenLastCalledWith('wyślij 2')
    expect(dialog()).toBeNull()
    await click(btn('Open the preview full screen'))
    await click(btn('Send with subject 1'))
    expect(onReply).toHaveBeenLastCalledWith('wyślij')
    await click(btn('Open the preview full screen'))
    await click(btn('Send a test'))
    expect(onReply).toHaveBeenLastCalledWith('wyślij test')
    await click(btn('Open the preview full screen'))
    await click(btn("Don't send"))
    expect(onReply).toHaveBeenLastCalledWith('nie')
  })
  it('Esc and Close shrink it back to the card, which reopens it', async () => {
    await mount()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(dialog()).toBeNull()
    await click(btn('Open the preview full screen'))
    expect(dialog()).not.toBeNull()
    await click(btn('Close'))
    expect(dialog()).toBeNull()
  })
})
