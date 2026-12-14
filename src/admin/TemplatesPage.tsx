import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useI18n } from '../i18n'
import type { Key } from '../i18n/en'
import { newLeg, newTask, type Leg, type Task, type TaskKind } from './types'
import { deleteTemplate, listTemplates, saveTemplate, type Template, type TemplateKind } from './templates'
import { TemplateLine } from './TemplatePicker'

const KINDS: TaskKind[] = ['quiz', 'answer', 'photo', 'info']

/** The template library: reusable legs and tasks. */
export default function TemplatesPage() {
  const { t, lang } = useI18n()
  const navigate = useNavigate()
  const [tab, setTab] = useState<TemplateKind>(() => (sessionStorage.getItem('raceday.tplTab') as TemplateKind) || 'leg')
  const [rows, setRows] = useState<Template[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  const refresh = useCallback(async () => {
    try {
      setRows(await listTemplates())
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  function pickTab(k: TemplateKind) {
    setTab(k)
    try {
      sessionStorage.setItem('raceday.tplTab', k)
    } catch {
      /* not important */
    }
  }

  async function create(kind: TemplateKind, taskKind?: TaskKind) {
    try {
      const data: Leg | Task = kind === 'leg' ? newLeg() : newTask(taskKind!)
      const name = kind === 'leg' ? t('tpl.newLegName') : t('tpl.newTaskName', { kind: t(`te.kind.${taskKind}` as Key) })
      const id = await saveTemplate({ kind, name, data })
      navigate(`/admin/templates/${id}`)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function duplicate(r: Template) {
    try {
      await saveTemplate({ kind: r.kind, name: t('scripts.copyName', { name: r.name }), data: r.data })
      refresh()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function remove(r: Template) {
    if (!window.confirm(t('tpl.confirmDelete', { name: r.name || t('tpl.untitled') }))) return
    try {
      await deleteTemplate(r.id)
      refresh()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const q = query.trim().toLowerCase()
  const shown = (rows ?? []).filter((r) => {
    if (r.kind !== tab) return false
    if (!q) return true
    const d = r.data as Leg & Task
    return [r.name, d.title, d.location_name, d.address].some((x) => x?.toLowerCase().includes(q))
  })
  const count = (k: TemplateKind) => (rows ?? []).filter((r) => r.kind === k).length

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>{t('tpl.title')}</h1>
          <p className="muted">{t('tpl.lead')}</p>
        </div>
      </div>

      <div className="tabs">
        <button type="button" className={tab === 'leg' ? 'on' : ''} onClick={() => pickTab('leg')}>
          {t('tpl.legs')} <span className="muted small">{count('leg')}</span>
        </button>
        <button type="button" className={tab === 'task' ? 'on' : ''} onClick={() => pickTab('task')}>
          {t('tpl.tasks')} <span className="muted small">{count('task')}</span>
        </button>
      </div>

      <div className="tpl-toolbar">
        <input value={query} placeholder={t('tpl.search')} onChange={(e) => setQuery(e.target.value)} />
        {tab === 'leg' ? (
          <button className="btn primary" onClick={() => create('leg')}>
            {t('tpl.newLeg')}
          </button>
        ) : (
          <div className="add-task-row">
            <span className="muted small">{t('te.add')}:</span>
            {KINDS.map((k) => (
              <button key={k} type="button" className="btn small secondary" onClick={() => create('task', k)}>
                + {t(`te.kind.${k}` as Key)}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && <p className="error">{error}</p>}
      {rows === null && !error && <p className="muted">{t('common.loading')}</p>}
      {rows && shown.length === 0 && (
        <div className="card empty">
          <p>{q ? t('tpl.noMatch') : tab === 'leg' ? t('tpl.emptyLegs') : t('tpl.emptyTasks')}</p>
        </div>
      )}

      <ul className="script-list">
        {shown.map((r) => (
          <li key={r.id} className="card script-row">
            <Link to={`/admin/templates/${r.id}`} className="script-link">
              <TemplateLine tpl={r} />
              <span className="muted small">{t('scripts.edited', { date: new Date(r.updated_at).toLocaleDateString(lang) })}</span>
            </Link>
            <div className="row-actions">
              <button className="btn small secondary" onClick={() => duplicate(r)}>
                {t('common.duplicate')}
              </button>
              <button className="btn small danger" onClick={() => remove(r)}>
                {t('common.delete')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
