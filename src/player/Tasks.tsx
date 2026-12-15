import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { formatCountdown, useI18n } from '../i18n'
import type { Key } from '../i18n/en'
import type { PlayerTask } from './session'

type Common = { playId: string; teamId: string; readOnly: boolean; offsetMs: number; onChanged: () => void; closedNote?: string }

/** Teams that have completed a bonus task, in the order they finished. */
export type DoneBy = Record<string, { id: string; name: string; color: string }[]>

/** A list of task cards. readOnly for spectators. */
export function TaskList({
  tasks,
  title,
  doneBy,
  ...common
}: Common & { tasks: PlayerTask[]; title: string; doneBy?: DoneBy }) {
  if (tasks.length === 0) return null
  return (
    <section className="task-section">
      <h3>{title}</h3>
      {tasks.map((task) => (
        <TaskCard key={task.id} task={task} doneBy={doneBy?.[task.id]} {...common} />
      ))}
    </section>
  )
}

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [active])
  return now
}

function TaskCard({ task, doneBy, ...common }: Common & { task: PlayerTask; doneBy?: DoneBy[string] }) {
  const { t } = useI18n()
  const done = task.submitted_at !== null

  // Closed (side quest after check-in, or after the final results) without a submission: nothing to do.
  const closedEmpty = task.closed && !done && task.score === null

  const status =
    closedEmpty ? (
      <span className="tk-chip quiet">{t('tk.closedChip')}</span>
    ) : task.score !== null ? (
      <span className="tk-chip score">{t('tk.points', { n: task.score })}</span>
    ) : done ? (
      <span className="tk-chip">{t('tk.submitted')}</span>
    ) : (
      <>
        {task.required && <span className="tk-chip req">{t('tk.required')}</span>}
        <span className="tk-chip quiet">{t('tk.upTo', { n: task.max_points })}</span>
      </>
    )

  return (
    <article className={`tk-card ${task.timing}${done ? ' done' : ''}`}>
      <header>
        <span className="tk-kind">
          {t(`tk.kind.${task.kind}` as Key)}
          {task.timing === 'gate' ? ` · ${t('tk.gate')}` : task.timing === 'side_quest' ? ` · ${t('tk.side')}` : ''}
        </span>
        {status}
      </header>
      {task.title && <h4>{task.title}</h4>}
      {task.body && <p className="tk-body">{task.body}</p>}
      {doneBy && (
        <div className="tk-doneby">
          {doneBy.length === 0 ? (
            <span className="tk-note">{t('tk.noneYet')}</span>
          ) : (
            <>
              <span className="tk-note">{t('tk.doneBy')}</span>
              {doneBy.map((d) => (
                <span key={d.id} className={`done-chip${d.id === common.teamId ? ' me' : ''}`}>
                  <span className="dot" style={{ background: d.color }} />
                  {d.name}
                </span>
              ))}
            </>
          )}
        </div>
      )}
      {closedEmpty ? (
        <p className="tk-note">{common.closedNote ?? t('tk.closed')}</p>
      ) : (
        <TaskBody task={task} done={done} common={common} />
      )}
    </article>
  )
}

function TaskBody({ task, done, common }: { task: PlayerTask; done: boolean; common: Common }) {
  const { t } = useI18n()
  return (
    <>
      {task.timing === 'side_quest' && !done && <p className="tk-note warn">{t('tk.sideWarn')}</p>}
      {task.scoring === 'fastest' && !done && <p className="tk-note">{t('tk.fastest')}</p>}
      {task.scoring === 'best' && task.kind === 'photo' && !done && <p className="tk-note">{t('tk.best')}</p>}

      {task.kind === 'info' && <InfoTask task={task} />}
      {task.kind === 'answer' && <AnswerTask task={task} {...common} />}
      {task.kind === 'photo' && <PhotoTask task={task} {...common} />}
      {task.kind === 'quiz' && <QuizTask task={task} {...common} />}
    </>
  )
}

function InfoTask({ task }: { task: PlayerTask }) {
  const { t } = useI18n()
  if (task.timing === 'gate') {
    return <p className={task.gate_passed ? 'tk-ok' : 'tk-note'}>{task.gate_passed ? t('tk.gatePassed') : t('tk.gateWaiting')}</p>
  }
  return task.score === null ? <p className="tk-note">{t('tk.infoWaiting')}</p> : null
}

