import { supabase } from '../lib/supabase'
import { scriptFromDb, type Script, type Task } from './types'

export async function loadScript(id: string): Promise<Script> {
  const { data, error } = await supabase
    .from('scripts')
    .select('*, script_tasks(*), script_legs(*, script_clues(*), script_tasks(*))')
    .eq('id', id)
    .single()
  if (error) throw error
  return scriptFromDb(data)
}

const cleanTask = (t: Task): Task => ({
  ...t,
  config:
    t.kind === 'answer'
      ? { accepted: (t.config.accepted ?? []).map((a) => a.trim()).filter(Boolean) }
      : t.kind === 'quiz'
        ? { questions: t.config.questions ?? [] }
        : {},
})

export async function saveScript(s: Script): Promise<void> {
  const payload = {
    id: s.id,
    name: s.name,
    city: s.city,
    clue_interval_sec: s.clue_interval_sec,
    max_leg_minutes: s.max_leg_minutes,
    auto_advance: s.auto_advance,
    auto_advance_delay_sec: s.auto_advance_delay_sec,
    scoring_mode: s.scoring_mode,
    placement_points: s.placement_points,
    legs: s.legs.map((l) => ({
      ...l,
      clues: l.clues.filter((c) => c.text.trim() !== '' || c.image),
      tasks: l.tasks.map(cleanTask),
    })),
    bonus_tasks: s.bonus_tasks.map(cleanTask),
  }
  const { error } = await supabase.rpc('save_script', { p: payload })
  if (error) throw error
}
