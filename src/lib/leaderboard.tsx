import { supabase } from './supabase'
import { useI18n } from '../i18n'

export type LeaderboardRow = {
  rank: number
  team: { id: string; name: string; color: string }
  points: number
  placement_points: number
  bonus: number
  adjust_points: number
  adjust_seconds: number
  time_sec: number
  legs_done: number
}

export type Leaderboard = {
  mode: 'placement' | 'time'
  visible: boolean
  revealed: boolean
  rows: LeaderboardRow[]
}

/** For players, pass no play id: the server uses the play this phone has joined. */
export async function getLeaderboard(playId?: string): Promise<Leaderboard | null> {
  const { data, error } = await supabase.rpc('get_leaderboard', { p_play_id: playId ?? null })
  if (error) throw error
  return data as Leaderboard | null
}

/** 7:05 or 1:07:05 */
export function formatDuration(totalSec: number) {
  const s = Math.max(0, Math.round(totalSec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`)

export function LeaderboardList({
  board,
  highlightTeamId,
  showBreakdown = false,
}: {
  board: Leaderboard
  highlightTeamId?: string | null
  showBreakdown?: boolean
}) {
  const { t } = useI18n()
  if (board.rows.length === 0) return <p className="muted small">{t('lb.empty')}</p>
  return (
    <ol className="lb-list">
      {board.rows.map((r) => (
        <li key={r.team.id} className={`lb-row${r.team.id === highlightTeamId ? ' me' : ''}${r.rank === 1 ? ' first' : ''}`}>
          <span className="lb-rank">{r.rank}</span>
          <span className="dot" style={{ background: r.team.color }} />
          <span className="lb-name">
            <strong>{r.team.name}</strong>
            <span className="lb-sub">
              {t('lb.legsDone', { n: r.legs_done })}
              {showBreakdown &&
                ` · ${
                  board.mode === 'placement'
                    ? t('lb.breakdown', { p: r.placement_points, b: r.bonus, a: signed(r.adjust_points) })
                    : t('lb.breakdownTime', {
                        t: formatDuration(r.time_sec + r.bonus * 60 - r.adjust_seconds),
                        b: r.bonus,
                        a: signed(Math.round(r.adjust_seconds / 60)),
                      })
                }`}
            </span>
          </span>
          <span className="lb-score">
            {board.mode === 'placement' ? t('lb.points', { n: r.points }) : formatDuration(r.time_sec)}
          </span>
        </li>
      ))}
    </ol>
  )
}
