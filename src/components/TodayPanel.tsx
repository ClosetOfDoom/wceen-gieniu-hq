// TodayPanel — "Today" on HOME: the day rhythm (stanley-wiedza/rytm-dnia.md) + Stanley's tasks, with hours and ticking.
// Tasks are added in the Q&A ("add task … tomorrow at 10") and ticked here or with "done …".
// It shows what is still open (next few first); finished items fold under "Show all" so the list stays a glance, not a log.
import { useCallback, useEffect, useState } from 'react'
import { fetchDayPlan, toggleDayItem, type DayPlan } from '../services/stanleyDay'

const SHOWN_OPEN = 4

export function TodayPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const [plan, setPlan] = useState<DayPlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [all, setAll] = useState(false)

  const load = useCallback(() => {
    fetchDayPlan().then((p) => { setPlan(p); setError(null) }).catch((e: unknown) => setError(String((e as Error)?.message ?? e)))
  }, [])
  useEffect(() => { load() }, [load, refreshKey])

  async function toggle(id: string) {
    if (!plan) return
    setBusy(id)
    try {
      const done = await toggleDayItem(id, plan.date)
      setPlan({ ...plan, items: plan.items.map((i) => (i.id === id ? { ...i, done } : i)) })
    } catch (e) {
      setError(String((e as Error)?.message ?? e))
    } finally {
      setBusy(null)
    }
  }

  const items = plan?.items ?? []
  const open = items.filter((i) => !i.done)
  const visible = all ? items : open.slice(0, SHOWN_OPEN)
  const hidden = items.length - visible.length

  return (
    <div className="panel-illuminate card today-card">
      <div className="section-title section-title-gold today-head">
        <span>Today{plan ? ` · ${plan.date}` : ''}</span>
        {plan && items.length > 0 && <span className="today-count">{open.length} open · {items.length - open.length} done</span>}
      </div>
      {plan?.filarDnia && <div className="today-pillar">Pillar of the day: <b>{plan.filarDnia}</b></div>}
      {error && <div className="brief-note" style={{ color: 'var(--amber)' }}>NO DATA: stanley-tasks ({error})</div>}
      {!plan && !error && <div className="brief-note">Loading the plan…</div>}
      {plan && (
        <ul className="today-list">
          {visible.map((i) => (
            <li key={i.id}>
              <label className="today-item" style={{ opacity: i.done ? 0.55 : 1 }}>
                <input type="checkbox" checked={i.done} disabled={busy === i.id} onChange={() => toggle(i.id)} />
                <span className="today-time">
                  {i.time ? `${i.time}${i.end ? `–${i.end}` : ''}` : 'any time'}
                </span>
                <span className="today-title" style={{ textDecoration: i.done ? 'line-through' : 'none' }}>
                  {i.title}
                  {i.kind === 'zadanie' && <span className="today-tag">TASK{i.overdue ? ' · overdue' : ''}</span>}
                </span>
              </label>
            </li>
          ))}
          {items.length === 0 && <li className="brief-note">Nothing in the plan.</li>}
          {items.length > 0 && open.length === 0 && !all && <li className="brief-note">Everything is done, sir.</li>}
        </ul>
      )}
      {plan && (hidden > 0 || all) && items.length > SHOWN_OPEN && (
        <button type="button" className="btn-sm brief-toggle" onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all (${items.length})`}
        </button>
      )}
      <div className="brief-foot">Add tasks by talking to Stanley: &ldquo;add a task … tomorrow at 10&rdquo;, &ldquo;done …&rdquo;, &ldquo;what&apos;s today?&rdquo;.</div>
    </div>
  )
}
