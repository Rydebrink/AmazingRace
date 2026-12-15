import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { formatCountdown, LanguageSwitch, useI18n } from '../i18n'
import PushCard from './PushCard'
import CheckInButton from './CheckInButton'
import MessageBanner from './MessageBanner'
import { TaskList, type DoneBy } from './Tasks'
import { getLeaderboard, LeaderboardList, type Leaderboard } from '../lib/leaderboard'
import { getFollowedTeam, getMyDevice, getTeamView, leavePlay, setFollowedTeam, type MyDevice, type TeamView } from './session'

type TeamRow = { id: string; name: string; color: string }

/** 7:05 or 1:07:05 */
function formatElapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

export default function PlayerHome() {
  const { t, lang } = useI18n()
  const navigate = useNavigate()
  const [device, setDevice] = useState<MyDevice | null>(null)
  const [teams, setTeams] = useState<TeamRow[]>([])
  const [follow, setFollow] = useState<string | null>(getFollowedTeam())
  const [view, setView] = useState<TeamView | null>(null)
  const [board, setBoard] = useState<Leaderboard | null>(null)
  const [doneRows, setDoneRows] = useState<{ task_id: string; team_id: string }[]>([])
  const [now, setNow] = useState(Date.now())
  const [fresh, setFresh] = useState(false)
  const [offline, setOffline] = useState(!navigator.onLine)
  const [liveUp, setLiveUp] = useState(true)
  const offset = useRef(0) // server clock minus phone clock
  const lastCount = useRef<number | null>(null)
  const refetchingFor = useRef<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const v = await getTeamView(follow)
      if (!v) {
        navigate('/', { replace: true })
        return
      }
      offset.current = Date.parse(v.server_now) - Date.now()
      const count = v.leg?.revealed_count ?? 0
      if (lastCount.current !== null && count > lastCount.current) {
        navigator.vibrate?.([120, 60, 120])
        setFresh(true)
        setTimeout(() => setFresh(false), 4000)
      }
      lastCount.current = count
      setView(v)
      if (v.play.show_leaderboard || v.play.revealed) setBoard(await getLeaderboard().catch(() => null))
      else setBoard(null)
      setOffline(false)
    } catch {
      // Network trouble: show it, and the polling below keeps retrying.
      setOffline(true)
    }
  }, [follow, navigate])

  // Who am I, and which teams are in the game?
  useEffect(() => {
    getMyDevice().then((d) => {
      if (!d) {
        navigate('/', { replace: true })
        return
      }
      setDevice(d)
      supabase
        .from('teams')
        .select('id, name, color')
        .eq('play_id', d.play_id)
        .order('created_at')
        .then(({ data }) => setTeams(data ?? []))
    })
  }, [navigate])

  // Load the view, and reload on live updates, when the phone wakes up, and every minute as a fallback.
  useEffect(() => {
    if (!device) return
    lastCount.current = null
    refresh()
    const channel = supabase
      .channel(`play-${device.play_id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_legs' }, () => refresh())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'submissions' }, () => refresh())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'plays', filter: `id=eq.${device.play_id}` }, () =>
        refresh(),
      )
      .subscribe((status) => {
        const up = status === 'SUBSCRIBED'
        setLiveUp(up)
        if (up) refresh() // catch up on anything missed while disconnected
      })
    const onVisible = () => document.visibilityState === 'visible' && refresh()
    const onOnline = () => {
      setOffline(false)
      refresh()
    }
    const onOffline = () => setOffline(true)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      supabase.removeChannel(channel)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [device, refresh])

  // Fallback polling: every minute normally, every 10 seconds while live updates or the network are down.
  useEffect(() => {
    if (!device) return
    const poll = setInterval(refresh, liveUp && !offline ? 60_000 : 10_000)
    return () => clearInterval(poll)
  }, [device, refresh, liveUp, offline])

  // Who has done which bonus task (no answers, just team and time), live.
  useEffect(() => {
    if (!device) return
    const load = () =>
      supabase
        .from('bonus_done')
        .select('task_id, team_id')
        .eq('play_id', device.play_id)
        .order('done_at')
        .then(({ data }) => setDoneRows(data ?? []))
    load()
    const channel = supabase
      .channel(`bonus-${device.play_id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bonus_done', filter: `play_id=eq.${device.play_id}` }, load)
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [device])

  // Countdown tick; fetch the new clue when its time comes.
  useEffect(() => {
    const id = setInterval(() => {
      setNow(Date.now())
      // Fetch again when the next clue is due, or when the leg's time runs out.
      const l = view?.leg
      // The automatic start of the next leg: ask the server to start it as soon as our countdown ends.
      if (l?.next_leg_at && view?.role === 'team' && Date.now() + offset.current >= Date.parse(l.next_leg_at)
          && refetchingFor.current !== `start:${l.next_leg_at}`) {
        refetchingFor.current = `start:${l.next_leg_at}`
        setTimeout(() => {
          supabase.rpc('start_my_due_leg').then(() => refresh(), () => refresh())
        }, 400)
        return
      }
      const due = [l?.next_clue_at, l?.next_leg_at, l && !l.checked_in_at && !l.timed_out ? l.deadline_at : null]
      for (const at of due) {
        if (at && Date.now() + offset.current >= Date.parse(at) && refetchingFor.current !== at) {
          refetchingFor.current = at
          setTimeout(refresh, 400) // a moment of slack so the server agrees it's time
          break
        }
      }
    }, 500)
    return () => clearInterval(id)
  }, [view, refresh])

  if (!device || !view) return <main className="join" />

  const isTeam = view.role === 'team'
  const leg = view.leg

  async function leave() {
    if (!window.confirm(isTeam ? t('player.confirmLeave') : t('player.confirmStopWatching'))) return
    await leavePlay(device!.play_id)
    navigate('/', { replace: true })
  }

  const header = (
    <>
      {offline && <div className="net-banner">{t('net.offline')}</div>}
      <div className="top-row">
        <div className="badge">Race Day</div>
        <LanguageSwitch />
      </div>
      <p className="eyebrow">{view.play.name}</p>
      <h1 className="team-title">
        <span className="dot big" style={{ background: view.team.color }} />
        {isTeam ? view.team.name : t('player.following', { name: view.team.name })}
      </h1>
      <MessageBanner playId={view.play.id} reloadKey={Date.parse(view.server_now)} />
    </>
  )

  const followSwitch = !isTeam && teams.length > 1 && (
    <div className="follow-switch">
      <span>{t('player.followAnother')}</span>
      <div className="chips">
        {teams.map((x) => (
          <button
            key={x.id}
            className={`chip${x.id === view.team.id ? ' on' : ''}`}
            onClick={() => {
              setFollow(x.id)
              setFollowedTeam(x.id)
            }}
          >
            <span className="dot" style={{ background: x.color }} />
            {x.name}
          </button>
        ))}
      </div>
    </div>
  )

  const standings =
    board && board.visible && board.rows.length > 0 && !view.play.revealed ? (
      <div className="standings">
        <h3>{t('lb.standings')}</h3>
        <LeaderboardList board={board} highlightTeamId={view.team.id} />
      </div>
    ) : null

  const doneBy: DoneBy = {}
  for (const task of view.bonus_tasks ?? []) {
    doneBy[task.id] = doneRows
      .filter((r) => r.task_id === task.id)
      .map((r) => teams.find((x) => x.id === r.team_id))
      .filter((x): x is TeamRow => !!x)
  }

  const taskProps = {
    playId: view.play.id,
    teamId: view.team.id,
    readOnly: !isTeam,
    offsetMs: offset.current,
    onChanged: refresh,
  }

  const leaveButton = (
    <button className="text-btn" onClick={leave}>
      {isTeam ? t('player.leave') : t('player.stopWatching')}
    </button>
  )

  // Final results
  if (view.play.revealed && board) {
    const winners = board.rows.filter((r) => r.rank === 1)
    const mine = board.rows.find((r) => r.team.id === view.team.id)
    return (
      <main className="join player final">
        <div className="top-row">
          <div className="badge">Race Day</div>
          <LanguageSwitch />
        </div>
        <p className="eyebrow">{view.play.name}</p>
        <h1>{t('final.title')}</h1>
        <div className="winner-card">
          <span className="trophy" aria-hidden>
            ★
          </span>
          <strong>{winners.length === 1 ? t('final.winner', { name: winners[0].team.name }) : t('final.winners')}</strong>
          {winners.length > 1 && <span>{winners.map((w) => w.team.name).join(' · ')}</span>}
        </div>
        {isTeam && mine && <p className="your-place">{t('final.yourPlace', { n: mine.rank })}</p>}
        <LeaderboardList board={board} highlightTeamId={view.team.id} showBreakdown />
        <p className="join-note">{t('final.thanks')}</p>
        {leaveButton}
      </main>
    )
  }

  // Waiting for the first leg
  if (!leg) {
    return (
      <main className="join player">
        {header}
        <div className="wait-card">
          <h2>{isTeam ? t('player.youreIn') : t('player.waitingStart')}</h2>
          <p>{t('player.notStarted')}</p>
        </div>
        <PushCard />
        {standings}
        {followSwitch}
        <div className="teams-in-game">
          <h3>{t('player.teamsInGame')}</h3>
          <ul>
            {teams.map((x) => (
              <li key={x.id}>
                <span className="dot" style={{ background: x.color }} />
                {x.name}
                {isTeam && x.id === view.team.id ? <span className="you">{t('player.you')}</span> : null}
              </li>
            ))}
          </ul>
        </div>
        {leaveButton}
      </main>
    )
  }

  const legEndMs = leg.checked_in_at ? Date.parse(leg.checked_in_at) : now + offset.current
  const timeOnLeg = formatElapsed(legEndMs - Date.parse(leg.started_at))
  // With a max time, the timer counts down to it until the team checks in.
  const msToDeadline = leg.deadline_at && !leg.checked_in_at ? Date.parse(leg.deadline_at) - (now + offset.current) : null
  const timerState =
    leg.checked_in_at ? ' stopped' : msToDeadline === null ? '' : msToDeadline <= 0 ? ' over' : msToDeadline <= 600000 ? ' soon' : ''
  const legHeader = (
    <div className="leg-row">
      <div className="leg-banner">
        <span>{t('game.legOf', { n: leg.number, total: view.leg_count })}</span>
        <strong>{leg.checked_in_at ? t('task.arrived') : t('game.whereNext')}</strong>
      </div>
      {msToDeadline !== null ? (
        <div className={`leg-timer${timerState}`} aria-label={t('game.timeLeft')}>
          <span>{t('game.timeLeft')}</span>
          <strong>{formatElapsed(msToDeadline + 999)}</strong>
        </div>
      ) : (
        <div className={`leg-timer${timerState}`} aria-label={t('game.timeOnLeg')}>
          <span>{t('game.timeOnLeg')}</span>
          <strong>{timeOnLeg}</strong>
        </div>
      )}
    </div>
  )

  // What happens next after check-in: a countdown to the automatic start, tasks left, or wait for the game master.
  const msToNextLeg = leg.next_leg_at ? Date.parse(leg.next_leg_at) - (now + offset.current) : null
  const nextLegNote =
    msToNextLeg !== null ? (
      <div className="next-leg-card" role="status">
        <span>{t('auto.startsIn')}</span>
        <strong>{msToNextLeg > 0 ? formatElapsed(msToNextLeg + 999) : t('auto.startingNow')}</strong>
      </div>
    ) : leg.auto_next && (leg.required_left ?? 0) > 0 ? (
      <p className="join-note strong">{t('auto.tasksLeft', { n: leg.required_left ?? 0 })}</p>
    ) : leg.social ? (
      <p className="join-note">{t('auto.social')}</p>
    ) : (
      <p className="join-note">{t('task.waitResult')}</p>
    )

  // Checked in: placement and the task
  if (leg.checked_in_at) {
    return (
      <main className="join player">
        {header}
        {legHeader}
        <div className="arrived-card">
          {leg.placement ? <strong>{t('task.place', { n: leg.placement })}</strong> : null}
          <span>
            {t('task.checkedInAt', {
              time: new Date(leg.checked_in_at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }),
            })}
          </span>
        </div>
        {leg.tasks.length === 0 && <p className="join-note">{t('task.noTask')}</p>}
        <TaskList tasks={leg.tasks.filter((x) => x.timing === 'on_site')} title={t('tk.here')} {...taskProps} />
        <TaskList tasks={leg.tasks.filter((x) => x.timing !== 'on_site')} title={t('tk.onTheWay')} {...taskProps} />
        <TaskList tasks={view.bonus_tasks ?? []} title={t('tk.bonusSection')} doneBy={doneBy} {...taskProps} closedNote={t('tk.closedBonus')} />
        {nextLegNote}
        <PushCard />
        {standings}
        {followSwitch}
        {leaveButton}
      </main>
    )
  }

  // Clue screen
  const msLeft = leg.next_clue_at ? Date.parse(leg.next_clue_at) - (now + offset.current) : null

  return (
    <main className="join player">
      {header}

      {legHeader}

      {leg.timed_out && (
        <div className="timeout-card" role="alert">
          <h2>{t('game.timeUpTitle')}</h2>
          <p>{t('game.timeUpBody')}</p>
          {leg.destination?.name && <p className="dest">{leg.destination.name}</p>}
          {leg.destination?.address && <p>{leg.destination.address}</p>}
          {leg.destination?.lat != null && leg.destination?.lng != null && (
            <a
              className="map-btn"
              href={`https://www.google.com/maps/search/?api=1&query=${leg.destination.lat},${leg.destination.lng}`}
              target="_blank"
              rel="noreferrer"
            >
              {t('game.openMap')}
            </a>
          )}
        </div>
      )}
      {!leg.timed_out && msToDeadline !== null && msToDeadline > 0 && msToDeadline <= 600000 && (
        <p className="tk-note warn">{t('game.timeSoon')}</p>
      )}

      {leg.total_clues === 0 && <p className="join-note">{t('game.noClues')}</p>}

      <ol className="clues">
        {leg.clues.map((c, i) => (
          <li key={c.n} className={`clue${i === 0 ? ' newest' : ''}${i === 0 && fresh ? ' fresh' : ''}`}>
            <span className="clue-label">
              {t('game.clue', { n: c.n })}
              {i === 0 && leg.clues.length > 1 ? ` · ${t('game.newest')}` : ''}
            </span>
            <p>{c.text}</p>
          </li>
        ))}
      </ol>

      <div className="next-clue">
        {msLeft !== null && msLeft > 0
          ? t('game.nextClueIn', { time: formatCountdown(msLeft) })
          : leg.total_clues > 0 && leg.revealed_count >= leg.total_clues
            ? t('game.allClues')
            : '…'}
      </div>

      <TaskList
        tasks={leg.tasks.filter((x) => x.timing !== 'on_site')}
        title={t('tk.onTheWay')}
        {...taskProps}
        closedNote={leg.timed_out ? t('tk.closedTimeUp') : undefined}
      />

      {isTeam && <CheckInButton onCheckedIn={refresh} gatesOpen={leg.gates_open} />}
      <TaskList tasks={view.bonus_tasks ?? []} title={t('tk.bonusSection')} doneBy={doneBy} {...taskProps} closedNote={t('tk.closedBonus')} />
      <PushCard />

      {standings}
      {followSwitch}
      {leaveButton}
    </main>
  )
}
