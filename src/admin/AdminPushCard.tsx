import { useEffect, useState } from 'react'
import { useI18n } from '../i18n'
import type { Key } from '../i18n/en'
import type { PushState } from '../player/push'
import {
  ADMIN_PUSH_TYPES,
  DEFAULT_PREFS,
  getAdminPush,
  setAdminPrefs,
  turnOffAdminPush,
  turnOnAdminPush,
  type AdminPrefs,
  type AdminPushType,
} from './adminPush'

/** Notifications to the game master's own phone or iPad, with a choice of what to be told about. */
export default function AdminPushCard() {
  const { t, lang } = useI18n()
  const [state, setState] = useState<PushState | null>(null)
  const [prefs, setPrefs] = useState<AdminPrefs>(DEFAULT_PREFS)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    getAdminPush()
      .then((r) => {
        setState(r.state)
        setPrefs(r.prefs)
      })
      .catch(() => setState('off'))
  }, [])

  if (!state || state === 'unsupported') return null

  async function turnOn() {
    setBusy(true)
    setError(null)
    try {
      const r = await turnOnAdminPush(lang)
      setState(r.state)
      setPrefs(r.prefs)
      if (r.state === 'on') setOpen(true)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }

  async function toggle(type: AdminPushType) {
    const next = { ...prefs, [type]: !prefs[type] }
    setPrefs(next)
    try {
      setPrefs(await setAdminPrefs(lang, { [type]: next[type] }))
    } catch (e) {
      setError((e as Error).message)
      setPrefs(prefs)
    }
  }

  async function turnOff() {
    setBusy(true)
    await turnOffAdminPush().catch(() => undefined)
    setState('off')
    setOpen(false)
    setBusy(false)
  }

  const summary = ADMIN_PUSH_TYPES.filter((k) => prefs[k]).map((k) => t(`gmp.short.${k}` as Key))

  return (
    <div className={`card gm-push${state === 'on' ? ' on' : ''}`}>
      <div className="gm-push-head">
        <div>
          <strong>{state === 'on' ? t('gmp.onTitle') : t('gmp.title')}</strong>
          <p className="muted small">
            {state === 'on'
              ? summary.length
                ? t('gmp.onSummary', { list: summary.join(', ') })
                : t('gmp.nothingChosen')
              : state === 'needs-home-screen'
                ? t('gmp.homeScreen')
                : state === 'denied'
                  ? t('gmp.denied')
                  : t('gmp.lead')}
          </p>
        </div>
        {state === 'off' && (
          <button className="btn primary small" disabled={busy} onClick={turnOn}>
            {busy ? t('push.turningOn') : t('gmp.turnOn')}
          </button>
        )}
        {state === 'on' && (
          <button className="btn secondary small" onClick={() => setOpen(!open)}>
            {open ? t('common.close') : t('gmp.choose')}
          </button>
        )}
      </div>
      {error && <p className="error small">{error}</p>}
      {state === 'on' && open && (
        <div className="gm-push-prefs">
          {ADMIN_PUSH_TYPES.map((k) => (
            <label key={k} className="check">
              <input type="checkbox" checked={prefs[k]} onChange={() => toggle(k)} />
              <span>
                <strong>{t(`gmp.type.${k}` as Key)}</strong>
                <span className="muted small"> – {t(`gmp.hint.${k}` as Key)}</span>
              </span>
            </label>
          ))}
          <button className="btn small link" disabled={busy} onClick={turnOff}>
            {t('gmp.turnOff')}
          </button>
        </div>
      )}
    </div>
  )
}
