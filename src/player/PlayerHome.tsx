import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { getFollowedTeam, getMyDevice, leavePlay, setFollowedTeam, type MyDevice } from './session'

type TeamRow = { id: string; name: string; color: string }

export default function PlayerHome() {
  const navigate = useNavigate()
  const [device, setDevice] = useState<MyDevice | null>(null)
  const [teams, setTeams] = useState<TeamRow[]>([])
  const [follow, setFollow] = useState<string | null>(getFollowedTeam())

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

  if (!device) return <main className="join" />

  const isTeam = device.role === 'team'
  const followed = teams.find((t) => t.id === follow) ?? null
  const me = isTeam ? device.teams : followed

  async function leave() {
    const msg = isTeam
      ? 'Leave the game on this phone? You can join again with the game code and PIN.'
      : 'Stop watching this game?'
    if (!window.confirm(msg)) return
    await leavePlay(device!.play_id)
    navigate('/', { replace: true })
  }

  return (
    <main className="join player">
      <div className="badge">Race Day</div>
      <p className="eyebrow">{device.plays?.name}</p>

      {me ? (
        <h1 className="team-title">
          <span className="dot big" style={{ background: me.color }} />
          {isTeam ? me.name : `Following ${me.name}`}
        </h1>
      ) : (
        <h1>Watching</h1>
      )}

      <div className="wait-card">
        <h2>{isTeam ? "You're in!" : 'Waiting for the start'}</h2>
        <p>
          The game hasn't started yet. Keep this page open. The first clue appears here as soon as the game master
          starts the leg.
        </p>
      </div>

      {!isTeam && teams.length > 1 && (
        <div className="follow-switch">
          <span>Follow another team:</span>
          <div className="chips">
            {teams.map((t) => (
              <button
                key={t.id}
                className={`chip${t.id === follow ? ' on' : ''}`}
                onClick={() => {
                  setFollow(t.id)
                  setFollowedTeam(t.id)
                }}
              >
                <span className="dot" style={{ background: t.color }} />
                {t.name}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="teams-in-game">
        <h3>Teams in this game</h3>
        <ul>
          {teams.map((t) => (
            <li key={t.id}>
              <span className="dot" style={{ background: t.color }} />
              {t.name}
              {isTeam && t.id === device.team_id ? <span className="you">you</span> : null}
            </li>
          ))}
        </ul>
      </div>

      <button className="text-btn" onClick={leave}>
        {isTeam ? 'Leave game on this phone' : 'Stop watching'}
      </button>
    </main>
  )
}
