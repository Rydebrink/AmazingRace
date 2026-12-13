import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useI18n } from '../i18n'
import { getLeaderboard, LeaderboardList, type Leaderboard } from '../lib/leaderboard'

type Adjustment = { id: string; team_id: string; points: number; seconds: number; note: string | null; created_at: string }
type TeamRef = { id: string; name: string; color: string }

type Props = {
  playId: string
  teams: TeamRef[]
  mode: 'placement' | 'time'
  revealed: boolean
  onChanged: () => void
}

export default function ResultsPanel({ playId, teams, mode, revealed, onChanged }: Props) {
  const { t } = useI18n()
  const [board, setBoard] = useState<Leaderboard | null>(null)
  const [adjustments, setAdjustments] = useState<Adjustment[]>([])
  const [teamId, setTeamId] = useState('')
  const [value, setValue] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setBoard(await getLeaderboard(playId))
    } catch (e) {
      setError((e as Error).message)
    }
    const { data } = await supabase
      .from('adjustments')
      .select('id, team_id, points, seconds, note, created_at')
      .eq('play_id', playId)
      .order('created_at', { ascending: false })
    setAdjustments((data as Adjustment[]) ?? [])
  }, [playId])

  useEffect(() => {
    load()
    const channel = supabase
      .channel(`results-${playId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_legs' }, () => load())
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [playId, load, mode])

  useEffect(() => {
    if (!teamId && teams[0]) setTeamId(teams[0].id)
  }, [teams, teamId])

  async function addAdjustment(e: React.FormEvent) {
    e.preventDefault()
    const n = Number(value)
    if (!teamId || !Number.isFinite(n) || n === 0) return
    setError(null)
    const row = mode === 'placement' ? { points: Math.round(n) } : { seconds: Math.round(n * 60) }
    const { error } = await supabase.from('adjustments').insert({ play_id: playId, team_id: teamId, note: note || null, ...row })
    if (error) setError(error.message)
    setValue('')
    setNote('')
    load()
  }

  async function removeAdjustment(id: string) {
    if (!window.confirm(t('adm.confirmRemoveAdj'))) return
    const { error } = await supabase.from('adjustments').delete().eq('id', id)
    if (error) setError(error.message)
    load()
  }

  async function reveal(show: boolean) {
    if (show && !window.confirm(t('adm.confirmReveal'))) return
    setError(null)
    const { error } = await supabase.rpc('reveal_results', { p_play_id: playId, p_reveal: show })
    if (error) {
      setError(error.message)
      return
    }
    if (show) supabase.functions.invoke('notify-leg-start', { body: { play_id: playId, kind: 'final' } })
    onChanged()
    load()
  }

  const teamName = (id: string) => teams.find((x) => x.id === id)
  const fmtAdj = (a: Adjustment) =>
    mode === 'placement'
      ? `${a.points > 0 ? '+' : ''}${a.points}`
      : `${a.seconds > 0 ? '+' : ''}${Math.round(a.seconds / 60)} min`

  return (
    <div className="card">
      <div className="legs-head tight">
        <h2>{t('lb.title')}</h2>
      </div>
      {error && <p className="error">{error}</p>}
      {board && <LeaderboardList board={board} showBreakdown />}

      <h3>{mode === 'placement' ? t('adm.adjustTitle') : t('adm.adjustTitleTime')}</h3>
      <form className="adjust-form" onSubmit={addAdjustment}>
        <label className="field">
          <span>{t('adm.adjustTeam')}</span>
          <select value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            {teams.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field narrow-field">
          <span>{mode === 'placement' ? t('adm.adjustPoints') : t('adm.adjustMinutes')}</span>
          <input type="number" step="1" value={value} onChange={(e) => setValue(e.target.value)} placeholder="+2" />
        </label>
        <label className="field grow">
          <span>{t('adm.adjustNote')}</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('adm.adjustNotePh')} />
        </label>
        <button className="btn secondary" disabled={!value || Number(value) === 0}>
          {t('adm.adjustAdd')}
        </button>
      </form>

      {adjustments.length > 0 && (
        <ul className="adj-list">
          {adjustments.map((a) => {
            const tm = teamName(a.team_id)
            return (
              <li key={a.id}>
                <span className="dot" style={{ background: tm?.color }} />
                <strong>{tm?.name}</strong>
                <span className="adj-val">{fmtAdj(a)}</span>
                <span className="muted small">{a.note}</span>
                <button className="btn small link" onClick={() => removeAdjustment(a.id)}>
                  {t('common.remove')}
                </button>
              </li>
            )
          })}
        </ul>
      )}

      <div className="reveal-row">
        {revealed ? (
          <>
            <span className="ok">{t('adm.revealed')}</span>
            <button className="btn small link" onClick={() => reveal(false)}>
              {t('adm.hide')}
            </button>
          </>
        ) : (
          <>
            <button className="btn primary" onClick={() => reveal(true)} disabled={teams.length === 0}>
              {t('adm.reveal')}
            </button>
            <span className="muted small">{t('adm.revealHint')}</span>
          </>
        )}
      </div>
    </div>
  )
}
