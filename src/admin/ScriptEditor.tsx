import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { cloneLeg, newLeg, type Leg, type Script } from './types'
import { loadScript, saveScript } from './api'
import LegEditor from './LegEditor'

const DEFAULT_CENTER: [number, number] = [59.3293, 18.0686] // Stockholm, until a pin exists

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list
  const copy = [...list]
  const [item] = copy.splice(from, 1)
  copy.splice(to, 0, item)
  return copy
}

export default function ScriptEditor() {
  const { id } = useParams()
  const [script, setScript] = useState<Script | null>(null)
  const [openLeg, setOpenLeg] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!id) return
    loadScript(id)
      .then((s) => {
        setScript(s)
        setOpenLeg(s.legs[0]?.id ?? null)
      })
      .catch((e) => setError(e.message))
  }, [id])

  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  if (error && !script) return <p className="error">{error}</p>
  if (!script) return <p className="muted">Loading…</p>

  const update = (s: Script) => {
    setScript(s)
    setDirty(true)
    setStatus(null)
  }
  const set = <K extends keyof Script>(key: K, value: Script[K]) => update({ ...script, [key]: value })
  const setLegs = (legs: Leg[]) => set('legs', legs)
  const setLeg = (leg: Leg) => setLegs(script.legs.map((l) => (l.id === leg.id ? leg : l)))

  function centerFor(index: number): [number, number] {
    for (let i = index - 1; i >= 0; i--) {
      const l = script!.legs[i]
      if (l.lat != null && l.lng != null) return [l.lat, l.lng]
    }
    const any = script!.legs.find((l) => l.lat != null && l.lng != null)
    return any ? [any.lat!, any.lng!] : DEFAULT_CENTER
  }

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await saveScript(script!)
      setDirty(false)
      setStatus('Saved')
    } catch (e) {
      setError((e as Error).message)
    }
    setSaving(false)
  }

  function addLeg() {
    const leg = newLeg()
    setLegs([...script!.legs, leg])
    setOpenLeg(leg.id)
  }

  return (
    <section>
      <div className="page-head sticky">
        <div>
          <Link to="/admin" className="muted small">
            ← All scripts
          </Link>
          <h1>{script.name || 'Untitled script'}</h1>
        </div>
        <div className="save-area">
          {error && <span className="error small">{error}</span>}
          {status && !dirty && <span className="ok small">{status}</span>}
          {dirty && <span className="muted small">Unsaved changes</span>}
          <button className="btn primary" onClick={save} disabled={saving || !dirty}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>

      <div className="card">
        <h2>Settings</h2>
        <div className="grid-2">
          <label className="field">
            <span>Script name</span>
            <input value={script.name} onChange={(e) => set('name', e.target.value)} />
          </label>
          <label className="field">
            <span>City</span>
            <input value={script.city} placeholder="e.g. Stockholm" onChange={(e) => set('city', e.target.value)} />
          </label>
          <label className="field">
            <span>Minutes between clues (default)</span>
            <input
              type="number"
              min={1}
              max={120}
              value={Math.round(script.clue_interval_sec / 60)}
              onChange={(e) => set('clue_interval_sec', Math.max(1, Number(e.target.value) || 5) * 60)}
            />
          </label>
          <label className="field">
            <span>Scoring</span>
            <select
              value={script.scoring_mode}
              onChange={(e) => set('scoring_mode', e.target.value as Script['scoring_mode'])}
            >
              <option value="placement">Placement: points by arrival order</option>
              <option value="time">Time: total time per leg</option>
            </select>
          </label>
          {script.scoring_mode === 'placement' && (
            <label className="field">
              <span>Points for 1st, 2nd, 3rd…</span>
              <input
                defaultValue={script.placement_points.join(', ')}
                onBlur={(e) => {
                  const pts = e.target.value
                    .split(/[,\s]+/)
                    .map(Number)
                    .filter((n) => Number.isFinite(n) && n >= 0)
                  set('placement_points', pts.length ? pts : [4, 3, 2, 1])
                  e.target.value = (pts.length ? pts : [4, 3, 2, 1]).join(', ')
                }}
              />
            </label>
          )}
        </div>
      </div>

      <div className="legs-head">
        <h2>Legs</h2>
        <span className="muted small">{plural(script.legs.length, 'leg')}, played in this order</span>
      </div>

      {script.legs.length === 0 && (
        <div className="card empty">
          <p>No legs yet. Add the first location of the day.</p>
        </div>
      )}

      <ol className="leg-list">
        {script.legs.map((leg, i) => {
          const open = openLeg === leg.id
          return (
            <li key={leg.id} className={`card leg-card${open ? ' open' : ''}`}>
              <div className="leg-head">
                <button type="button" className="leg-toggle" onClick={() => setOpenLeg(open ? null : leg.id)}>
                  <span className="leg-num">{i + 1}</span>
                  <span className="leg-title">
                    <strong>{leg.name || 'Unnamed leg'}</strong>
                    <span className="muted small">
                      {leg.location_name || 'No location yet'}
                      {leg.is_social_stop ? ' · social stop' : ''} · {plural(leg.clues.filter((c) => c.text.trim()).length, 'clue')}
                      {leg.lat == null ? ' · no pin' : ''}
                    </span>
                  </span>
                </button>
                <div className="mini-actions">
                  <button type="button" title="Move up" onClick={() => setLegs(move(script.legs, i, i - 1))} disabled={i === 0}>
                    ↑
                  </button>
                  <button
                    type="button"
                    title="Move down"
                    onClick={() => setLegs(move(script.legs, i, i + 1))}
                    disabled={i === script.legs.length - 1}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    title="Duplicate leg"
                    onClick={() => {
                      const copy = cloneLeg(leg)
                      copy.name = leg.name ? `${leg.name} (copy)` : ''
                      const legs = [...script.legs]
                      legs.splice(i + 1, 0, copy)
                      setLegs(legs)
                      setOpenLeg(copy.id)
                    }}
                  >
                    ⧉
                  </button>
                  <button
                    type="button"
                    title="Delete leg"
                    onClick={() => {
                      if (window.confirm(`Delete leg ${i + 1}${leg.name ? ` "${leg.name}"` : ''}?`))
                        setLegs(script.legs.filter((l) => l.id !== leg.id))
                    }}
                  >
                    ✕
                  </button>
                </div>
              </div>
              {open && (
                <LegEditor
                  leg={leg}
                  defaultIntervalSec={script.clue_interval_sec}
                  fallbackCenter={centerFor(i)}
                  onChange={setLeg}
                />
              )}
            </li>
          )
        })}
      </ol>

      <button className="btn secondary wide" onClick={addLeg}>
        + Add leg
      </button>
    </section>
  )
}
