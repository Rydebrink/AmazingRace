import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useI18n } from '../i18n'
import type { Key } from '../i18n/en'
import type { Leg, Task, TaskKind } from './types'
import { legSummary, listTemplates, type Template, type TemplateKind } from './templates'

const KINDS: TaskKind[] = ['quiz', 'answer', 'photo', 'info']

/** A searchable list of templates. Picking one hands it back; the caller copies it in. */
export default function TemplatePicker({
  kind,
  onPick,
  onClose,
}: {
  kind: TemplateKind
  onPick: (t: Template) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const [rows, setRows] = useState<Template[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [taskKind, setTaskKind] = useState<TaskKind | 'all'>('all')

  useEffect(() => {
    listTemplates(kind)
      .then(setRows)
      .catch((e) => setError(e.message))
  }, [kind])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const q = query.trim().toLowerCase()
  const shown = (rows ?? []).filter((r) => {
    if (kind === 'task' && taskKind !== 'all' && (r.data as Task).kind !== taskKind) return false
    if (!q) return true
    const d = r.data as Leg & Task
    return [r.name, d.title, d.location_name, d.address, d.body].some((x) => x?.toLowerCase().includes(q))
  })

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{kind === 'leg' ? t('tpl.pickLeg') : t('tpl.pickTask')}</h2>
          <button type="button" className="btn small link" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
        <input
          className="modal-search"
          autoFocus
          value={query}
          placeholder={t('tpl.search')}
          onChange={(e) => setQuery(e.target.value)}
        />
        {kind === 'task' && (
          <div className="chip-row">
            {(['all', ...KINDS] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={`chip${taskKind === k ? ' on' : ''}`}
                onClick={() => setTaskKind(k)}
              >
                {k === 'all' ? t('tpl.allKinds') : t(`te.kind.${k}` as Key)}
              </button>
            ))}
          </div>
        )}
        {error && <p className="error">{error}</p>}
        {rows === null && !error && <p className="muted">{t('common.loading')}</p>}
        {rows?.length === 0 && (
          <p className="muted">
            {t('tpl.noneYet')} <Link to="/admin/templates">{t('tpl.openLibrary')}</Link>
          </p>
        )}
        {rows && rows.length > 0 && shown.length === 0 && <p className="muted">{t('tpl.noMatch')}</p>}
        <ul className="tpl-pick-list">
          {shown.map((r) => (
            <li key={r.id}>
              <button type="button" className="tpl-pick" onClick={() => onPick(r)}>
                <TemplateLine tpl={r} />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** One template as a line: name plus what's in it. */
export function TemplateLine({ tpl }: { tpl: Template }) {
  const { t } = useI18n()
  if (tpl.kind === 'leg') {
    const s = legSummary(tpl.data as Leg)
    return (
      <span className="tpl-line">
        <span className="kind-badge leg">{t('tpl.leg')}</span>
        <strong>{tpl.name || t('tpl.untitled')}</strong>
        <span className="muted small">
          {[
            s.location || t('editor.noLocation'),
            t('n.clues', { n: s.clues }),
            t('tpl.nTasks', { n: s.tasks }),
            s.hasPin ? '' : t('editor.noPin'),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
    )
  }
  const task = tpl.data as Task
  const qs = task.kind === 'quiz' ? (task.config.questions ?? []).length : null
  return (
    <span className="tpl-line">
      <span className={`kind-badge ${task.kind}`}>{t(`te.kind.${task.kind}` as Key)}</span>
      <strong>{tpl.name || task.title || t('tpl.untitled')}</strong>
      <span className="muted small">
        {[qs !== null ? t('tpl.nQuestions', { n: qs }) : '', t('te.points', { n: task.max_points })]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </span>
  )
}
