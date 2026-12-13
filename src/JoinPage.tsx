import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { findPlay, getMyDevice, joinSpectator, joinTeam, setFollowedTeam, type FoundPlay } from './player/session'

type Step = 'code' | 'pick' | 'pin' | 'follow'

export default function JoinPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [checking, setChecking] = useState(true)
  const [step, setStep] = useState<Step>('code')
  const [code, setCode] = useState((params.get('code') ?? '').toUpperCase())
  const [play, setPlay] = useState<FoundPlay | null>(null)
  const [teamId, setTeamId] = useState<string | null>(null)
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // A phone that has already joined goes straight back into the game.
  useEffect(() => {
    getMyDevice()
      .then((d) => {
        if (d) navigate('/play', { replace: true })
        else setChecking(false)
      })
      .catch(() => setChecking(false))
  }, [navigate])

  async function lookUp(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const found = await findPlay(code)
      if (!found) setError('No game with that code. Check it with your game master.')
      else {
        setPlay(found)
        setStep('pick')
      }
    } catch (err) {
      const msg = (err as Error).message
      setError(
        /signup|sign.?up|anonymous/i.test(msg)
          ? "Joining is switched off right now. Tell the game master (anonymous sign-ins are disabled)."
          : msg,
      )
    }
    setBusy(false)
  }

  async function submitPin(e: React.FormEvent) {
    e.preventDefault()
    if (!teamId) return
    setBusy(true)
    setError(null)
    const res = await joinTeam(code, teamId, pin)
    setBusy(false)
    if (res.ok) navigate('/play', { replace: true })
    else {
      setError(res.error ?? 'Could not join.')
      setPin('')
    }
  }

  async function watch(followId: string) {
    setBusy(true)
    setError(null)
    const res = await joinSpectator(code)
    setBusy(false)
    if (res.ok) {
      setFollowedTeam(followId)
      navigate('/play', { replace: true })
    } else setError(res.error ?? 'Could not join.')
  }

  if (checking) return <main className="join" />

  const team = play?.teams.find((t) => t.id === teamId)

  return (
    <main className="join">
      <div className="badge">Race Day</div>

      {step === 'code' && (
        <>
          <h1>Ready, set, go.</h1>
          <p className="lead">Enter the game code from your game master.</p>
          <form className="join-form" onSubmit={lookUp}>
            <label htmlFor="code">Game code</label>
            <input
              id="code"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={12}
              placeholder="e.g. 899JY6"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
            />
            {error && <p className="join-error">{error}</p>}
            <button type="submit" disabled={busy || code.length < 4}>
              {busy ? 'Looking…' : 'Find game'}
            </button>
          </form>
        </>
      )}

      {step === 'pick' && play && (
        <>
          <h1>{play.name}</h1>
          <p className="lead">Which team are you?</p>
          {play.teams.length === 0 && <p className="join-note">No teams yet. Ask the game master to add them.</p>}
          <div className="team-picks">
            {play.teams.map((t) => (
              <button
                key={t.id}
                className="team-pick"
                style={{ borderColor: t.color }}
                onClick={() => {
                  setTeamId(t.id)
                  setPin('')
                  setError(null)
                  setStep('pin')
                }}
              >
                <span className="dot" style={{ background: t.color }} />
                {t.name}
              </button>
            ))}
          </div>
          {play.teams.length > 0 && (
            <button className="text-btn" onClick={() => setStep('follow')}>
              Not playing? Just watch
            </button>
          )}
          <button className="text-btn" onClick={() => setStep('code')}>
            ← Other game code
          </button>
        </>
      )}

      {step === 'pin' && team && (
        <>
          <h1>
            <span className="dot big" style={{ background: team.color }} /> {team.name}
          </h1>
          <p className="lead">Enter your team's PIN. The game master has it.</p>
          <form className="join-form" onSubmit={submitPin}>
            <label htmlFor="pin">Team PIN</label>
            <input
              id="pin"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              placeholder="••••"
              value={pin}
              autoFocus
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            />
            {error && <p className="join-error">{error}</p>}
            <button type="submit" disabled={busy || pin.length !== 4}>
              {busy ? 'Joining…' : 'Join team'}
            </button>
          </form>
          <button className="text-btn" onClick={() => setStep('pick')}>
            ← Pick another team
          </button>
        </>
      )}

      {step === 'follow' && play && (
        <>
          <h1>Watch the race</h1>
          <p className="lead">Pick a team to follow. You'll see their clues, but you can't check in.</p>
          {error && <p className="join-error">{error}</p>}
          <div className="team-picks">
            {play.teams.map((t) => (
              <button key={t.id} className="team-pick" style={{ borderColor: t.color }} disabled={busy} onClick={() => watch(t.id)}>
                <span className="dot" style={{ background: t.color }} />
                Follow {t.name}
              </button>
            ))}
          </div>
          <button className="text-btn" onClick={() => setStep('pick')}>
            ← Back
          </button>
        </>
      )}
    </main>
  )
}
