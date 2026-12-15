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

/** error is a code (no_game, wrong_pin, team_not_in_game, locked, signups_off, generic). */
type JoinResult = { ok: boolean; error?: string }

export function errorCode(message: string) {
  return /signup|sign.?up|anonymous/i.test(message) ? 'signups_off' : 'generic'
}

export async function joinTeam(code: string, teamId: string, pin: string): Promise<JoinResult> {
  try {
    await ensureSignedIn()
  } catch (e) {
    return { ok: false, error: errorCode((e as Error).message) }
  }
  const { data, error } = await supabase.rpc('join_team', { p_code: code, p_team_id: teamId, p_pin: pin })
  if (error) return { ok: false, error: errorCode(error.message) }
  return data as JoinResult
}

export async function joinSpectator(code: string): Promise<JoinResult> {
  try {
    await ensureSignedIn()
  } catch (e) {
    return { ok: false, error: errorCode((e as Error).message) }
  }
  const { data, error } = await supabase.rpc('join_spectator', { p_code: code })
  if (error) return { ok: false, error: errorCode(error.message) }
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

export type PlayerTask = {
  id: string
  kind: 'info' | 'answer' | 'quiz' | 'photo'
  timing: 'on_site' | 'side_quest' | 'gate' | 'bonus'
  scoring: 'correct' | 'fastest' | 'best'
  title: string
  body: string | null
  max_points: number
  time_limit_sec: number | null
  required?: boolean
  question_count: number | null
  opened_at: string | null
  submitted_at: string | null
  deadline: string | null
  answer: string | null
  has_photo: boolean
  correct: boolean | null
  quiz_correct: number | null
  score: number | null
  gate_passed: boolean
  closed: boolean
}

export type TeamView = {
  server_now: string
  role: 'team' | 'spectator'
  play: {
    id: string
    name: string
    status: 'setup' | 'live' | 'finished'
    show_leaderboard: boolean
    revealed: boolean
    scoring_mode: 'placement' | 'time'
  }
  team: { id: string; name: string; color: string }
  leg_count: number
  bonus_tasks: PlayerTask[]
  leg: null | {
    team_leg_id: string
    number: number
    name: string
    started_at: string
    checked_in_at: string | null
    placement: number | null
    finished_at: string | null
    total_clues: number
    revealed_count: number
    next_clue_at: string | null
    deadline_at: string | null
    social: boolean
    auto_next: boolean
    required_left: number | null
    completed_at: string | null
    next_leg_at: string | null
    timed_out: boolean
    destination: null | { name: string | null; address: string | null; lat: number | null; lng: number | null }
    clues: { n: number; text: string; image: string | null }[]
    task: null | { title: string | null; body: string | null; image: string | null; bonus: number }
    tasks: PlayerTask[]
    gates_open: boolean
  }
}

export async function getTeamView(followTeamId: string | null): Promise<TeamView | null> {
  const { data, error } = await supabase.rpc('get_team_view', { p_follow_team_id: followTeamId })
  if (error) throw error
  return data as TeamView | null
}