/** For tasks with a time limit: a start button, then a countdown. Returns null when the task is open. */
function useTimedStart(task: PlayerTask, common: Common) {
  const { t } = useI18n()
  const timed = task.time_limit_sec !== null && task.timing !== 'gate' && task.kind !== 'quiz'
  const now = useNow(timed && task.opened_at !== null && task.submitted_at === null)
  const [busy, setBusy] = useState(false)
  const msLeft = task.deadline ? Date.parse(task.deadline) - (now + common.offsetMs) : null

  if (!timed || task.submitted_at) return { gate: null, msLeft: null, expired: false }
  if (!task.opened_at) {
    return {
      gate: common.readOnly ? null : (
        <button
          className="tk-btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            await supabase.rpc('open_task', { p_task_id: task.id })
            setBusy(false)
            common.onChanged()
          }}
        >
          {t('tk.startTimed', { min: Math.round((task.time_limit_sec ?? 0) / 60) })}
        </button>
      ),
      msLeft: null,
      expired: false,
    }
  }
  return { gate: null, msLeft, expired: msLeft !== null && msLeft <= 0 }
}

function AnswerTask({ task, ...common }: Common & { task: PlayerTask }) {
  const { t } = useI18n()
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const timer = useTimedStart(task, common)

  if (task.submitted_at && (task.timing !== 'gate' || task.gate_passed)) {
    return (
      <div className="tk-result">
        {task.answer && <span>{t('tk.yourAnswer', { a: task.answer })}</span>}
        {task.scoring === 'correct' || task.timing === 'gate' ? (
          <strong className={task.correct ? 'tk-ok' : 'tk-bad'}>{task.correct ? t('tk.right') : t('tk.wrong')}</strong>
        ) : null}
        {task.timing === 'gate' && task.gate_passed && <span className="tk-ok">{t('tk.gatePassed')}</span>}
      </div>
    )
  }
  if (common.readOnly) return null
  if (timer.gate) return timer.gate
  if (timer.expired) return <p className="tk-bad">{t('tk.timeUp')}</p>

  async function send(e: React.FormEvent) {
    e.preventDefault()
    if (!answer.trim()) return
    setBusy(true)
    setMsg(null)
    const { data, error } = await supabase.rpc('submit_answer', { p_task_id: task.id, p_answer: answer })
    setBusy(false)
    if (error) return setMsg(t('checkin.failed'))
    const res = data as { ok: boolean; reason?: string; correct?: boolean; retry_in?: number }
    if (res.ok) {
      navigator.vibrate?.(res.correct ? 150 : [80, 60, 80])
      common.onChanged()
    } else if (res.reason === 'wrong') {
      navigator.vibrate?.([80, 60, 80])
      setMsg(t('tk.wrongRetry'))
    } else if (res.reason === 'wait') setMsg(t('tk.wait', { s: res.retry_in ?? 15 }))
    else if (res.reason === 'time_up') {
      setMsg(t('tk.timeUp'))
      common.onChanged()
    } else setMsg(t('checkin.failed'))
  }

  return (
    <form className="tk-answer" onSubmit={send}>
      {timer.msLeft !== null && <span className="tk-timer">{t('tk.timeLeft', { time: formatCountdown(timer.msLeft) })}</span>}
      <input value={answer} placeholder={t('tk.answerPh')} onChange={(e) => setAnswer(e.target.value)} autoComplete="off" />
      <button className="tk-btn" disabled={busy || !answer.trim()}>
        {busy ? t('tk.sending') : t('tk.send')}
      </button>
      {msg && <p className="tk-bad">{msg}</p>}
    </form>
  )
}

/** Shrinks a photo to at most 1600 px on the long side, as JPEG, to save mobile data. */
async function compress(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no blob'))), 'image/jpeg', 0.82),
    )
  } catch {
    return file
  }
}

