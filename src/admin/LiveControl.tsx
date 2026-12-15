import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { formatCountdown, useI18n } from '../i18n'

export type LiveLeg = {
  id: string
  position: number
  name: string
  skipped: boolean
  clue_interval_sec: number | null
  max_minutes: number | null
  is_social_stop?: boolean
  task_bonus_points: number
  play_clues: { count: number }[]
}
export type LiveTeam = { id: string; name: string; color: string }

type TeamLeg = {
  id: string
  team_id: string
  play_leg_id: string
  started_at: string | null
  extra_clues: number
  extra_minutes: number
  completed_at: string | null
  next_start_at: string | null
  auto_paused: boolean
  checked_in_at: string | null
  check_in_method: 'gps' | 'manual' | null
  placement: number | null
  task_points: number
  finished_at: string | null
}

type Attempt = { team_id: string; data: { team_leg_id: string; distance_m: number; accuracy_m: number; ok: boolean } }

type Props = {
  playId: string
  legs: LiveLeg[]
  teams: LiveTeam[]
  defaultIntervalSec: number
  defaultMaxMinutes: number | null
  autoAdvance?: boolean
  mode: 'placement' | 'time'
}

export default function LiveControl({ playId, legs, teams, defaultIntervalSec, defaultMaxMinutes, autoAdvance = false, mode }: Props) {
  const { t, lang } = useI18n()
  const [rows, setRows] = useState<TeamLeg[]>([])
  const [attempts, setAttempts] = useState<Attempt[]>([])
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [editing, setEditing] = useState<Record<string, string>>({})

  const active = legs.filter((l) => !l.skipped).sort((a, b) => a.position - b.position)
  const legIds = legs.map((l) => l.id).join(',')

  const load = useCallback(async () => {
    if (!legIds) return
    const { data, error } = await supabase
      .from('team_legs')
      .select('id, team_id, play_leg_id, started_at, extra_clues, extra_minutes, completed_at, next_start_at, auto_paused, checked_in_at, check_in_method, placement, task_points, finished_at')
      .in('play_leg_id', legIds.split(','))
    if (error) setError(error.message)
    else setRows(data as TeamLeg[])
    const { data: ev } = await supabase
      .from('events')
      .select('team_id, data')
      .eq('play_id', playId)
      .eq('type', 'checkin_attempt')
      .order('created_at', { ascending: false })
      .limit(100)
    setAttempts((ev as Attempt[]) ?? [])
  }, [legIds, playId])

  useEffect(() => {
    load()
    const channel = supabase
      .channel(`live-${playId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_legs' }, () => load())
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events', filter: `play_id=eq.${playId}` }, () => load())
      .subscribe()
    const tick = setInterval(() => setNow(Date.now()), 1000)
    const poll = setInterval(load, 30000) // safety net if the live connection drops
    return () => {
      supabase.removeChannel(channel)
      clearInterval(tick)
      clearInterval(poll)
    }
  }, [playId, load])

  const legById = new Map(legs.map((l) => [l.id, l]))
  const numberOf = (leg: LiveLeg) => active.findIndex((l) => l.id === leg.id) + 1

  function currentFor(teamId: string) {
    const mine = rows
      .filter((r) => r.team_id === teamId && r.started_at)
      .map((r) => ({ row: r, leg: legById.get(r.play_leg_id)! }))
      .filter((x) => x.leg && !x.leg.skipped)
      .sort((a, b) => b.leg.position - a.leg.position)
    return mine[0] ?? null
  }

  const nextLegAfter = (position: number | null) => active.find((l) => position === null || l.position > position) ?? null

  // The leg "for everyone" is the one after the furthest any team has come.
  const furthest = teams
    .map((tm) => currentFor(tm.id)?.leg.position ?? null)
    .reduce<number | null>((max, p) => (p !== null && (max === null || p > max) ? p : max), null)
  const nextForAll = nextLegAfter(furthest)

  async function start(leg: LiveLeg, teamId: string | null, confirmText: string) {
    if (!window.confirm(confirmText)) return
    setBusy(true)
    setError(null)
    const { error } = await supabase.rpc('start_leg', { p_play_id: playId, p_position: leg.position, p_team_id: teamId })
    if (error) setError(error.message)
    await load()
    setBusy(false)
    if (!error) {
      // Push notifications to phones that turned them on. A failure here doesn't stop the game.
      const { data } = await supabase.functions.invoke('notify-leg-start', {
        body: { play_id: playId, team_id: teamId, leg_number: numberOf(leg) },
      })
      if (data && typeof data.sent === 'number' && data.sent > 0) {
        setNote(t('live.notified', { n: data.sent }))
        setTimeout(() => setNote(null), 5000)
      }
    }
  }

  async function checkIn(teamLegId: string, team: string) {
    if (!window.confirm(t('live.confirmCheckIn', { team }))) return
    setError(null)
    const { error } = await supabase.rpc('admin_check_in', { p_team_leg_id: teamLegId })
    if (error) setError(error.message)
    load()
  }

  async function undoCheckIn(teamLegId: string, team: string) {
    if (!window.confirm(t('live.confirmUndo', { team }))) return
    setError(null)
    const { error } = await supabase.rpc('admin_undo_check_in', { p_team_leg_id: teamLegId })
    if (error) setError(error.message)
    load()
  }

  async function saveResult(teamLegId: string) {
    const n = Number(editing[teamLegId] ?? 0)
    setError(null)
    const { error } = await supabase.rpc('set_leg_result', { p_team_leg_id: teamLegId, p_points: Math.max(0, Math.round(n || 0)) })
    if (error) setError(error.message)
    setEditing(({ [teamLegId]: _, ...rest }) => rest)
    load()
  }

  async function setPaused(teamLegId: string, paused: boolean) {
    setError(null)
    const { error } = await supabase.rpc('set_auto_paused', { p_team_leg_id: teamLegId, p_paused: paused })
    if (error) setError(error.message)
    load()
  }

  async function addTime(teamLegId: string, minutes: number) {
    setError(null)
    const { error } = await supabase.rpc('add_leg_time', { p_team_leg_id: teamLegId, p_minutes: minutes })
    if (error) setError(error.message)
    load()
  }

  async function nextClue(teamLegId: string) {
    setError(null)
    const { error } = await supabase.rpc('reveal_next_clue', { p_team_leg_id: teamLegId })
    if (error) setError(error.message)
    load()
  }

  return (
    <div className="card live">
      <div className="legs-head tight">
        <h2>{t('live.title')}</h2>
        <span className="live-dot" /> <span className="muted small">{t('live.updatedLive')}</span>
      </div>
      {error && <p className="error">{error}</p>}
      {note && <p className="ok small">{note}</p>}

      {teams.length === 0 ? (
        <p className="muted">{t('live.noTeams')}</p>
      ) : nextForAll ? (
        <button
          className="btn primary big-start"
          disabled={busy}
          onClick={() =>
            start(nextForAll, null, t('live.confirmStartAll', { n: numberOf(nextForAll), name: nextForAll.name || '' }))
          }
        >
          {t('live.startAll', { n: numberOf(nextForAll) })}
          {nextForAll.name ? <span className="sub">{nextForAll.name}</span> : null}
        </button>
      ) : (
        <p className="muted">{t('live.allStarted')}</p>
      )}

      <div className="team-status-grid">
        {teams.map((tm) => {
          const cur = currentFor(tm.id)
          const next = nextLegAfter(cur?.leg.position ?? null)
          let line1 = t('live.waiting')
          let line2 = ''
          let canNextClue = false
          let timeLine: { text: string; cls: string } | null = null
          let autoLine: { text: string; cls: string; action?: 'pause' | 'resume' } | null = null
          if (cur) {
            const total = cur.leg.play_clues[0]?.count ?? 0
            const step = (cur.leg.clue_interval_sec ?? defaultIntervalSec) * 1000
            const elapsed = now - Date.parse(cur.row.started_at!)
            const base = 1 + Math.floor(elapsed / step)
            const revealed = Math.min(total, base + cur.row.extra_clues)
            line1 = t('live.onLeg', { n: numberOf(cur.leg), name: cur.leg.name || '' })
            if (cur.row.checked_in_at) {
              line2 = [
                cur.row.placement ? t('live.placement', { n: cur.row.placement }) : '',
                t('live.checkedIn', {
                  time: new Date(cur.row.checked_in_at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }),
                }),
                cur.row.check_in_method === 'manual' ? t('live.byHand') : '',
              ]
                .filter(Boolean)
                .join(' · ')
              // Automatic start of the next leg (not after social stops, not after the last leg).
              if (autoAdvance && !cur.leg.is_social_stop && next) {
                if (cur.row.auto_paused) autoLine = { text: t('live.autoPaused'), cls: 'warn', action: 'resume' }
                else if (cur.row.next_start_at) {
                  const left = Date.parse(cur.row.next_start_at) - now
                  autoLine = {
                    text: left > 0 ? t('live.autoIn', { time: formatCountdown(left) }) : t('live.autoNow'),
                    cls: 'ok',
                    action: 'pause',
                  }
                } else if (!cur.row.completed_at) autoLine = { text: t('live.autoWaitingTasks'), cls: 'muted', action: 'pause' }
              }
            } else {
              const nextIn = Date.parse(cur.row.started_at!) + base * step - now
              line2 = `${t('live.clueOf', { r: revealed, t: total })} · ${
                revealed < total ? t('live.nextIn', { time: formatCountdown(nextIn) }) : t('live.allClues')
              }`
              canNextClue = revealed < total
              const maxMin = cur.leg.max_minutes ?? defaultMaxMinutes
              if (maxMin) {
                const left = Date.parse(cur.row.started_at!) + (maxMin + cur.row.extra_minutes) * 60000 - now
                timeLine =
                  left <= 0
                    ? { text: t('live.timeUp'), cls: 'danger' }
                    : { text: t('live.timeLeft', { time: formatCountdown(left) }), cls: left <= 600000 ? 'warn' : 'muted' }
              }
            }
          }
          const lastTry =
            cur && !cur.row.checked_in_at ? attempts.find((a) => a.data.team_leg_id === cur.row.id && !a.data.ok) : undefined
          return (
            <div key={tm.id} className={`team-status${cur?.row.checked_in_at ? ' arrived' : ''}`} style={{ borderLeftColor: tm.color }}>
              <div className="ts-head">
                <span className="dot" style={{ background: tm.color }} />
                <strong>{tm.name}</strong>
              </div>
              <div className="ts-line">{line1}</div>
              {line2 && <div className="ts-line muted small">{line2}</div>}
              {autoLine && (
                <div className={`ts-line small ${autoLine.cls}`}>
                  {autoLine.text}
                  {autoLine.action && (
                    <button className="btn small link" onClick={() => setPaused(cur!.row.id, autoLine!.action === 'pause')}>
                      {autoLine.action === 'pause' ? t('live.autoPause') : t('live.autoResume')}
                    </button>
                  )}
                </div>
              )}
              {timeLine && (
                <div className={`ts-line small ${timeLine.cls}`}>
                  {timeLine.text}
                  <button className="btn small link" onClick={() => addTime(cur!.row.id, 10)}>
                    {t('live.addTen')}
                  </button>
                </div>
              )}
              {lastTry && (
                <div className="ts-line small warn">
                  {t('live.lastAttempt', { m: lastTry.data.distance_m, acc: lastTry.data.accuracy_m })}
                </div>
              )}
              {cur?.row.checked_in_at && (
                <div className="ts-result">
                  {cur.row.finished_at && editing[cur.row.id] === undefined ? (
                    <>
                      <span className="ok small">{t('live.resultSaved', { n: cur.row.task_points })}</span>
                      <button
                        className="btn small link"
                        onClick={() => setEditing({ ...editing, [cur.row.id]: String(cur.row.task_points) })}
                      >
                        {t('live.editResult')}
                      </button>
                    </>
                  ) : (
                    <>
                      <label className="field inline">
                        <span>{mode === 'placement' ? t('live.bonusPoints') : t('live.bonusMinutes')}</span>
                        <input
                          type="number"
                          min={0}
                          value={editing[cur.row.id] ?? String(cur.row.task_points)}
                          onChange={(e) => setEditing({ ...editing, [cur.row.id]: e.target.value })}
                        />
                      </label>
                      <button className="btn small secondary" onClick={() => saveResult(cur.row.id)}>
                        {t('live.saveResult')}
                      </button>
                    </>
                  )}
                </div>
              )}
              <div className="ts-actions">
                {cur && !cur.row.checked_in_at && (
                  <button className="btn small primary" onClick={() => checkIn(cur.row.id, tm.name)}>
                    {t('live.checkInManually')}
                  </button>
                )}
                {cur?.row.checked_in_at && (
                  <button className="btn small link" onClick={() => undoCheckIn(cur.row.id, tm.name)}>
                    {t('live.undoCheckIn')}
                  </button>
                )}
                {canNextClue && cur && (
                  <button className="btn small secondary" onClick={() => nextClue(cur.row.id)}>
                    {t('live.nextClueNow')}
                  </button>
                )}
                {next && (
                  <button
                    className="btn small secondary"
                    disabled={busy}
                    onClick={() => start(next, tm.id, t('live.confirmStartOne', { n: numberOf(next), team: tm.name }))}
                  >
                    {t('live.startNextFor', { n: numberOf(next) })}
                  </button>
                )}
                {cur && !next && <span className="muted small">{t('live.noMoreLegs')}</span>}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
