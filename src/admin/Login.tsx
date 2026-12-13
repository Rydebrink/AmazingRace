import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { LanguageSwitch, useI18n } from '../i18n'

export default function Login() {
  const { t } = useI18n()
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setInfo(null)
    if (mode === 'signin') {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) setError(error.message)
    } else {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: `${window.location.origin}/admin` },
      })
      if (error) setError(error.message)
      else if (!data.session) setInfo(t('login.checkEmail'))
    }
    setBusy(false)
  }

  return (
    <div className="admin-center">
      <form className="card narrow" onSubmit={submit}>
        <div className="top-row">
          <span className="brand-badge">Race Day</span>
          <LanguageSwitch />
        </div>
        <h1>{mode === 'signin' ? t('login.title') : t('login.createTitle')}</h1>

        <label className="field">
          <span>{t('login.email')}</span>
          <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="field">
          <span>{t('login.password')}</span>
          <input
            type="password"
            required
            minLength={8}
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>

        {error && <p className="error">{error}</p>}
        {info && <p className="info">{info}</p>}

        <button className="btn primary" disabled={busy}>
          {busy ? t('login.wait') : mode === 'signin' ? t('login.signIn') : t('login.create')}
        </button>
        {mode === 'signup' && (
          <button
            type="button"
            className="btn link"
            onClick={() => {
              setMode('signin')
              setError(null)
              setInfo(null)
            }}
          >
            {t('login.haveAccount')}
          </button>
        )}
      </form>
    </div>
  )
}
