// Sends push notifications to the phones in a play: a leg has started, a message, or the final results.
// Called by the admin view (game master only), or by the database's minute job for
// leg-time warnings (kinds 'warning' and 'timeout'), automatic leg starts (kind 'auto_leg')
// and game-master notices (kind 'admin'),
// which proves itself with a shared secret.
import webpush from 'npm:web-push@3.6.7'
import { createClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const MESSAGES: Record<string, (n: number) => { title: string; body: string }> = {
  sv: (n) => ({ title: `Etapp ${n} har startat!`, body: 'Öppna appen för första ledtråden.' }),
  en: (n) => ({ title: `Leg ${n} has started!`, body: 'Open the app for the first clue.' }),
}

const MESSAGE_TITLE: Record<string, string> = {
  sv: 'Meddelande från spelledaren',
  en: 'Message from the game master',
}

const WARNING: Record<string, (n: number) => { title: string; body: string }> = {
  sv: (n) => ({ title: `10 minuter kvar på etapp ${n}`, body: 'Hinner ni inte fram visas målet när tiden är ute.' }),
  en: (n) => ({ title: `10 minutes left on leg ${n}`, body: "If you don't make it, the destination is shown when time is up." }),
}

const TIMEOUT: Record<string, (n: number) => { title: string; body: string }> = {
  sv: (n) => ({ title: `Tiden är ute på etapp ${n}`, body: 'Målet visas nu i appen – ta er dit direkt.' }),
  en: (n) => ({ title: `Time is up on leg ${n}`, body: 'The destination is now in the app – head straight there.' }),
}

type AdminData = {
  team?: string; task?: string; bonus?: boolean; leg_number?: number; leg?: string
  placement?: number; in?: number; total?: number; last?: boolean
}
const legLabel = (d: AdminData, sv: boolean) =>
  d.bonus ? (sv ? 'Bonusuppdrag' : 'Bonus task') : d.leg_number ? `${sv ? 'Etapp' : 'Leg'} ${d.leg_number}` : ''

// Notifications for the game master. Each returns title, body and which part of the play page to open.
const ADMIN: Record<string, (d: AdminData, sv: boolean) => { title: string; body: string; anchor: string }> = {
  review: (d, sv) => ({
    title: sv ? `Nytt foto att granska – ${d.team}` : `New photo to review – ${d.team}`,
    body: [d.task, legLabel(d, sv)].filter(Boolean).join(' · '),
    anchor: 'review',
  }),
  photo: (d, sv) => ({
    title: sv ? `${d.team} skickade ett foto` : `${d.team} sent a photo`,
    body: [d.task, legLabel(d, sv)].filter(Boolean).join(' · '),
    anchor: 'review',
  }),
  gate: (d, sv) => ({
    title: sv ? `${d.team} väntar på att släppas igenom` : `${d.team} is waiting to be let through`,
    body: sv ? `${d.task} – granska fotot så de kan checka in.` : `${d.task} – check the photo so they can check in.`,
    anchor: 'review',
  }),
  checkin: (d, sv) => ({
    title: sv ? `${d.team} har checkat in` : `${d.team} checked in`,
    body: sv
      ? `Etapp ${d.leg_number}: ${d.leg ?? ''} · plats ${d.placement ?? '–'} · ${d.in} av ${d.total} lag framme`
      : `Leg ${d.leg_number}: ${d.leg ?? ''} · place ${d.placement ?? '–'} · ${d.in} of ${d.total} teams in`,
    anchor: 'live',
  }),
  all_in: (d, sv) => ({
    title: sv ? 'Alla lag har checkat in' : 'All teams have checked in',
    body: d.last
      ? sv ? `Sista etappen (${d.leg ?? ''}) är klar. Dags för slutresultatet?` : `The last leg (${d.leg ?? ''}) is done. Time for the final results?`
      : sv ? `Etapp ${d.leg_number}: ${d.leg ?? ''}. Dags att starta nästa etapp?` : `Leg ${d.leg_number}: ${d.leg ?? ''}. Time to start the next leg?`,
    anchor: 'live',
  }),
  timeout: (d, sv) => ({
    title: sv ? `Tiden är ute för ${d.team}` : `Time is up for ${d.team}`,
    body: sv ? `Etapp ${d.leg_number}: målet visas nu för laget.` : `Leg ${d.leg_number}: the team now sees the destination.`,
    anchor: 'live',
  }),
}

async function notifyAdmins(db: ReturnType<typeof createClient>, type: string, playId: string, data: AdminData) {
  const make = ADMIN[type]
  if (!make) return json({ error: 'Unknown type' }, 400)
  const { data: admins } = await db.from('admins').select('user_id')
  const adminIds = (admins ?? []).map((a: { user_id: string }) => a.user_id)
  const { data: subs, error } = await db
    .from('admin_push_subscriptions')
    .select('id, endpoint, p256dh, auth, lang, prefs, user_id')
    .in('user_id', adminIds.length ? adminIds : ['00000000-0000-0000-0000-000000000000'])
  if (error) return json({ error: error.message }, 500)
  const defaults: Record<string, boolean> = { review: true, gate: true, all_in: true, timeout: true, checkin: false, photo: false }
  const wanted = (subs ?? []).filter((s: { prefs: Record<string, boolean> }) => ({ ...defaults, ...(s.prefs ?? {}) })[type])

  let sent = 0
  const gone: string[] = []
  await Promise.allSettled(
    wanted.map(async (s: { id: string; endpoint: string; p256dh: string; auth: string; lang: string }) => {
      const sv = s.lang !== 'en'
      const msg = make(data ?? {}, sv)
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({
            title: msg.title,
            body: msg.body,
            url: `/admin/plays/${playId}#${msg.anchor}`,
            tag: `gm-${type}-${Date.now()}`,
          }),
          { TTL: 1800, urgency: 'high' },
        )
        sent++
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode
        if (status === 404 || status === 410) gone.push(s.id)
        else console.error('admin push failed', status, (e as Error).message)
      }
    }),
  )
  if (gone.length) await db.from('admin_push_subscriptions').delete().in('id', gone)
  return json({ sent, removed: gone.length })
}

