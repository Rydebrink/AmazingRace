import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'

type PlayRow = {
  id: string
  name: string
  game_code: string
  status: 'setup' | 'live' | 'finished'
  created_at: string
  scripts: { name: string } | null
  teams: { count: number }[]
}

type ScriptOption = { id: string; name: string }

export const STATUS_LABEL = { setup: 'Setting up', live: 'Live', finished: 'Finished' } as const

export default function PlayList() {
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
      .select('id, name, game_code, status, created_at, scripts(name), teams(count)')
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
      setError(error.message.includes('duplicate') ? 'That game code is already used. Pick another.' : error.message)
      return
    }
    navigate(`/admin/plays/${data}`)
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Plays</h1>
          <p className="muted">A play is one run of a script, with its own game code and teams.</p>
        </div>
        {!showNew && (
          <button className="btn primary" onClick={() => setShowNew(true)} disabled={scripts.length === 0}>
            New play
          </button>
        )}
      </div>

      {error && <p className="error">{error}</p>}

      {showNew && (
        <form className="card" onSubmit={create}>
          <h2>New play</h2>
          <p className="muted small">
            The play gets its own copy of the script. Changes to the play later won't change the script.
          </p>
          <div className="grid-2">
            <label className="field">
              <span>Script</span>
              <select value={scriptId} onChange={(e) => setScriptId(e.target.value)} required>
                {scripts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Name</span>
              <input value={name} placeholder="e.g. Midsummer race 2027" onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>Game code (optional)</span>
              <input
                value={code}
                placeholder="Leave empty for a random code"
                maxLength={12}
                onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              />
            </label>
          </div>
          <div className="inline-row">
            <button className="btn primary" disabled={busy || !scriptId || (code.length > 0 && code.length < 4)}>
              {busy ? 'Creating…' : 'Create play'}
            </button>
            <button type="button" className="btn link" onClick={() => setShowNew(false)}>
              Cancel
            </button>
            {code.length > 0 && code.length < 4 && <span className="muted small">Codes need at least 4 characters.</span>}
          </div>
        </form>
      )}

      {plays === null && <p className="muted">Loading…</p>}
      {plays?.length === 0 && !showNew && (
        <div className="card empty">
          <p>
            {scripts.length === 0
              ? 'Create a script first, then start a play from it.'
              : 'No plays yet. Create one to get a game code and add teams.'}
          </p>
        </div>
      )}

      <ul className="script-list">
        {plays?.map((p) => (
          <li key={p.id} className="card script-row">
            <Link to={`/admin/plays/${p.id}`} className="script-link">
              <strong>
                {p.name} <span className={`status ${p.status}`}>{STATUS_LABEL[p.status]}</span>
              </strong>
              <span className="muted small">
                Code <span className="code">{p.game_code}</span> · {p.teams[0]?.count ?? 0} teams
                {p.scripts ? ` · from "${p.scripts.name}"` : ''}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
