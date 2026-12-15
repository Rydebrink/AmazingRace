import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { cloneLeg, newLeg, type Leg, type Script } from './types'
import { loadScript, saveScript } from './api'
import LegEditor from './LegEditor'
import TasksEditor from './TasksEditor'
import TemplatePicker from './TemplatePicker'
import { legFromTemplate, legToTemplateData, saveTemplate } from './templates'
import { useI18n } from '../i18n'

const DEFAULT_CENTER: [number, number] = [59.3293, 18.0686] // Stockholm, until a pin exists

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list
  const copy = [...list]
  const [item] = copy.splice(from, 1)
  copy.splice(to, 0, item)
  return copy
}

export default function ScriptEditor() {
  const { t } = useI18n()
  const { id } = useParams()
  const [script, setScript] = useState<Script | null>(null)
  const [openLeg, setOpenLeg] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)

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
  if (!script) return <p className="muted">{t('common.loading')}</p>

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
      setStatus(t('common.saved'))
    } catch (e) {
      setError((e as Error).message)
    }
    setSaving(false)
  }

  async function saveLegAsTemplate(leg: Leg) {
    const name = window.prompt(t('tpl.namePrompt'), leg.name || leg.location_name || '')
    if (name === null) return
    try {
      await saveTemplate({ kind: 'leg', name: name || leg.name, data: legToTemplateData(leg) })
      setStatus(t('tpl.savedAs', { name: name || leg.name }))
    } catch (e) {
      setError((e as Error).message)
    }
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
            {t('scripts.all')}
          </Link>
          <h1>{script.name || t('scripts.untitled')}</h1>
        </div>
        <div className="save-area">
          {error && <span className="error small">{error}</span>}
          {status && !dirty && <span className="ok small">{status}</span>}
          {dirty && <span className="muted small">{t('common.unsaved')}</span>}
          <button className="btn primary" onClick={save} disabled={saving || !dirty}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </div>

      <div className="card">
        <h2>{t('editor.settings')}</h2>
        <div className="grid-2">
          <label className="field">
            <span>{t('editor.name')}</span>
            <input value={script.name} onChange={(e) => set('name', e.target.value)} />
          </label>
          <label className="field">
            <span>{t('editor.city')}</span>
            <input value={script.city} placeholder={t('editor.cityPh')} onChange={(e) => set('city', e.target.value)} />
          </label>
          <label className="field">
            <span>{t('editor.interval')}</span>
            <input
              type="number"
              min={1}
              max={120}
              value={Math.round(script.clue_interval_sec / 60)}
              onChange={(e) => set('clue_interval_sec', Math.max(1, Number(e.target.value) || 5) * 60)}
            />
          </label>
          <label className="field">
            <span>{t('editor.maxLeg')}</span>
            <input
              type="number"
              min={1}
              max={600}
              placeholder={t('editor.maxLegPh')}
              value={script.max_leg_minutes ?? ''}
              onChange={(e) => set('max_leg_minutes', e.target.value ? Math.max(1, Number(e.target.value)) : null)}
            />
            <small className="muted">{t('editor.maxLegHint')}</small>
          </label>
          <label className="check">
            <input type="checkbox" checked={script.auto_advance} onChange={(e) => set('auto_advance', e.target.checked)} />
            <span>{t('editor.autoAdvance')}</span>
          </label>
          {script.auto_advance && (
            <label className="field">
              <span>{t('editor.autoDelay')}</span>
              <input
                type="number"
                min={0}
                max={60}
                value={Math.round(script.auto_advance_delay_sec / 60)}
                onChange={(e) => set('auto_advance_delay_sec', Math.max(0, Number(e.target.value) || 0) * 60)}
              />
              <small className="muted">{t('editor.autoHint')}</small>
            </label>
          )}
          <label className="field">
            <span>{t('editor.scoring')}</span>
            <select
              value={script.scoring_mode}
              onChange={(e) => set('scoring_mode', e.target.value as Script['scoring_mode'])}
            >
              <option value="placement">{t('editor.placement')}</option>
              <option value="time">{t('editor.time')}</option>
            </select>
          </label>
          {script.scoring_mode === 'placement' && (
            <label className="field">
              <span>{t('editor.points')}</span>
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
        <h2>{t('editor.legs')}</h2>
        <span className="muted small">{t('editor.legsOrder', { legs: t('n.legs', { n: script.legs.length }) })}</span>
      </div>

      {script.legs.length === 0 && (
        <div className="card empty">
          <p>{t('editor.noLegs')}</p>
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
                    <strong>{leg.name || t('editor.unnamedLeg')}</strong>
                    <span className="muted small">
                      {leg.location_name || t('editor.noLocation')}
                      {leg.is_social_stop ? ` · ${t('editor.socialStop')}` : ''} ·{' '}
                      {t('n.clues', { n: leg.clues.filter((c) => c.text.trim()).length })}
                      {leg.lat == null ? ` · ${t('editor.noPin')}` : ''}
                    </span>
                  </span>
                </button>
                <div className="mini-actions">
                  <button type="button" title={t('common.moveUp')} onClick={() => setLegs(move(script.legs, i, i - 1))} disabled={i === 0}>
                    ↑
                  </button>
                  <button
                    type="button"
                    title={t('common.moveDown')}
                    onClick={() => setLegs(move(script.legs, i, i + 1))}
                    disabled={i === script.legs.length - 1}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    title={t('editor.duplicateLeg')}
                    onClick={() => {
                      const copy = cloneLeg(leg)
                      copy.name = leg.name ? t('editor.copyLeg', { name: leg.name }) : ''
                      const legs = [...script.legs]
                      legs.splice(i + 1, 0, copy)
                      setLegs(legs)
                      setOpenLeg(copy.id)
                    }}
                  >
                    ⧉
                  </button>
                  <button type="button" title={t('tpl.saveAs')} onClick={() => saveLegAsTemplate(leg)}>
                    ☆
                  </button>
                  <button
                    type="button"
                    title={t('editor.deleteLeg')}
                    onClick={() => {
                      if (window.confirm(t('editor.confirmDeleteLeg', { n: i + 1 })))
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
                  defaultMaxMinutes={script.max_leg_minutes}
                  fallbackCenter={centerFor(i)}
                  onChange={setLeg}
                />
              )}
            </li>
          )
        })}
      </ol>

      <div className="add-leg-row">
        <button className="btn secondary wide" onClick={addLeg}>
          {t('editor.addLeg')}
        </button>
        <button className="btn secondary tpl-btn" onClick={() => setPicking(true)}>
          {t('tpl.legFromTemplate')}
        </button>
      </div>
      {picking && (
        <TemplatePicker
          kind="leg"
          onClose={() => setPicking(false)}
          onPick={(tpl) => {
            const leg = legFromTemplate(tpl.data as Leg)
            setLegs([...script.legs, leg])
            setOpenLeg(leg.id)
            setPicking(false)
          }}
        />
      )}

      <div className="card bonus-card">
        <h2>{t('te.bonusTitle')}</h2>
        <TasksEditor bonus tasks={script.bonus_tasks} onChange={(bonus_tasks) => set('bonus_tasks', bonus_tasks)} />
      </div>
    </section>
  )
}
