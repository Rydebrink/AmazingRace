import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useI18n } from '../i18n'

type Message = { id: string; text: string; created_at: string }
const KEY = 'raceday.seenMessages'

const readSeen = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}

/** Shows the newest message from the game master that this phone hasn't dismissed yet. */
export default function MessageBanner({ playId, reloadKey }: { playId: string; reloadKey: number }) {
  const { t, lang } = useI18n()
  const [messages, setMessages] = useState<Message[]>([])
  const [seen, setSeen] = useState<string[]>(readSeen)

  const load = useCallback(async () => {
    const { data } = await supabase
      .from('messages')
      .select('id, text, created_at')
      .eq('play_id', playId)
      .order('created_at', { ascending: false })
      .limit(10)
    setMessages((data as Message[]) ?? [])
  }, [playId])

  // Load on start, whenever the page refreshes its data, and instantly when a message arrives.
  useEffect(() => {
    load()
  }, [load, reloadKey])

  useEffect(() => {
    const channel = supabase
      .channel(`messages-${playId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter: `play_id=eq.${playId}` }, (p) => {
        if (p.eventType === 'INSERT') navigator.vibrate?.([100, 50, 100])
        load()
      })
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [playId, load])

  const current = messages.find((m) => !seen.includes(m.id))
  if (!current) return null

  return (
    <div className="msg-banner" role="status">
      <div>
        <span className="msg-from">
          {t('msg.fromGm')} · {new Date(current.created_at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}
        </span>
        <p>{current.text}</p>
      </div>
      <button
        onClick={() => {
          const next = [...seen, current.id].slice(-50)
          setSeen(next)
          try {
            localStorage.setItem(KEY, JSON.stringify(next))
          } catch {
            /* ignore */
          }
        }}
      >
        {t('msg.ok')}
      </button>
    </div>
  )
}
