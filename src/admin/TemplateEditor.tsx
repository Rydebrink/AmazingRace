import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useI18n } from '../i18n'
import type { Key } from '../i18n/en'
import type { Leg, Task } from './types'
import { getTemplate, legFromTemplate, saveTemplate, taskFromTemplate, type Template } from './templates'
import LegEditor from './LegEditor'
import { TaskFields } from './TasksEditor'

const DEFAULT_CENTER: [number, number] = [59.3293, 18.0686]

/** Edit one template. Scripts that already use it keep their own copy. */
export default function TemplateEditor() {
  const { t } = useI18n()
  const { id } = useParams()
  const [tpl, setTpl] = useState<Template | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!id) return
    getTemplate(id)
      .then((row) =>
        // Fill in anything an older template may lack, so the editors get a complete object.
        setTpl({
          ...row,
          data: row.kind === 'leg' ? { ...legFromTemplate(row.data as Leg), id: (row.data as Leg).id ?? crypto.randomUUID() }
                                   : { ...taskFromTemplate(row.data as Task, false), id: (row.data as Task).id ?? crypto.randomUUID() },
        }),
      )
      .catch((e) => setError(e.message))
  }, [id])

  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  if (error && !tpl) return <p className="error">{error}</p>
  if (!tpl) return <p className="muted">{t('common.loading')}</p>

  const update = (patch: Partial<Template>) => {
    setTpl({ ...tpl, ...patch })
    setDirty(true)
    setStatus(null)
  }

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await saveTemplate(tpl!)
      setDirty(false)
      setStatus(t('common.saved'))
    } catch (e) {
      setError((e as Error).message)
    }
    setSaving(false)
  }

  const leg = tpl.kind === 'leg' ? (tpl.data as Leg) : null
  const task = tpl.kind === 'task' ? (tpl.data as Task) : null

  return (
    <section>
      <div className="page-head sticky">
        <div>
          <Link to="/admin/templates" className="muted small">
            {t('tpl.all')}
          </Link>
          <h1>
            <span className={`kind-badge ${leg ? 'leg' : task!.kind}`}>
              {leg ? t('tpl.leg') : t(`te.kind.${task!.kind}` as Key)}
            </span>{' '}
            {tpl.name || t('tpl.untitled')}
          </h1>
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
        <label className="field">
          <span>{t('tpl.name')}</span>
          <input value={tpl.name} placeholder={t('tpl.namePh')} onChange={(e) => update({ name: e.target.value })} />
        </label>
        <p className="muted small">{t('tpl.copyNote')}</p>
      </div>

      <div className="card">
        {leg && (
          <LegEditor
            leg={leg}
            defaultIntervalSec={300}
            fallbackCenter={leg.lat != null && leg.lng != null ? [leg.lat, leg.lng] : DEFAULT_CENTER}
            onChange={(data) => update({ data })}
          />
        )}
        {task && <TaskFields task={task} onChange={(data) => update({ data })} />}
      </div>
    </section>
  )
}