const FINAL: Record<string, { title: string; body: string }> = {
  sv: { title: 'Slutresultatet är här!', body: 'Öppna appen och se vem som vann.' },
  en: { title: 'The final results are in!', body: 'Open the app to see who won.' },
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })

  const url = Deno.env.get('SUPABASE_URL')!
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

  const db = createClient(url, serviceKey)
  const { data: settings, error: settingsError } = await db.rpc('get_push_settings')
  if (settingsError || !settings?.vapid_private) return json({ error: 'Push keys are not configured' }, 500)

  const { play_id, team_id, leg_number, kind = 'leg', text, type, data } = await req.json()
  const timerKind = kind === 'warning' || kind === 'timeout' || kind === 'admin' || kind === 'auto_leg'

  // Leg-time warnings come from the database job; everything else from the game master.
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret) {
    if (!timerKind || !settings.cron_secret || cronSecret !== settings.cron_secret) return json({ error: 'Forbidden' }, 403)
  } else {
    if (timerKind) return json({ error: 'Forbidden' }, 403)
    const asCaller = createClient(url, anonKey, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    })
    const { data: isAdmin, error: adminError } = await asCaller.rpc('is_admin')
    if (adminError || !isAdmin) return json({ error: 'Only the game master can send notifications' }, 403)
  }

  if (kind === 'admin') {
    webpush.setVapidDetails(settings.vapid_subject, settings.vapid_public, settings.vapid_private)
    return await notifyAdmins(db, String(type), String(play_id), data as AdminData)
  }

  if (!play_id || ((kind === 'leg' || timerKind) && !leg_number) || (kind === 'message' && !text) || (timerKind && !team_id)) {
    return json({ error: 'play_id plus leg_number (leg) or text (message) are required' }, 400)
  }
  webpush.setVapidDetails(settings.vapid_subject, settings.vapid_public, settings.vapid_private)

  let query = db.from('push_subscriptions').select('id, endpoint, p256dh, auth, lang').eq('play_id', play_id)
  if (team_id) query = query.eq('team_id', team_id)
  const { data: subs, error: subsError } = await query
  if (subsError) return json({ error: subsError.message }, 500)

  let sent = 0
  let failed = 0
  const gone: string[] = []

  await Promise.allSettled(
    (subs ?? []).map(async (s) => {
      const msg =
        kind === 'final'
          ? (FINAL[s.lang] ?? FINAL.sv)
          : kind === 'message'
            ? { title: MESSAGE_TITLE[s.lang] ?? MESSAGE_TITLE.sv, body: String(text).slice(0, 240) }
            : kind === 'warning'
              ? (WARNING[s.lang] ?? WARNING.sv)(leg_number)
              : kind === 'timeout'
                ? (TIMEOUT[s.lang] ?? TIMEOUT.sv)(leg_number)
                : (MESSAGES[s.lang] ?? MESSAGES.sv)(leg_number)
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ ...msg, url: '/play' }),
          { TTL: 600, urgency: 'high' },
        )
        sent++
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode
        if (status === 404 || status === 410) gone.push(s.id)
        else {
          failed++
          console.error('push failed', status, (e as Error).message)
        }
      }
    }),
  )

  // Subscriptions the browser has thrown away are removed.
  if (gone.length) await db.from('push_subscriptions').delete().in('id', gone)

  return json({ sent, failed, removed: gone.length })
})