function PhotoTask({ task, ...common }: Common & { task: PlayerTask }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const timer = useTimedStart(task, common)
  const canReplace = task.submitted_at !== null && task.score === null && task.scoring === 'best'

  async function upload(file: File) {
    setBusy(true)
    setMsg(null)
    setPreview(URL.createObjectURL(file))
    const blob = await compress(file)
    const path = `${common.playId}/${common.teamId}/${task.id}-${Date.now()}.jpg`
    const { error: upErr } = await supabase.storage.from('submissions').upload(path, blob, { contentType: 'image/jpeg' })
    if (upErr) {
      setBusy(false)
      setMsg(t('tk.photoFailed'))
      return
    }
    const { data, error } = await supabase.rpc('submit_photo', { p_task_id: task.id, p_path: path })
    setBusy(false)
    const res = data as { ok: boolean; reason?: string } | null
    if (error || !res?.ok) setMsg(res?.reason === 'time_up' ? t('tk.timeUp') : t('tk.photoFailed'))
    else {
      navigator.vibrate?.(150)
      common.onChanged()
    }
  }

  const picker = (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) upload(f)
          e.target.value = ''
        }}
      />
    </>
  )

  if (task.submitted_at) {
    return (
      <div className="tk-result">
        {preview && <img className="tk-photo" src={preview} alt="" />}
        <span className="tk-ok">{t('tk.photoSent')}</span>
        {task.timing === 'gate' && <span className={task.gate_passed ? 'tk-ok' : 'tk-note'}>{task.gate_passed ? t('tk.gatePassed') : t('tk.gateWaiting')}</span>}
        {canReplace && !common.readOnly && !task.closed && (
          <>
            {picker}
            <button className="tk-btn secondary" disabled={busy} onClick={() => input.current?.click()}>
              {busy ? t('tk.uploading') : t('tk.replacePhoto')}
            </button>
          </>
        )}
        {msg && <p className="tk-bad">{msg}</p>}
      </div>
    )
  }
  if (common.readOnly) return null
  if (timer.gate) return timer.gate
  if (timer.expired) return <p className="tk-bad">{t('tk.timeUp')}</p>

  return (
    <div className="tk-answer">
      {timer.msLeft !== null && <span className="tk-timer">{t('tk.timeLeft', { time: formatCountdown(timer.msLeft) })}</span>}
      {preview && busy && <img className="tk-photo" src={preview} alt="" />}
      {picker}
      <button className="tk-btn" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? t('tk.uploading') : t('tk.takePhoto')}
      </button>
      {msg && <p className="tk-bad">{msg}</p>}
    </div>
  )
}

type QuizState = {
  ok: boolean
  started: boolean
  done?: boolean
  total: number
  per_question?: number
  index?: number
  question?: { text: string; options: string[] }
  deadline?: string
  server_now?: string
  correct_count?: number
}

function QuizTask({ task, ...common }: Common & { task: PlayerTask }) {
  const { t } = useI18n()
  const [state, setState] = useState<QuizState | null>(null)
  const [busy, setBusy] = useState(false)
  const offset = useRef(0)
  const running = !!state?.started && !state.done
  const now = useNow(running)
  const askedFor = useRef<string | null>(null)

  const apply = (s: QuizState) => {
    if (s.server_now) offset.current = Date.parse(s.server_now) - Date.now()
    setState(s)
  }

  const load = async () => {
    const { data } = await supabase.rpc('quiz_state', { p_task_id: task.id })
    if (data) apply(data as QuizState)
  }

  // Resume a started quiz after a reload.
  useEffect(() => {
    if (task.opened_at && !task.submitted_at && !common.readOnly) load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id])

  // When the time for a question runs out, ask the server to move on.
  const msLeft = state?.deadline ? Date.parse(state.deadline) - (now + offset.current) : null
  useEffect(() => {
    if (running && msLeft !== null && msLeft <= 0 && askedFor.current !== state?.deadline) {
      askedFor.current = state?.deadline ?? null
      setTimeout(load, 300)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msLeft, running])

  useEffect(() => {
    if (state?.done) common.onChanged()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.done])

  const total = task.question_count ?? state?.total ?? 0

  if (task.submitted_at || state?.done) {
    const right = state?.correct_count ?? task.quiz_correct ?? 0
    return (
      <div className="tk-result">
        <strong>{t('tk.quizDone', { right, total })}</strong>
      </div>
    )
  }
  if (common.readOnly) return null

  if (!state?.started) {
    return (
      <div className="tk-answer">
        <p className="tk-note">{t('tk.quizWarn')}</p>
        <button
          className="tk-btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            await supabase.rpc('open_task', { p_task_id: task.id })
            await load()
            setBusy(false)
          }}
        >
          {t('tk.quizStart', { n: total, s: task.time_limit_sec ?? 30 })}
        </button>
      </div>
    )
  }

  const q = state.question!
  const per = (task.time_limit_sec ?? 30) * 1000
  const pct = msLeft !== null ? Math.max(0, Math.min(100, (msLeft / per) * 100)) : 0

  return (
    <div className="quiz-run">
      <div className="quiz-top">
        <span>{t('tk.quizQuestion', { n: (state.index ?? 0) + 1, total: state.total })}</span>
        <span className="tk-timer">{formatCountdown(Math.max(0, msLeft ?? 0))}</span>
      </div>
      <div className="quiz-bar">
        <div style={{ width: `${pct}%` }} />
      </div>
      <p className="quiz-text">{q.text}</p>
      <div className="quiz-choices">
        {q.options.map((o, i) => (
          <button
            key={i}
            disabled={busy || (msLeft ?? 0) <= 0}
            onClick={async () => {
              setBusy(true)
              const { data } = await supabase.rpc('quiz_answer', { p_task_id: task.id, p_index: state.index, p_choice: i })
              if (data) apply(data as QuizState)
              setBusy(false)
            }}
          >
            {o}
          </button>
        ))}
      </div>
    </div>
  )
}
