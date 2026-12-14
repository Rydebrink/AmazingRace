import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useI18n } from '../i18n'

type Message = { id: string; text: string; created_at: string }

/** Send a short message to every phone in the play (shown as a banner, plus a push notification). */
export default function MessagesPanel({ playId }: { playId: string }) {
  const { t, lang } = useI18n()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<Message[]>([])

  const load = useCallback(async () => {
    const { data } = await supabase
      .from('messages')
      .select('id, text, created_at')
      .eq('play_id', playId)
      .order('created_at', { ascending: false })
      .limit(20)
    setSent((data as Message[]) ?? [])
  }, [playId])

  useEffect(() => {
    load()
  }, [load])

  async function send(e: React.FormEvent) {
    e.preventDefault()
    const body = text.trim()
    if (!body) return
    setBusy(true)
    setError(null)
    const { error } = await supabase.from('messages').insert({ play_id: playId, text: body })
    if (error) {
      setError(error.message)
      setBusy(false)
      return
    }
    await supabase.from('events').insert({ play_id: playId, type: 'message_sent', data: { text: body } })
    setText('')
    setBusy(false)
    setNote(t('msg.sent'))
    load()
    const { data } = await supabase.functions.invoke('notify-leg-start', { body: { play_id: playId, kind: 'message', text: body } })
    if (data && typeof data.sent === 'number' && data.sent > 0) setNote(t('msg.sentPush', { n: data.sent }))
    setTimeout(() => setNote(null), 5000)
  }

  async function remove(id: string) {
    if (!window.confirm(t('msg.confirmDelete'))) return
    const { error } = await supabase.from('messages').delete().eq('id', id)
    if (error) setError(error.message)
    load()
  }

  return (
    <div className="card">
      <h2>{t('msg.title')}</h2>
      {error && <p className="error">{error}</p>}
      <form className="msg-form" onSubmit={send}>
        <textarea
          rows={2}
          maxLength={240}
          value={text}
          placeholder={t('msg.placeholder')}
          onChange={(e) => setText(e.target.value)}
        />
        <button className="btn primary" disabled={busy || !text.trim()}>
          {busy ? t('msg.sending') : t('msg.send')}
        </button>
      </form>
      {note && <p className="ok small">{note}</p>}
      {sent.length > 0 && (
        <>
          <h3>{t('msg.history')}</h3>
          <ul className="msg-list">
            {sent.map((m) => (
              <li key={m.id}>
                <span className="muted small">
                  {new Date(m.created_at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}
                </span>
                <span className="msg-text">{m.text}</span>
                <button className="btn small link" onClick={() => remove(m.id)}>
                  {t('common.delete')}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
