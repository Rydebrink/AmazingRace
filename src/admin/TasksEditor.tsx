import { useState } from 'react'
import { useI18n } from '../i18n'
import type { Key } from '../i18n/en'
import { newTask, type QuizQuestion, type Task, type TaskKind, type TaskScoring, type TaskTiming } from './types'
import { saveTemplate, taskFromTemplate, taskToTemplateData } from './templates'
import TemplatePicker from './TemplatePicker'

const KINDS: TaskKind[] = ['quiz', 'answer', 'photo', 'info']

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list
  const copy = [...list]
  const [item] = copy.splice(from, 1)
  copy.splice(to, 0, item)
  return copy
}

/** Which "when" and "points" choices make sense for each kind of task. */
const timingsFor = (kind: TaskKind): TaskTiming[] =>
  kind === 'quiz' ? ['on_site', 'side_quest'] : ['on_site', 'side_quest', 'gate']
const scoringsFor = (kind: TaskKind): TaskScoring[] =>
  kind === 'quiz' || kind === 'answer' ? ['correct', 'fastest'] : kind === 'photo' ? ['best', 'fastest'] : ['best']

export default function TasksEditor({
  tasks,
  onChange,
  bonus = false,
}: {
  tasks: Task[]
  onChange: (tasks: Task[]) => void
  bonus?: boolean
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const setTask = (task: Task) => onChange(tasks.map((x) => (x.id === task.id ? task : x)))

  async function saveAsTemplate(task: Task) {
    const name = window.prompt(t('tpl.namePrompt'), task.title || t(`te.kind.${task.kind}` as Key))
    if (name === null) return
    try {
      await saveTemplate({ kind: 'task', name: name || task.title, data: taskToTemplateData(task) })
      setNote({ ok: true, text: t('tpl.savedAs', { name: name || task.title }) })
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message })
    }
    setTimeout(() => setNote(null), 4000)
  }

  return (
    <div className="tasks-editor">
      <p className="muted small">{bonus ? t('te.bonusHint') : t('te.hint')}</p>
      <ol className="task-list">
        {tasks.map((task, i) => {
          const isOpen = open === task.id
          return (
            <li key={task.id} className={`task-item${isOpen ? ' open' : ''}`}>
              <div className="task-head">
                <button type="button" className="task-toggle" onClick={() => setOpen(isOpen ? null : task.id)}>
                  <span className={`kind-badge ${task.kind}`}>{t(`te.kind.${task.kind}` as Key)}</span>
                  <strong>{task.title || t('te.untitled')}</strong>
                  <span className="muted small">
                    {bonus ? '' : `${t(`te.timing.${task.timing}` as Key).split(' (')[0]} · `}
                    {t('te.points', { n: task.max_points })}
                  </span>
                </button>
                <div className="mini-actions">
                  <button type="button" title={t('common.moveUp')} disabled={i === 0} onClick={() => onChange(move(tasks, i, i - 1))}>
                    ↑
                  </button>
                  <button
                    type="button"
                    title={t('common.moveDown')}
                    disabled={i === tasks.length - 1}
                    onClick={() => onChange(move(tasks, i, i + 1))}
                  >
                    ↓
                  </button>
                  <button type="button" title={t('tpl.saveAs')} onClick={() => saveAsTemplate(task)}>
                    ☆
                  </button>
                  <button
                    type="button"
                    title={t('te.removeTask')}
                    onClick={() => window.confirm(t('te.confirmRemove')) && onChange(tasks.filter((x) => x.id !== task.id))}
                  >
                    ✕
                  </button>
                </div>
              </div>
              {isOpen && <TaskFields task={task} onChange={setTask} />}
            </li>
          )
        })}
      </ol>
      <div className="add-task-row">
        <span className="muted small">{t('te.add')}:</span>
        {KINDS.map((k) => (
          <button
            key={k}
            type="button"
            className="btn small secondary"
            onClick={() => {
              const task = { ...newTask(k), ...(bonus ? { timing: 'bonus' as const } : {}) }
              onChange([...tasks, task])
              setOpen(task.id)
            }}
          >
            + {t(`te.kind.${k}` as Key)}
          </button>
        ))}
        <button type="button" className="btn small secondary tpl-btn" onClick={() => setPicking(true)}>
          {t('tpl.fromTemplate')}
        </button>
      </div>
      {note && <p className={`${note.ok ? 'ok' : 'error'} small`}>{note.text}</p>}
      {picking && (
        <TemplatePicker
          kind="task"
          onClose={() => setPicking(false)}
          onPick={(tpl) => {
            const task = taskFromTemplate(tpl.data as Task, bonus)
            onChange([...tasks, task])
            setOpen(task.id)
            setPicking(false)
          }}
        />
      )}
    </div>
  )
}

