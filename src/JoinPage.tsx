import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { LanguageSwitch, useI18n } from './i18n'
import type { Key } from './i18n/en'
import { errorCode, findPlay, getMyDevice, joinSpectator, joinTeam, setFollowedTeam, type FoundPlay } from './player/session'

type Step = 'code' | 'pick' | 'pin' | 'follow'

export default function JoinPage() {
  const { t } = useI18n()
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

  const errText = (c?: string) => {
    const key = `join.err.${c ?? 'generic'}` as Key
    const text = t(key)
    return text === key ? t('join.err.generic') : text
  }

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
      if (!found) setError(errText('no_game'))
      else {
        setPlay(found)
        setStep('pick')
      }
    } catch (err) {
      setError(errText(errorCode((err as Error).message)))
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
      setError(errText(res.error))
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
    } else setError(errText(res.error))
  }

  if (checking) return <main className="join" />

  const team = play?.teams.find((x) => x.id === teamId)

  return (
    <main className="join">
      <div className="top-row">
        <div className="badge">Race Day</div>
        <LanguageSwitch />
      </div>

      {step === 'code' && (
        <>
          <h1>{t('join.title')}</h1>
          <p className="lead">{t('join.lead')}</p>
          <form className="join-form" onSubmit={lookUp}>
            <label htmlFor="code">{t('join.codeLabel')}</label>
            <input
              id="code"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={12}
              placeholder={t('join.codePlaceholder')}
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
            />
            {error && <p className="join-error">{error}</p>}
            <button type="submit" disabled={busy || code.length < 4}>
              {busy ? t('join.finding') : t('join.find')}
            </button>
          </form>
        </>
      )}

      {step === 'pick' && play && (
        <>
          <h1>{play.name}</h1>
          <p className="lead">{t('join.whichTeam')}</p>
          {play.teams.length === 0 && <p className="join-note">{t('join.noTeams')}</p>}
          <div className="team-picks">
            {play.teams.map((x) => (
              <button
                key={x.id}
                className="team-pick"
                style={{ borderColor: x.color }}
                onClick={() => {
                  setTeamId(x.id)
                  setPin('')
                  setError(null)
                  setStep('pin')
                }}
              >
                <span className="dot" style={{ background: x.color }} />
                {x.name}
              </button>
            ))}
          </div>
          {play.teams.length > 0 && (
            <button className="text-btn" onClick={() => setStep('follow')}>
              {t('join.justWatch')}
            </button>
          )}
          <button className="text-btn" onClick={() => setStep('code')}>
            {t('join.otherCode')}
          </button>
        </>
      )}

      {step === 'pin' && team && (
        <>
          <h1>
            <span className="dot big" style={{ background: team.color }} /> {team.name}
          </h1>
          <p className="lead">{t('join.pinLead')}</p>
          <form className="join-form" onSubmit={submitPin}>
            <label htmlFor="pin">{t('join.pinLabel')}</label>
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
              {busy ? t('join.joining') : t('join.joinTeam')}
            </button>
          </form>
          <button className="text-btn" onClick={() => setStep('pick')}>
            {t('join.pickAnother')}
          </button>
        </>
      )}

      {step === 'follow' && play && (
        <>
          <h1>{t('join.watchTitle')}</h1>
          <p className="lead">{t('join.watchLead')}</p>
          {error && <p className="join-error">{error}</p>}
          <div className="team-picks">
            {play.teams.map((x) => (
              <button key={x.id} className="team-pick" style={{ borderColor: x.color }} disabled={busy} onClick={() => watch(x.id)}>
                <span className="dot" style={{ background: x.color }} />
                {t('join.follow', { name: x.name })}
              </button>
            ))}
          </div>
          <button className="text-btn" onClick={() => setStep('pick')}>
            {t('common.back')}
          </button>
        </>
      )}
    </main>
  )
}
