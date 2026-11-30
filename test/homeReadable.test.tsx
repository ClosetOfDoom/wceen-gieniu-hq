// @vitest-environment jsdom
// HOME on a phone: the brief opens as a short summary (not a wall of text), Today shows what is open and folds the rest,
// and the English-only rule holds for these labels. Layout rules in readable.css are pinned as text (jsdom has no layout engine).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

vi.mock('../src/services/stanleyBrief', () => ({ fetchLatestBrief: vi.fn() }))
vi.mock('../src/services/stanleyDay', () => ({ fetchDayPlan: vi.fn(), toggleDayItem: vi.fn() }))
import * as briefApi from '../src/services/stanleyBrief'
import * as dayApi from '../src/services/stanleyDay'
import { BriefCard } from '../src/components/BriefCard'
import { TodayPanel } from '../src/components/TodayPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const BRIEF = {
  date: '2026-11-30', lang: 'en', createdAt: 'x', title: 'Brief', intro: 'Good morning, sir. Four orders yesterday.',
  sections: [
    { id: 'sprzedaz', title: '1. SALES (WIX)', lines: ['Yesterday: 4 orders.', 'Month: 31 orders.'] },
    { id: 'meta', title: '2. META ADS', lines: ['Spend 411 zł.'] },
    { id: 'uwaga', title: '6. ATTENTION', lines: ['Question A', 'Question B'] },
  ],
  text: '', speech: 'spoken', alerts: [], gaps: [], llm: { used: false, provider: null, model: null, checked: 0, removed: 0, error: null },
}
const item = (id: string, over: Record<string, unknown> = {}) => ({ id, time: '10:00', end: null, title: `Item ${id}`, kind: 'rytm', done: false, overdue: false, ...over })

let host: HTMLDivElement
let root: Root
function setMobile(on: boolean) {
  window.matchMedia = ((q: string) => ({ matches: on && q.includes('699'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
async function mount(node: React.ReactElement) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(node) })
  await flush()
}
const btn = (t: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(t)) as HTMLButtonElement | undefined
const click = async (el: Element | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })) }); await flush() }

beforeEach(() => { vi.mocked(briefApi.fetchLatestBrief).mockResolvedValue(BRIEF as never) })
afterEach(() => { act(() => root?.unmount()); host?.remove(); vi.clearAllMocks() })

describe('BriefCard', () => {
  it('phone: only the summary until "Show the whole brief"; the question count is said, the sections are not shown', async () => {
    setMobile(true)
    await mount(<BriefCard onSpeak={() => undefined} speaking={false} />)
    expect(host.textContent).toContain('Good morning, sir.')
    expect(host.querySelectorAll('.brief-section')).toHaveLength(0)
    expect(host.textContent).toContain('2 questions wait for you')
    expect(host.querySelector('.brief-foot')).toBeNull()
    await click(btn('Show the whole brief'))
    expect(host.querySelectorAll('.brief-section')).toHaveLength(3)
    expect(btn('Collapse')).toBeTruthy()
    await click(btn('Collapse'))
    expect(host.querySelectorAll('.brief-section')).toHaveLength(0)
  })

  it('desktop: sales and attention are shown at once, as before', async () => {
    setMobile(false)
    await mount(<BriefCard onSpeak={() => undefined} speaking={false} />)
    expect([...host.querySelectorAll('.brief-section-title')].map((e) => e.textContent)).toEqual(['1. SALES (WIX)', '6. ATTENTION'])
  })

  it('Listen speaks the spoken summary', async () => {
    setMobile(true)
    const onSpeak = vi.fn()
    await mount(<BriefCard onSpeak={onSpeak} speaking={false} />)
    await click(btn('Listen'))
    expect(onSpeak).toHaveBeenCalledWith('spoken')
  })
})

