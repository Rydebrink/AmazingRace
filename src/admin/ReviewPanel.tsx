import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useI18n } from '../i18n'
import type { Key } from '../i18n/en'

type TaskRow = {
  id: string
  kind: 'info' | 'answer' | 'quiz' | 'photo'
  timing: 'on_site' | 'side_quest' | 'gate'
  scoring: 'correct' | 'fastest' | 'best'
  title: string
  max_points: number
  config: { questions?: unknown[] }
  play_legs: { position: number; name: string } | null
}

type Sub = {
  play_task_id: string
  team_id: string
  opened_at: string | null
  submitted_at: string | null
  answer: string | null
  photo_path: string | null
  quiz: { answers?: { correct: boolean }[] }
  correct: boolean | null
  score: number | null
  gate_passed: boolean
}

type TeamRef = { id: string; name: string; color: string }

export default function ReviewPanel({ playId, teams }: { playId: string; teams: TeamRef[] }) {
  const { t, lang } = useI18n()
  const [tasks, setTasks] = useState<TaskRow[]>([])
  const [subs, setSubs] = useState<Sub[]>([])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [filter, setFilter] = useState<'judge' | 'all'>('judge')
  const [big, setBig] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data: tk, error } = await supabase
      .from('play_tasks')
      .select('id, kind, timing, scoring, title, max_points, config, play_legs!inner(position, name, play_id)')
      .eq('play_legs.play_id', playId)
    if (error) return setError(error.message)
    const { data: bonus } = await supabase
      .from('play_tasks')
      .select('id, kind, timing, scoring, title, max_points, config')
      .eq('play_id', playId)
      .order('position')
    // Leg tasks in leg order, then the bonus tasks for the whole game.
    const list = [
      ...(tk as unknown as TaskRow[]).sort(
        (a, b) => a.play_legs!.position - b.play_legs!.position || a.title.localeCompare(b.title),
      ),
      ...((bonus ?? []) as TaskRow[]).map((b) => ({ ...b, play_legs: null })),
    ]
    setTasks(list)
    if (list.length === 0) return
    const { data: sb } = await supabase.from('submissions').select('*').in('play_task_id', list.map((x) => x.id))
    const rows = (sb as Sub[]) ?? []
    setSubs(rows)
    const paths = rows.map((r) => r.photo_path).filter((p): p is string => !!p && !urls[p])
    if (paths.length) {
      const { data: signed } = await supabase.storage.from('submissions').createSignedUrls(paths, 60 * 60 * 6)
      if (signed) {
        const fresh: Record<string, string> = {}
        for (const x of signed) if (x.path && x.signedUrl) fresh[x.path] = x.signedUrl
        setUrls((u) => ({ ...u, ...fresh }))
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playId])

  useEffect(() => {
    load()
    const channel = supabase
      .channel(`review-${playId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'submissions' }, () => load())
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [playId, load])

  const sub = (taskId: string, teamId: string) => subs.find((s) => s.play_task_id === taskId && s.team_id === teamId)

  // Needs the game master: "best" with a submission (or info task) not yet scored, or a gate not yet passed.
  const needsJudging = useCallback(
    (task: TaskRow, teamId: string) => {
      const s = sub(task.id, teamId)
      const submittedOrInfo = !!s?.submitted_at || (task.kind === 'info' && !!s)
      const gatePending = task.timing === 'gate' && task.kind !== 'answer' && !!s?.submitted_at && !s.gate_passed
      return gatePending || (task.scoring === 'best' && submittedOrInfo && s?.score == null)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [subs],
  )

  const judgeCount = useMemo(
    () => tasks.reduce((n, task) => n + teams.filter((tm) => needsJudging(task, tm.id)).length, 0),
    [tasks, teams, needsJudging],
  )

  const visible = filter === 'all' ? tasks : tasks.filter((task) => teams.some((tm) => needsJudging(task, tm.id)))

  async function score(taskId: string, teamId: string, points: number | null, gate: boolean | null) {
    setError(null)
    const { error } = await supabase.rpc('admin_score_task', {
      p_task_id: taskId,
      p_team_id: teamId,
      p_score: points,
      p_gate: gate,
    })
    if (error) setError(error.message)
    load()
  }

  const time = (iso: string) => new Date(iso).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })

  return (
    <div className="card">
      <div className="legs-head tight">
        <h2>{t('rv.title')}</h2>
        <div className="seg">
          <button className={filter === 'judge' ? 'on' : ''} onClick={() => setFilter('judge')}>
            {t('rv.toJudge', { n: judgeCount })}
          </button>
          <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>
            {t('rv.all')}
          </button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {tasks.length === 0 ? (
        <p className="muted">{t('rv.noTasks')}</p>
      ) : visible.length === 0 ? (
        <p className="muted">{t('rv.nothing')}</p>
      ) : (
        visible.map((task) => (
          <div key={task.id} className="rv-task">
            <div className="rv-task-head">
              <span className={`kind-badge ${task.kind}`}>{t(`te.kind.${task.kind}` as Key)}</span>
              <strong>{task.title || t('te.untitled')}</strong>
              <span className="muted small">
                {task.play_legs
                  ? `${t('rv.leg', { n: task.play_legs.position })} · ${t(`te.timing.${task.timing}` as Key).split(' (')[0]}`
                  : t('rv.bonus')}{' '}
                ·{' '}
                {t(`te.scoring.${task.scoring}` as Key).split(' (')[0]} · max {task.max_points}
              </span>
            </div>
            <div className="rv-grid">
              {teams.map((tm) => {
                const s = sub(task.id, tm.id)
                const url = s?.photo_path ? urls[s.photo_path] : undefined
                const total = task.config.questions?.length ?? 0
                const right = s?.quiz?.answers?.filter((a) => a.correct).length ?? 0
                return (
                  <div key={tm.id} className={`rv-team${needsJudging(task, tm.id) ? ' judge' : ''}`}>
                    <div className="rv-team-head">
                      <span className="dot" style={{ background: tm.color }} />
                      <strong>{tm.name}</strong>
                      {s?.score != null && <span className="tk-chip score">+{s.score}</span>}
                    </div>
                    <div className="muted small">
                      {s?.submitted_at ? t('rv.submittedAt', { time: time(s.submitted_at) }) : s?.opened_at ? t('rv.opened') : t('rv.notStarted')}
                    </div>
                    {url && (
                      <button className="rv-thumb" onClick={() => setBig(url)}>
                        <img src={url} alt="" />
                      </button>
                    )}
                    {s?.answer && (
                      <div className={`rv-answer${s.correct === false ? ' wrong' : s.correct ? ' right' : ''}`}>“{s.answer}”</div>
                    )}
                    {task.kind === 'quiz' && s?.submitted_at && <div className="small">{t('rv.quiz', { right, total })}</div>}
                    {task.scoring !== 'best' && s?.submitted_at && <div className="muted small">{t('rv.auto')}</div>}

                    {(task.scoring === 'best' || s?.submitted_at || task.kind === 'info') && (
                      <div className="pt-chips">
                        {Array.from({ length: task.max_points + 1 }, (_, n) => (
                          <button key={n} className={s?.score === n ? 'on' : ''} onClick={() => score(task.id, tm.id, n, null)}>
                            {n}
                          </button>
                        ))}
                      </div>
                    )}
                    {task.timing === 'gate' &&
                      (s?.gate_passed ? (
                        <span className="tk-ok small">{t('rv.through')}</span>
                      ) : (
                        <button className="btn small primary" onClick={() => score(task.id, tm.id, null, true)}>
                          {t('rv.letThrough')}
                        </button>
                      ))}
                  </div>
                )
              })}
            </div>
          </div>
        ))
      )}
      {big && (
        <div className="lightbox" onClick={() => setBig(null)}>
          <img src={big} alt="" />
        </div>
      )}
    </div>
  )
}
