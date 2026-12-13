import { supabase } from '../lib/supabase'

export type FoundPlay = {
  id: string
  name: string
  status: 'setup' | 'live' | 'finished'
  teams: { id: string; name: string; color: string }[]
}

export type MyDevice = {
  play_id: string
  role: 'team' | 'spectator'
  team_id: string | null
  plays: { name: string; status: 'setup' | 'live' | 'finished'; game_code: string } | null
  teams: { name: string; color: string } | null
}

/** Phones play without accounts: sign in anonymously the first time. */
export async function ensureSignedIn() {
  const { data } = await supabase.auth.getSession()
  if (data.session) return data.session
  const { data: signed, error } = await supabase.auth.signInAnonymously()
  if (error) throw error
  return signed.session
}

/** The play this phone has joined, if any (most recent, not finished). */
export async function getMyDevice(): Promise<MyDevice | null> {
  const { data: s } = await supabase.auth.getSession()
  if (!s.session) return null
  const { data } = await supabase
    .from('team_devices')
    .select('play_id, role, team_id, created_at, plays(name, status, game_code), teams(name, color)')
    .eq('user_id', s.session.user.id)
    .order('created_at', { ascending: false })
  const rows = (data ?? []) as unknown as MyDevice[]
  return rows.find((r) => r.plays && r.plays.status !== 'finished') ?? null
}

export async function findPlay(code: string): Promise<FoundPlay | null> {
  await ensureSignedIn()
  const { data, error } = await supabase.rpc('find_play', { p_code: code })
  if (error) throw error
  return (data as FoundPlay) ?? null
}

type JoinResult = { ok: boolean; error?: string }

export async function joinTeam(code: string, teamId: string, pin: string): Promise<JoinResult> {
  await ensureSignedIn()
  const { data, error } = await supabase.rpc('join_team', { p_code: code, p_team_id: teamId, p_pin: pin })
  if (error) return { ok: false, error: error.message }
  return data as JoinResult
}

export async function joinSpectator(code: string): Promise<JoinResult> {
  await ensureSignedIn()
  const { data, error } = await supabase.rpc('join_spectator', { p_code: code })
  if (error) return { ok: false, error: error.message }
  return data as JoinResult
}

export async function leavePlay(playId: string) {
  await supabase.rpc('leave_play', { p_play_id: playId })
}

const FOLLOW_KEY = 'raceday.follow'
export const getFollowedTeam = () => {
  try {
    return localStorage.getItem(FOLLOW_KEY)
  } catch {
    return null
  }
}
export const setFollowedTeam = (id: string) => {
  try {
    localStorage.setItem(FOLLOW_KEY, id)
  } catch {
    /* ignore */
  }
}
