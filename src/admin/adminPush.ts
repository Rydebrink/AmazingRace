import { supabase } from '../lib/supabase'
import { getPushState, keyToBytes, registerServiceWorker, type PushState } from '../player/push'

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined

/** What the game master can be notified about. */
export const ADMIN_PUSH_TYPES = ['review', 'gate', 'all_in', 'timeout', 'checkin', 'photo'] as const
export type AdminPushType = (typeof ADMIN_PUSH_TYPES)[number]
export type AdminPrefs = Record<AdminPushType, boolean>

export const DEFAULT_PREFS: AdminPrefs = { review: true, gate: true, all_in: true, timeout: true, checkin: false, photo: false }

async function currentSubscription() {
  if (!('serviceWorker' in navigator)) return null
  const reg = await navigator.serviceWorker.getRegistration()
  return (await reg?.pushManager.getSubscription()) ?? null
}

/** Is this device set up for game-master notifications, and with which choices? */
export async function getAdminPush(): Promise<{ state: PushState; prefs: AdminPrefs }> {
  const state = await getPushState()
  if (state !== 'on') return { state, prefs: DEFAULT_PREFS }
  const sub = await currentSubscription()
  if (!sub) return { state: 'off', prefs: DEFAULT_PREFS }
  const { data } = await supabase.from('admin_push_subscriptions').select('prefs').eq('endpoint', sub.endpoint).maybeSingle()
  if (!data) return { state: 'off', prefs: DEFAULT_PREFS }
  return { state: 'on', prefs: { ...DEFAULT_PREFS, ...(data.prefs as Partial<AdminPrefs>) } }
}

async function save(sub: PushSubscription, lang: string, prefs: Partial<AdminPrefs> | null): Promise<AdminPrefs> {
  const json = sub.toJSON()
  const { data, error } = await supabase.rpc('save_admin_push_subscription', {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
    p_lang: lang,
    p_prefs: prefs,
  })
  if (error) throw error
  return { ...DEFAULT_PREFS, ...(data as Partial<AdminPrefs>) }
}

/** Ask for permission on this device and register it for game-master notifications. */
export async function turnOnAdminPush(lang: string): Promise<{ state: PushState; prefs: AdminPrefs }> {
  if (!VAPID_PUBLIC_KEY) return { state: 'unsupported', prefs: DEFAULT_PREFS }
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return { state: permission === 'denied' ? 'denied' : 'off', prefs: DEFAULT_PREFS }
  const reg = (await navigator.serviceWorker.getRegistration()) ?? (await registerServiceWorker())
  if (!reg) return { state: 'unsupported', prefs: DEFAULT_PREFS }
  await navigator.serviceWorker.ready
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(VAPID_PUBLIC_KEY) }))
  return { state: 'on', prefs: await save(sub, lang, null) }
}

/** Change which events this device is told about. */
export async function setAdminPrefs(lang: string, prefs: Partial<AdminPrefs>): Promise<AdminPrefs> {
  const sub = await currentSubscription()
  if (!sub) throw new Error('Notifications are not on for this device')
  return save(sub, lang, prefs)
}

/** Stop game-master notifications on this device (the browser permission stays). */
export async function turnOffAdminPush(): Promise<void> {
  const sub = await currentSubscription()
  if (sub) await supabase.from('admin_push_subscriptions').delete().eq('endpoint', sub.endpoint)
}
