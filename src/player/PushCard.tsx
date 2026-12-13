import { useEffect, useState } from 'react'
import { useI18n } from '../i18n'
import { getPushState, refreshPushSubscription, turnOnPush, type PushState } from './push'

/** Lets a phone turn on "a leg has started" notifications, or explains how to on iPhone. */
export default function PushCard() {
  const { t, lang } = useI18n()
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    getPushState().then((s) => {
      setState(s)
      if (s === 'on') refreshPushSubscription(lang)
    })
  }, [lang])

  if (!state || state === 'unsupported') return null

  if (state === 'on') return <p className="push-on">{t('push.on')}</p>

  if (state === 'denied') return <p className="join-note">{t('push.denied')}</p>

  if (state === 'needs-home-screen') {
    return (
      <div className="push-card">
        <strong>{t('push.homeScreenTitle')}</strong>
        <p>{t('push.homeScreenBody')}</p>
      </div>
    )
  }

  return (
    <div className="push-card">
      <strong>{t('push.offTitle')}</strong>
      {failed && <p className="join-error">{t('push.failed')}</p>}
      <button
        className="push-btn"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          setFailed(false)
          try {
            setState(await turnOnPush(lang))
          } catch {
            setFailed(true)
          }
          setBusy(false)
        }}
      >
        {busy ? t('push.turningOn') : t('push.turnOn')}
      </button>
    </div>
  )
}