export function TaskFields({ task, onChange }: { task: Task; onChange: (t: Task) => void }) {
  const { t } = useI18n()
  const set = <K extends keyof Task>(key: K, value: Task[K]) => onChange({ ...task, [key]: value })
  const questions = task.config.questions ?? []
  const setQuestions = (qs: QuizQuestion[]) => set('config', { ...task.config, questions: qs })
  const setQ = (i: number, q: QuizQuestion) => setQuestions(questions.map((x, j) => (j === i ? q : x)))

  return (
    <div className="task-fields">
      <div className="grid-2">
        <label className="field">
          <span>{t('te.taskTitle')}</span>
          <input value={task.title} placeholder={t('te.taskTitlePh')} onChange={(e) => set('title', e.target.value)} />
        </label>
        {task.timing === 'on_site' && task.kind !== 'info' && (
          <label className="check span-2">
            <input type="checkbox" checked={task.required} onChange={(e) => set('required', e.target.checked)} />
            <span>{t('te.required')}</span>
          </label>
        )}
        {task.timing !== 'bonus' && (
        <label className="field">
          <span>{t('te.timing')}</span>
          <select value={task.timing} onChange={(e) => set('timing', e.target.value as TaskTiming)}>
            {timingsFor(task.kind).map((x) => (
              <option key={x} value={x}>
                {t(`te.timing.${x}` as Key)}
              </option>
            ))}
          </select>
        </label>
        )}
        <label className="field">
          <span>{t('te.scoring')}</span>
          <select value={task.scoring} onChange={(e) => set('scoring', e.target.value as TaskScoring)}>
            {scoringsFor(task.kind).map((x) => (
              <option key={x} value={x}>
                {t(`te.scoring.${x}` as Key)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('te.maxPoints')}</span>
          <input
            type="number"
            min={0}
            max={50}
            value={task.max_points}
            onChange={(e) => set('max_points', Math.max(0, Number(e.target.value) || 0))}
          />
        </label>
        {task.kind === 'quiz' ? (
          <label className="field">
            <span>{t('te.perQuestion')}</span>
            <input
              type="number"
              min={5}
              max={600}
              value={task.time_limit_sec ?? 30}
              onChange={(e) => set('time_limit_sec', Math.max(5, Number(e.target.value) || 30))}
            />
          </label>
        ) : (
          task.kind !== 'info' &&
          task.timing !== 'gate' && (
            <label className="field">
              <span>{t('te.timeLimit')}</span>
              <input
                type="number"
                min={1}
                max={180}
                value={task.time_limit_sec ? Math.round(task.time_limit_sec / 60) : ''}
                onChange={(e) => set('time_limit_sec', e.target.value ? Math.max(1, Number(e.target.value)) * 60 : null)}
              />
            </label>
          )
        )}
      </div>

      {task.timing === 'side_quest' && <p className="info small">{t('te.sideHint')}</p>}
      {task.timing === 'gate' && (
        <p className="info small">{task.kind === 'answer' ? t('te.gateAnswer') : t('te.gateManual')}</p>
      )}

      <label className="field">
        <span>{t('te.body')}</span>
        <textarea rows={3} value={task.body} placeholder={t('te.bodyPh')} onChange={(e) => set('body', e.target.value)} />
      </label>

      {task.kind === 'answer' && (
        <label className="field">
          <span>{t('te.accepted')}</span>
          <textarea
            rows={3}
            value={(task.config.accepted ?? []).join('\n')}
            onChange={(e) => set('config', { ...task.config, accepted: e.target.value.split('\n') })}
          />
          <span className="muted small">{t('te.acceptedHint')}</span>
        </label>
      )}

      {task.kind === 'quiz' && (
        <div className="quiz-editor">
          {questions.map((q, i) => (
            <div key={i} className="quiz-q">
              <div className="quiz-q-head">
                <strong>{t('te.question', { n: i + 1 })}</strong>
                <button
                  type="button"
                  className="btn small link"
                  disabled={questions.length === 1}
                  onClick={() => setQuestions(questions.filter((_, j) => j !== i))}
                >
                  {t('te.removeQuestion')}
                </button>
              </div>
              <input value={q.text} placeholder={t('te.questionPh')} onChange={(e) => setQ(i, { ...q, text: e.target.value })} />
              <div className="quiz-options">
                {q.options.map((o, k) => (
                  <div key={k} className="quiz-option">
                    <input
                      type="radio"
                      name={`correct-${task.id}-${i}`}
                      title={t('te.correctOption')}
                      checked={q.correct === k}
                      onChange={() => setQ(i, { ...q, correct: k })}
                    />
                    <input
                      value={o}
                      placeholder={t('te.optionPh', { n: k + 1 })}
                      onChange={(e) => setQ(i, { ...q, options: q.options.map((x, m) => (m === k ? e.target.value : x)) })}
                    />
                    <button
                      type="button"
                      className="mini-x"
                      disabled={q.options.length <= 2}
                      onClick={() =>
                        setQ(i, {
                          ...q,
                          options: q.options.filter((_, m) => m !== k),
                          correct: q.correct === k ? 0 : q.correct > k ? q.correct - 1 : q.correct,
                        })
                      }
                    >
                      ✕
                    </button>
                  </div>
                ))}
                {q.options.length < 4 && (
                  <button type="button" className="btn small link" onClick={() => setQ(i, { ...q, options: [...q.options, ''] })}>
                    {t('te.addOption')}
                  </button>
                )}
              </div>
            </div>
          ))}
          <button
            type="button"
            className="btn small secondary"
            onClick={() => setQuestions([...questions, { text: '', options: ['', ''], correct: 0 }])}
          >
            {t('te.addQuestion')}
          </button>
        </div>
      )}
    </div>
  )
}
