import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useI18n } from '../i18n'
import type { Key } from '../i18n/en'

type Status = 'idle' | 'locating' | Key

/** Asks the phone for its position and lets the server decide whether the team is there. */
export default function CheckInButton({ onCheckedIn, gatesOpen = true }: { onCheckedIn: () => void; gatesOpen?: boolean }) {
  const { t } = useI18n()
  const [status, setStatus] = useState<Status>('idle')
  const waiting = useRef(false)

  // When offline, check in again as soon as the phone is back online.
  useEffect(() => {
    const retry = () => {
      if (waiting.current) {
        waiting.current = false
        checkIn()
      }
    }
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  })

  const isNetworkError = (message: string) => !navigator.onLine || /fetch|network|load failed|timeout/i.test(message)

  function checkIn() {
    if (!navigator.geolocation) {
      setStatus('checkin.gpsFailed')
      return
    }
    setStatus('locating')
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { data, error } = await supabase.rpc('check_in', {
          p_lat: pos.coords.latitude,
          p_lng: pos.coords.longitude,
          p_accuracy: pos.coords.accuracy,
        })
        if (error) {
          if (isNetworkError(error.message)) {
            waiting.current = true
            return setStatus('checkin.offline')
          }
          return setStatus('checkin.failed')
        }
        const res = data as { ok: boolean; reason?: string }
        if (res.ok) {
          navigator.vibrate?.(200)
          setStatus('idle')
          onCheckedIn()
        } else if (res.reason === 'too_far') setStatus('checkin.tooFar')
        else if (res.reason === 'no_location') setStatus('checkin.noLocation')
        else if (res.reason === 'gate') setStatus('checkin.gate')
        else setStatus('checkin.failed')
      },
      (err) => setStatus(err.code === err.PERMISSION_DENIED ? 'checkin.gpsDenied' : 'checkin.gpsFailed'),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    )
  }

  const message = status !== 'idle' && status !== 'locating' ? t(status) : null

  return (
    <div className="checkin">
      <button className="checkin-btn" onClick={checkIn} disabled={status === 'locating' || !gatesOpen}>
        {status === 'locating' ? t('checkin.locating') : t('checkin.button')}
      </button>
      {!gatesOpen ? (
        <p className="checkin-msg warn">{t('tk.checkInLocked')}</p>
      ) : message ? (
        <p className={status === 'checkin.tooFar' || status === 'checkin.offline' ? 'checkin-msg warn' : 'checkin-msg'}>{message}</p>
      ) : (
        <p className="join-note">{t('checkin.hint')}</p>
      )}
    </div>
  )
}