describe('TodayPanel', () => {
  it('shows open items first (at most 4), folds done ones under "Show all", labels are English', async () => {
    setMobile(true)
    vi.mocked(dayApi.fetchDayPlan).mockResolvedValue({ date: '2026-11-30', filarDnia: 'Books', items: [item('a', { done: true }), item('b'), item('c'), item('d'), item('e'), item('f'), item('g', { kind: 'zadanie', overdue: true })] } as never)
    await mount(<TodayPanel />)
    expect(host.textContent).toContain('Today · 2026-11-30')
    expect(host.textContent).toContain('Pillar of the day: Books')
    expect(host.textContent).toContain('6 open · 1 done')
    expect(host.querySelectorAll('.today-item')).toHaveLength(4)
    expect(host.textContent).not.toContain('Item a') // done
    await click(btn('Show all (7)'))
    expect(host.querySelectorAll('.today-item')).toHaveLength(7)
    expect(host.textContent).toContain('Item a')
    await click(btn('Show less'))
    expect(host.querySelectorAll('.today-item')).toHaveLength(4)
    expect(host.textContent).not.toMatch(/Dziś|filar dnia|Ładuję|Zadania dodasz|bez godziny/)
  })

  it('a few items: no "Show all" button; all done: says so; overdue task is tagged', async () => {
    setMobile(true)
    vi.mocked(dayApi.fetchDayPlan).mockResolvedValue({ date: '2026-11-30', filarDnia: null, items: [item('a', { done: true }), item('b', { done: true })] } as never)
    await mount(<TodayPanel />)
    expect(btn('Show all')).toBeUndefined()
    expect(host.textContent).toContain('Everything is done, sir.')
    act(() => root.unmount()); host.remove()
    vi.mocked(dayApi.fetchDayPlan).mockResolvedValue({ date: '2026-11-30', filarDnia: null, items: [item('t', { kind: 'zadanie', overdue: true, time: null })] } as never)
    await mount(<TodayPanel />)
    expect(host.textContent).toContain('TASK · overdue')
    expect(host.textContent).toContain('any time')
  })
})

describe('readable.css (phone rules pinned: jsdom has no layout)', () => {
  const css = readFileSync('src/styles/readable.css', 'utf8')
  it('the brief banner is a bar above the bottom nav, not a narrow box on the top edge', () => {
    expect(css).toMatch(/\.brief-banner\s*\{[^}]*bottom:\s*calc\(66px/)
  })
  it('the campaign dropdown takes the full row and may shrink (no cut-off on the right)', () => {
    expect(css).toMatch(/\.campaign-picker select\s*\{[^}]*min-width:\s*0\s*!important/)
    expect(css).toMatch(/\.campaign-picker select\s*\{[^}]*max-width:\s*none\s*!important/)
  })
  it('small inline fonts are raised on a phone; the Stanley panel no longer forces a screen of its own', () => {
    expect(css).toMatch(/\[style\*="font-size: 0\.6"\][^}]*font-size:\s*0\.8rem\s*!important/)
    expect(css).toMatch(/\.hud-right\s*\{\s*min-height:\s*0/)
  })
})

describe('HOME is a checklist; Stanley never starts talking on his own', () => {
  const app = readFileSync('src/App.tsx', 'utf8')
  it('no page-wide tap listener, no brief banner, no brief card on HOME', () => {
    expect(app).not.toMatch(/addEventListener\(['"]pointerdown/)
    expect(app).not.toContain('brief-banner')
    expect(app).not.toContain('<BriefCard')
    expect(app).toContain('<TodayPanel')
  })
})

describe('Today\'s numbers: always open, with the hourly chart', () => {
  it('App has no fold around the digest; the chart shows cumulative orders today vs yesterday', async () => {
    expect(readFileSync('src/App.tsx', 'utf8')).not.toContain('fold-digest')
    const { DayDigest } = await import('../src/components/DayDigest')
    const row = { wix_orders: 5, wix_revenue: 500, real_cpa: 40, real_roas: 2 } as never
    const h = (n: number) => Array.from({ length: 24 }, (_, i) => (i === 9 ? n : 0))
    await mount(<DayDigest today={row} yesterday={row} hourly={{ today: h(4), yesterday: h(2), hour: 12 }} />)
    expect(host.textContent).toContain("Today's numbers")
    expect(host.textContent).toContain('Orders by hour')
    expect(host.querySelector('svg[role="img"]')?.getAttribute('aria-label')).toBe('Cumulative orders by hour: 4 today, 2 yesterday at the same hour')
    expect(host.textContent).not.toMatch(/Skrót|Zamówienia|Przychód|wczoraj/)
  })
})
