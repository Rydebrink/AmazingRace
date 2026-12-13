import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { cloneScript, newScript } from './types'
import { loadScript, saveScript } from './api'
import { useI18n } from '../i18n'

type Row = {
  id: string
  name: string
  city: string | null
  updated_at: string
  script_legs: { count: number }[]
}

export default function ScriptList() {
  const { t, lang } = useI18n()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const navigate = useNavigate()

  const refresh = useCallback(async () => {
    const { data, error } = await supabase
      .from('scripts')
      .select('id, name, city, updated_at, script_legs(count)')
      .order('updated_at', { ascending: false })
    if (error) setError(error.message)
    else setRows(data as Row[])
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  async function create() {
    const s = { ...newScript(), name: t('scripts.newName') }
    try {
      await saveScript(s)
      navigate(`/admin/scripts/${s.id}`)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function duplicate(id: string, name: string) {
    try {
      const copy = cloneScript(await loadScript(id), t('scripts.copyName', { name }))
      await saveScript(copy)
      refresh()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function remove(id: string, name: string) {
    if (!window.confirm(t('scripts.confirmDelete', { name }))) return
    const { error } = await supabase.from('scripts').delete().eq('id', id)
    if (error) setError(error.message)
    else refresh()
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>{t('scripts.title')}</h1>
          <p className="muted">{t('scripts.lead')}</p>
        </div>
        <button className="btn primary" onClick={create}>
          {t('scripts.new')}
        </button>
      </div>

      {error && <p className="error">{error}</p>}
      {rows === null && <p className="muted">{t('common.loading')}</p>}
      {rows?.length === 0 && (
        <div className="card empty">
          <p>{t('scripts.empty')}</p>
        </div>
      )}

      <ul className="script-list">
        {rows?.map((r) => (
          <li key={r.id} className="card script-row">
            <Link to={`/admin/scripts/${r.id}`} className="script-link">
              <strong>{r.name}</strong>
              <span className="muted small">
                {r.city ? `${r.city} · ` : ''}
                {t('n.legs', { n: r.script_legs[0]?.count ?? 0 })} ·{' '}
                {t('scripts.edited', { date: new Date(r.updated_at).toLocaleDateString(lang) })}
              </span>
            </Link>
            <div className="row-actions">
              <button className="btn small secondary" onClick={() => duplicate(r.id, r.name)}>
                {t('common.duplicate')}
              </button>
              <button className="btn small danger" onClick={() => remove(r.id, r.name)}>
                {t('common.delete')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
