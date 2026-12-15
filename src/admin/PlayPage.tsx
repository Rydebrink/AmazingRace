import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useI18n } from '../i18n'
import LiveControl, { type LiveLeg } from './LiveControl'
import ResultsPanel from './ResultsPanel'
import MessagesPanel from './MessagesPanel'
import ReviewPanel from './ReviewPanel'
import AdminPushCard from './AdminPushCard'

type Play = {
  id: string
  name: string
  game_code: string
  status: 'setup' | 'live' | 'finished'
  clue_interval_sec: number
  max_leg_minutes: number | null
  auto_advance: boolean
  auto_advance_delay_sec: number
  scoring_mode: 'placement' | 'time'
  placement_points: number[]
  show_leaderboard: boolean
  revealed_at: string | null
  scripts: { id: string; name: string } | null
}

type Team = { id: string; name: string; color: string; pin: string | null; devices: number }

type LegRow = LiveLeg & {
  location_name: string | null
  is_social_stop: boolean
  lat: number | null
}

const PALETTE = ['#e63946', '#2a9d8f', '#f4a261', '#457b9d', '#8e44ad', '#e9c46a', '#264653', '#d62d8a']
const randomPin = () => String(Math.floor(Math.random() * 10000)).padStart(4, '0')

export default function PlayPage() {
  const { t } = useI18n()
  const { id } = useParams()
  const navigate = useNavigate()
  const [play, setPlay] = useState<Play | null>(null)
  const playLoaded = play !== null
  useEffect(() => {
    // A tapped notification opens the page at #review or #live: scroll there once the page has content.
    if (!playLoaded || !window.location.hash) return
    const id = window.location.hash.slice(1)
    const timer = setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }), 300)
    return () => clearTimeout(timer)
  }, [playLoaded])
  const [teams, setTeams] = useState<Team[]>([])
  const [legs, setLegs] = useState<LegRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [savedNote, setSavedNote] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [resets, setResets] = useState(0)

  const loadTeams = useCallback(async () => {
    const { data, error } = await supabase.rpc('admin_list_teams', { p_play_id: id })
    if (error) setError(error.message)
    else setTeams(data as Team[])
  }, [id])

  const loadPlay = useCallback(async () => {
    const { data, error } = await supabase
      .from('plays')
      .select('id, name, game_code, status, clue_interval_sec, max_leg_minutes, auto_advance, auto_advance_delay_sec, scoring_mode, placement_points, show_leaderboard, revealed_at, scripts(id, name)')
      .eq('id', id)
      .single()
    if (error) setError(error.message)
    else setPlay(data as unknown as Play)
  }, [id])

  useEffect(() => {
    if (!id) return
    loadPlay()
    supabase
      .from('play_legs')
      .select('id, position, name, skipped, clue_interval_sec, max_minutes, task_bonus_points, location_name, is_social_stop, lat, play_clues(count)')
      .eq('play_id', id)
      .order('position')
      .then(({ data }) => setLegs((data as unknown as LegRow[]) ?? []))
    loadTeams()
    // The status changes to "live" when the first leg starts.
    const channel = supabase
      .channel(`play-admin-${id}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'plays', filter: `id=eq.${id}` }, () => loadPlay())
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [id, loadTeams, loadPlay])

  if (error && !play) return <p className="error">{error}</p>
  if (!play) return <p className="muted">{t('common.loading')}</p>

  async function savePlay(patch: Partial<Play>) {
    setError(null)
    const { error } = await supabase.from('plays').update(patch).eq('id', play!.id)
    if (error) {
      setError(
        error.message.includes('duplicate')
          ? t('plays.codeTaken')
          : error.message.includes('game_code')
            ? t('plays.codeInvalid')
            : error.message,
      )
      return false
    }
    setPlay({ ...play!, ...patch })
    setSavedNote(t('common.saved'))
    setTimeout(() => setSavedNote(null), 1500)
    return true
  }

  async function addTeam() {
    const color = PALETTE.find((c) => !teams.some((x) => x.color === c)) ?? PALETTE[teams.length % PALETTE.length]
    const { error } = await supabase
      .from('teams')
      .insert({ play_id: play!.id, name: t('play.newTeamName', { n: teams.length + 1 }), color, pin: randomPin() })
    if (error) setError(error.message)
    else loadTeams()
  }

  async function saveTeam(team: Team, patch: Partial<Team>) {
    if (patch.pin !== undefined && !/^\d{4}$/.test(patch.pin ?? '')) {
      setError(t('play.pinInvalid'))
      loadTeams()
      return
    }
    setError(null)
    const { error } = await supabase.from('teams').update(patch).eq('id', team.id)
    if (error) setError(error.message)
    loadTeams()
  }

  async function removeTeam(team: Team) {
    if (!window.confirm(t('play.confirmRemoveTeam', { name: team.name }))) return
    const { error } = await supabase.from('teams').delete().eq('id', team.id)
    if (error) setError(error.message)
    else loadTeams()
  }

  async function resetPlay() {
    if (!window.confirm(t('play.confirmReset', { name: play!.name }))) return
    setError(null)
    const { error } = await supabase.rpc('reset_play', { p_play_id: play!.id })
    if (error) {
      setError(error.message)
      return
    }
    await loadPlay()
    setResets((n) => n + 1) // remount live control with fresh data
    setSavedNote(t('play.resetDone'))
    setTimeout(() => setSavedNote(null), 2500)
  }

  async function removePlay() {
    if (!window.confirm(t('play.confirmDelete', { name: play!.name }))) return
    const { error } = await supabase.from('plays').delete().eq('id', play!.id)
    if (error) setError(error.message)
    else navigate('/admin/plays')
  }

  const joinLink = `${window.location.origin}/?code=${play.game_code}`

  return (
    <section>
      <div className="page-head">
        <div>
          <Link to="/admin/plays" className="muted small">
            {t('plays.all')}
          </Link>
          <h1>
            {play.name} <span className={`status ${play.status}`}>{t(`status.${play.status}`)}</span>
          </h1>
          {play.scripts && (
            <p className="muted small">
              {t('play.copiedFrom')} <Link to={`/admin/scripts/${play.scripts.id}`}>{play.scripts.name}</Link>
            </p>
          )}
        </div>
        <div className="save-area">{savedNote && <span className="ok small">{savedNote}</span>}</div>
      </div>

      {error && <p className="error">{error}</p>}

      <AdminPushCard />

      <nav className="jump-nav">
        <a href="#live">{t('nav.jumpLive')}</a>
        <a href="#review">{t('nav.jumpReview')}</a>
        <a href="#messages">{t('nav.jumpMsg')}</a>
        <a href="#board">{t('nav.jumpBoard')}</a>
        <a href="#teams">{t('nav.jumpTeams')}</a>
      </nav>

      <div className="card join-card">
        <div>
          <span className="muted small">{t('play.gameCode')}</span>
          <div className="big-code">{play.game_code}</div>
        </div>
        <div className="join-link">
          <span className="muted small">{t('play.joinLink')}</span>
          <div className="inline-row">
            <code>{joinLink}</code>
            <button
              className="btn small secondary"
              onClick={() => {
                navigator.clipboard?.writeText(joinLink)
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              }}
            >
              {copied ? t('common.copied') : t('common.copy')}
            </button>
          </div>
        </div>
      </div>

      <span id="live" className="anchor" />
      <LiveControl
        key={resets}
        playId={play.id}
        legs={legs}
        teams={teams}
        defaultIntervalSec={play.clue_interval_sec}
        defaultMaxMinutes={play.max_leg_minutes}
        autoAdvance={play.auto_advance}
        mode={play.scoring_mode}
      />

      <span id="review" className="anchor" />
      <ReviewPanel playId={play.id} teams={teams} />

      <span id="messages" className="anchor" />
      <MessagesPanel playId={play.id} />

      <span id="board" className="anchor" />
      <ResultsPanel
        key={`r${resets}`}
        playId={play.id}
        teams={teams}
        mode={play.scoring_mode}
        revealed={!!play.revealed_at}
        onChanged={loadPlay}
      />

      <span id="teams" className="anchor" />
      <div className="card">
        <div className="legs-head tight">
          <h2>{t('play.teams')}</h2>
          <span className="muted small">{t('play.teamsHint')}</span>
        </div>
        {teams.length === 0 && <p className="muted">{t('play.noTeams')}</p>}
        <table className="team-table">
          {teams.length > 0 && (
            <thead>
              <tr>
                <th>{t('play.color')}</th>
                <th>{t('play.team')}</th>
                <th>{t('play.pin')}</th>
                <th>{t('play.phones')}</th>
                <th />
              </tr>
            </thead>
          )}
          <tbody>
            {teams.map((team) => (
              <tr key={team.id}>
                <td>
                  <input
                    type="color"
                    className="color-input"
                    defaultValue={team.color}
                    onBlur={(e) => e.target.value !== team.color && saveTeam(team, { color: e.target.value })}
                  />
                </td>
                <td>
                  <input
                    defaultValue={team.name}
                    onBlur={(e) =>
                      e.target.value.trim() && e.target.value !== team.name && saveTeam(team, { name: e.target.value.trim() })
                    }
                  />
                </td>
                <td>
                  <input
                    className="pin-input"
                    defaultValue={team.pin ?? ''}
                    inputMode="numeric"
                    maxLength={4}
                    onBlur={(e) => e.target.value !== (team.pin ?? '') && saveTeam(team, { pin: e.target.value })}
                  />
                </td>
                <td className="muted phones-cell">{team.devices}</td>
                <td>
                  <button className="btn small danger" onClick={() => removeTeam(team)}>
                    {t('common.remove')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className="btn small secondary" onClick={addTeam}>
          {t('play.addTeam')}
        </button>
      </div>

      <div className="card">
        <h2>{t('play.settings')}</h2>
        <div className="grid-2">
          <label className="field">
            <span>{t('plays.name')}</span>
            <input
              defaultValue={play.name}
              onBlur={(e) => e.target.value.trim() && e.target.value !== play.name && savePlay({ name: e.target.value.trim() })}
            />
          </label>
          <label className="field">
            <span>{t('play.gameCode')}</span>
            <input
              defaultValue={play.game_code}
              maxLength={12}
              onChange={(e) => (e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              onBlur={async (e) => {
                if (e.target.value === play.game_code) return
                if (!(await savePlay({ game_code: e.target.value }))) e.target.value = play.game_code
              }}
            />
          </label>
          <label className="field">
            <span>{t('editor.interval')}</span>
            <input
              type="number"
              min={1}
              max={120}
              defaultValue={Math.round(play.clue_interval_sec / 60)}
              onBlur={(e) => {
                const sec = Math.max(1, Number(e.target.value) || 5) * 60
                if (sec !== play.clue_interval_sec) savePlay({ clue_interval_sec: sec })
              }}
            />
          </label>
          <label className="field">
            <span>{t('editor.maxLeg')}</span>
            <input
              type="number"
              min={1}
              max={600}
              placeholder={t('editor.maxLegPh')}
              defaultValue={play.max_leg_minutes ?? ''}
              onBlur={(e) => {
                const v = e.target.value ? Math.max(1, Number(e.target.value)) : null
                if (v !== play.max_leg_minutes) savePlay({ max_leg_minutes: v })
              }}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={play.auto_advance} onChange={(e) => savePlay({ auto_advance: e.target.checked })} />
            <span>{t('editor.autoAdvance')}</span>
          </label>
          {play.auto_advance && (
            <label className="field">
              <span>{t('editor.autoDelay')}</span>
              <input
                type="number"
                min={0}
                max={60}
                defaultValue={Math.round(play.auto_advance_delay_sec / 60)}
                onBlur={(e) => {
                  const v = Math.max(0, Number(e.target.value) || 0) * 60
                  if (v !== play.auto_advance_delay_sec) savePlay({ auto_advance_delay_sec: v })
                }}
              />
            </label>
          )}
          <label className="field">
            <span>{t('editor.scoring')}</span>
            <select value={play.scoring_mode} onChange={(e) => savePlay({ scoring_mode: e.target.value as Play['scoring_mode'] })}>
              <option value="placement">{t('editor.placement')}</option>
              <option value="time">{t('editor.time')}</option>
            </select>
          </label>
          {play.scoring_mode === 'placement' && (
            <label className="field">
              <span>{t('editor.points')}</span>
              <input
                defaultValue={play.placement_points.join(', ')}
                onBlur={(e) => {
                  const pts = e.target.value.split(/[,\s]+/).map(Number).filter((n) => Number.isFinite(n) && n >= 0)
                  const next = pts.length ? pts : [4, 3, 2, 1]
                  e.target.value = next.join(', ')
                  if (next.join() !== play.placement_points.join()) savePlay({ placement_points: next })
                }}
              />
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={play.show_leaderboard} onChange={(e) => savePlay({ show_leaderboard: e.target.checked })} />
            <span>{t('play.showLeaderboard')}</span>
          </label>
        </div>
      </div>

      <div className="card">
        <div className="legs-head tight">
          <h2>{t('play.legsTitle')}</h2>
          <span className="muted small">{t('play.legsHint')}</span>
        </div>
        <ol className="plain-legs">
          {legs.map((l) => (
            <li key={l.id}>
              <span className="leg-num small-num">{l.position}</span>
              <span>
                <strong>{l.name || t('editor.unnamedLeg')}</strong>
                <span className="muted small">
                  {' '}
                  · {l.location_name || t('play.noLocation')}
                  {l.is_social_stop ? ` · ${t('editor.socialStop')}` : ''} · {t('n.clues', { n: l.play_clues[0]?.count ?? 0 })}
                  {l.lat == null ? ` · ${t('play.noPinWarn')}` : ''}
                </span>
              </span>
            </li>
          ))}
        </ol>
      </div>

      <div className="card danger-zone">
        <div>
          <button className="btn secondary" onClick={resetPlay}>
            {t('play.resetPlay')}
          </button>
          <p className="muted small">{t('play.resetHint')}</p>
        </div>
        <button className="btn danger" onClick={removePlay}>
          {t('play.deletePlay')}
        </button>
      </div>
    </section>
  )
}
