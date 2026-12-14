import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import AdminPushCard from './AdminPushCard'
import { useI18n } from '../i18n'

type PlayRow = {
  id: string
  name: string
  game_code: string
  status: 'setup' | 'live' | 'finished'
  created_at: string
  scripts: { name: string } | null
  teams: { id: string }[]
}

type ScriptOption = { id: string; name: string }


export default function PlayList() {
  const { t } = useI18n()
  const [plays, setPlays] = useState<PlayRow[] | null>(null)
  const [scripts, setScripts] = useState<ScriptOption[]>([])
  const [showNew, setShowNew] = useState(false)
  const [scriptId, setScriptId] = useState('')
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const navigate = useNavigate()

  useEffect(() => {
    supabase
      .from('plays')
      // Only team ids: the teams table's PIN column is locked, so a plain count would be refused.
      .select('id, name, game_code, status, created_at, scripts(name), teams(id)')
      .order('created_at', { ascending: false })
      .then(({ data, error }) => {
        if (error) setError(error.message)
        else setPlays(data as unknown as PlayRow[])
      })
    supabase
      .from('scripts')
      .select('id, name')
      .order('updated_at', { ascending: false })
      .then(({ data }) => {
        setScripts(data ?? [])
        if (data?.[0]) setScriptId(data[0].id)
      })
  }, [])

  async function create(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { data, error } = await supabase.rpc('create_play', {
      p_script_id: scriptId,
      p_name: name,
      p_code: code || null,
    })
    setBusy(false)
    if (error) {
      setError(error.message.includes('duplicate') ? t('plays.codeTaken') : error.message)
      return
    }
    navigate(`/admin/plays/${data}`)
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>{t('plays.title')}</h1>
          <p className="muted">{t('plays.lead')}</p>
        </div>
        {!showNew && (
          <button className="btn primary" onClick={() => setShowNew(true)} disabled={scripts.length === 0}>
            {t('plays.new')}
          </button>
        )}
      </div>

      <AdminPushCard />

      {error && <p className="error">{error}</p>}

      {showNew && (
        <form className="card" onSubmit={create}>
          <h2>{t('plays.new')}</h2>
          <p className="muted small">{t('plays.newHint')}</p>
          <div className="grid-2">
            <label className="field">
              <span>{t('plays.script')}</span>
              <select value={scriptId} onChange={(e) => setScriptId(e.target.value)} required>
                {scripts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('plays.name')}</span>
              <input value={name} placeholder={t('plays.namePh')} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('plays.code')}</span>
              <input
                value={code}
                placeholder={t('plays.codePh')}
                maxLength={12}
                onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              />
            </label>
          </div>
          <div className="inline-row">
            <button className="btn primary" disabled={busy || !scriptId || (code.length > 0 && code.length < 4)}>
              {busy ? t('plays.creating') : t('plays.create')}
            </button>
            <button type="button" className="btn link" onClick={() => setShowNew(false)}>
              {t('common.cancel')}
            </button>
            {code.length > 0 && code.length < 4 && <span className="muted small">{t('plays.codeTooShort')}</span>}
          </div>
        </form>
      )}

      {plays === null && <p className="muted">{t('common.loading')}</p>}
      {plays?.length === 0 && !showNew && (
        <div className="card empty">
          <p>
            {scripts.length === 0
              ? t('plays.emptyNoScripts')
              : t('plays.empty')}
          </p>
        </div>
      )}

      <ul className="script-list">
        {plays?.map((p) => (
          <li key={p.id} className="card script-row">
            <Link to={`/admin/plays/${p.id}`} className="script-link">
              <strong>
                {p.name} <span className={`status ${p.status}`}>{t(`status.${p.status}`)}</span>
              </strong>
              <span className="muted small">
                {t('plays.code_label')} <span className="code">{p.game_code}</span> ·{' '}
                {t('n.teams', { n: p.teams.length })}
                {p.scripts ? ` · ${t('plays.fromScript', { name: p.scripts.name })}` : ''}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
