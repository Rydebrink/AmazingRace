import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { formatCountdown, useI18n } from '../i18n'

export type LiveLeg = {
  id: string
  position: number
  name: string
  skipped: boolean
  clue_interval_sec: number | null
  play_clues: { count: number }[]
}
export type LiveTeam = { id: string; name: string; color: string }

type TeamLeg = {
  id: string
  team_id: string
  play_leg_id: string
  started_at: string | null
  extra_clues: number
  checked_in_at: string | null
  finished_at: string | null
}

type Props = { playId: string; legs: LiveLeg[]; teams: LiveTeam[]; defaultIntervalSec: number }

export default function LiveControl({ playId, legs, teams, defaultIntervalSec }: Props) {
  const { t, lang } = useI18n()
  const [rows, setRows] = useState<TeamLeg[]>([])
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const active = legs.filter((l) => !l.skipped).sort((a, b) => a.position - b.position)
  const legIds = legs.map((l) => l.id).join(',')

  const load = useCallback(async () => {
    if (!legIds) return
    const { data, error } = await supabase
      .from('team_legs')
      .select('id, team_id, play_leg_id, started_at, extra_clues, checked_in_at, finished_at')
      .in('play_leg_id', legIds.split(','))
    if (error) setError(error.message)
    else setRows(data as TeamLeg[])
  }, [legIds])

  useEffect(() => {
    load()
    const channel = supabase
      .channel(`live-${playId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_legs' }, () => load())
      .subscribe()
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      supabase.removeChannel(channel)
      clearInterval(tick)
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
          if (cur) {
            const total = cur.leg.play_clues[0]?.count ?? 0
            const step = (cur.leg.clue_interval_sec ?? defaultIntervalSec) * 1000
            const elapsed = now - Date.parse(cur.row.started_at!)
            const base = 1 + Math.floor(elapsed / step)
            const revealed = Math.min(total, base + cur.row.extra_clues)
            line1 = t('live.onLeg', { n: numberOf(cur.leg), name: cur.leg.name || '' })
            if (cur.row.checked_in_at) {
              line2 = t('live.checkedIn', {
                time: new Date(cur.row.checked_in_at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }),
              })
            } else {
              const nextIn = Date.parse(cur.row.started_at!) + base * step - now
              line2 = `${t('live.clueOf', { r: revealed, t: total })} · ${
                revealed < total ? t('live.nextIn', { time: formatCountdown(nextIn) }) : t('live.allClues')
              }`
              canNextClue = revealed < total
            }
          }
          return (
            <div key={tm.id} className="team-status" style={{ borderLeftColor: tm.color }}>
              <div className="ts-head">
                <span className="dot" style={{ background: tm.color }} />
                <strong>{tm.name}</strong>
              </div>
              <div className="ts-line">{line1}</div>
              {line2 && <div className="ts-line muted small">{line2}</div>}
              <div className="ts-actions">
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
