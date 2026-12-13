import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { STATUS_LABEL } from './PlayList'

type Play = {
  id: string
  name: string
  game_code: string
  status: 'setup' | 'live' | 'finished'
  clue_interval_sec: number
  scoring_mode: 'placement' | 'time'
  placement_points: number[]
  show_leaderboard: boolean
  scripts: { id: string; name: string } | null
}

type Team = { id: string; name: string; color: string; pin: string | null; devices: number }

type LegRow = {
  id: string
  position: number
  name: string
  location_name: string | null
  is_social_stop: boolean
  lat: number | null
  play_clues: { count: number }[]
}

const PALETTE = ['#e63946', '#2a9d8f', '#f4a261', '#457b9d', '#8e44ad', '#e9c46a', '#264653', '#d62d8a']
const randomPin = () => String(Math.floor(Math.random() * 10000)).padStart(4, '0')

export default function PlayPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [play, setPlay] = useState<Play | null>(null)
  const [teams, setTeams] = useState<Team[]>([])
  const [legs, setLegs] = useState<LegRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [savedNote, setSavedNote] = useState<string | null>(null)

  const loadTeams = useCallback(async () => {
    const { data, error } = await supabase.rpc('admin_list_teams', { p_play_id: id })
    if (error) setError(error.message)
    else setTeams(data as Team[])
  }, [id])

  useEffect(() => {
    if (!id) return
    supabase
      .from('plays')
      .select('id, name, game_code, status, clue_interval_sec, scoring_mode, placement_points, show_leaderboard, scripts(id, name)')
      .eq('id', id)
      .single()
      .then(({ data, error }) => {
        if (error) setError(error.message)
        else setPlay(data as unknown as Play)
      })
    supabase
      .from('play_legs')
      .select('id, position, name, location_name, is_social_stop, lat, play_clues(count)')
      .eq('play_id', id)
      .order('position')
      .then(({ data }) => setLegs((data as unknown as LegRow[]) ?? []))
    loadTeams()
  }, [id, loadTeams])

  if (error && !play) return <p className="error">{error}</p>
  if (!play) return <p className="muted">Loading…</p>

  async function savePlay(patch: Partial<Play>) {
    setError(null)
    const { error } = await supabase.from('plays').update(patch).eq('id', play!.id)
    if (error) {
      setError(
        error.message.includes('duplicate')
          ? 'That game code is already used by another play.'
          : error.message.includes('game_code')
            ? 'Game codes need 4–12 letters or digits.'
            : error.message,
      )
      return false
    }
    setPlay({ ...play!, ...patch })
    setSavedNote('Saved')
    setTimeout(() => setSavedNote(null), 1500)
    return true
  }

  async function addTeam() {
    const color = PALETTE.find((c) => !teams.some((t) => t.color === c)) ?? PALETTE[teams.length % PALETTE.length]
    const { error } = await supabase
      .from('teams')
      .insert({ play_id: play!.id, name: `Team ${teams.length + 1}`, color, pin: randomPin() })
    if (error) setError(error.message)
    else loadTeams()
  }

  async function saveTeam(t: Team, patch: Partial<Team>) {
    if (patch.pin !== undefined && !/^\d{4}$/.test(patch.pin ?? '')) {
      setError('PINs must be exactly 4 digits.')
      loadTeams()
      return
    }
    setError(null)
    const { error } = await supabase.from('teams').update(patch).eq('id', t.id)
    if (error) setError(error.message)
    loadTeams()
  }

  async function removeTeam(t: Team) {
    if (!window.confirm(`Remove ${t.name}? Phones signed in to this team will be signed out of the game.`)) return
    const { error } = await supabase.from('teams').delete().eq('id', t.id)
    if (error) setError(error.message)
    else loadTeams()
  }

  async function removePlay() {
    if (!window.confirm(`Delete the play "${play!.name}" with its teams and results? This can't be undone.`)) return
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
            ← All plays
          </Link>
          <h1>
            {play.name} <span className={`status ${play.status}`}>{STATUS_LABEL[play.status]}</span>
          </h1>
          {play.scripts && (
            <p className="muted small">
              Copied from <Link to={`/admin/scripts/${play.scripts.id}`}>{play.scripts.name}</Link>
            </p>
          )}
        </div>
        <div className="save-area">
          {savedNote && <span className="ok small">{savedNote}</span>}
        </div>
      </div>

      {error && <p className="error">{error}</p>}

      <div className="card join-card">
        <div>
          <span className="muted small">Game code</span>
          <div className="big-code">{play.game_code}</div>
        </div>
        <div className="join-link">
          <span className="muted small">Join link for the teams</span>
          <div className="inline-row">
            <code>{joinLink}</code>
            <button className="btn small secondary" onClick={() => navigator.clipboard?.writeText(joinLink)}>
              Copy
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="legs-head tight">
          <h2>Teams</h2>
          <span className="muted small">Hand each team its PIN at the start. One phone per team.</span>
        </div>
        {teams.length === 0 && <p className="muted">No teams yet.</p>}
        <table className="team-table">
          {teams.length > 0 && (
            <thead>
              <tr>
                <th>Color</th>
                <th>Name</th>
                <th>PIN</th>
                <th>Phones</th>
                <th />
              </tr>
            </thead>
          )}
          <tbody>
            {teams.map((t) => (
              <tr key={t.id}>
                <td>
                  <input
                    type="color"
                    className="color-input"
                    defaultValue={t.color}
                    onBlur={(e) => e.target.value !== t.color && saveTeam(t, { color: e.target.value })}
                  />
                </td>
                <td>
                  <input
                    defaultValue={t.name}
                    onBlur={(e) => e.target.value.trim() && e.target.value !== t.name && saveTeam(t, { name: e.target.value.trim() })}
                  />
                </td>
                <td>
                  <input
                    className="pin-input"
                    defaultValue={t.pin ?? ''}
                    inputMode="numeric"
                    maxLength={4}
                    onBlur={(e) => e.target.value !== (t.pin ?? '') && saveTeam(t, { pin: e.target.value })}
                  />
                </td>
                <td className="muted">{t.devices}</td>
                <td>
                  <button className="btn small danger" onClick={() => removeTeam(t)}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className="btn small secondary" onClick={addTeam}>
          + Add team
        </button>
      </div>

      <div className="card">
        <h2>Settings</h2>
        <div className="grid-2">
          <label className="field">
            <span>Name</span>
            <input
              defaultValue={play.name}
              onBlur={(e) => e.target.value.trim() && e.target.value !== play.name && savePlay({ name: e.target.value.trim() })}
            />
          </label>
          <label className="field">
            <span>Game code</span>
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
            <span>Minutes between clues (default)</span>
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
            <span>Scoring</span>
            <select
              value={play.scoring_mode}
              onChange={(e) => savePlay({ scoring_mode: e.target.value as Play['scoring_mode'] })}
            >
              <option value="placement">Placement: points by arrival order</option>
              <option value="time">Time: total time per leg</option>
            </select>
          </label>
          {play.scoring_mode === 'placement' && (
            <label className="field">
              <span>Points for 1st, 2nd, 3rd…</span>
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
            <input
              type="checkbox"
              checked={play.show_leaderboard}
              onChange={(e) => savePlay({ show_leaderboard: e.target.checked })}
            />
            <span>Show the leaderboard to players during the game</span>
          </label>
        </div>
      </div>

      <div className="card">
        <div className="legs-head tight">
          <h2>Legs in this play</h2>
          <span className="muted small">Editing a play's legs comes with live control. For now, edit the script before creating the play.</span>
        </div>
        <ol className="plain-legs">
          {legs.map((l) => (
            <li key={l.id}>
              <span className="leg-num small-num">{l.position}</span>
              <span>
                <strong>{l.name || 'Unnamed leg'}</strong>
                <span className="muted small">
                  {' '}
                  · {l.location_name || 'no location'}
                  {l.is_social_stop ? ' · social stop' : ''} · {l.play_clues[0]?.count ?? 0} clue{(l.play_clues[0]?.count ?? 0) === 1 ? '' : 's'}
                  {l.lat == null ? ' · no pin!' : ''}
                </span>
              </span>
            </li>
          ))}
        </ol>
      </div>

      <button className="btn danger" onClick={removePlay}>
        Delete play
      </button>
    </section>
  )
}
