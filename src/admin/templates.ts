import { supabase } from '../lib/supabase'
import { cloneLeg, newLeg, newTask, type Leg, type Task } from './types'

/**
 * Templates are reusable legs and tasks. They are always copied into a script:
 * changing a template later never changes a script that already uses it.
 */
export type TemplateKind = 'leg' | 'task'

export type Template = {
  id: string
  kind: TemplateKind
  name: string
  data: Leg | Task
  created_at: string
  updated_at: string
}

export async function listTemplates(kind?: TemplateKind): Promise<Template[]> {
  let q = supabase.from('templates').select('*').order('updated_at', { ascending: false })
  if (kind) q = q.eq('kind', kind)
  const { data, error } = await q
  if (error) throw error
  return (data as Template[]) ?? []
}

export async function getTemplate(id: string): Promise<Template> {
  const { data, error } = await supabase.from('templates').select('*').eq('id', id).single()
  if (error) throw error
  return data as Template
}

export async function saveTemplate(t: { id?: string; kind: TemplateKind; name: string; data: Leg | Task }): Promise<string> {
  const row = { kind: t.kind, name: t.name.trim(), data: t.data, updated_at: new Date().toISOString() }
  if (t.id) {
    const { error } = await supabase.from('templates').update(row).eq('id', t.id)
    if (error) throw error
    return t.id
  }
  const { data, error } = await supabase.from('templates').insert(row).select('id').single()
  if (error) throw error
  return data.id as string
}

export async function deleteTemplate(id: string): Promise<void> {
  const { error } = await supabase.from('templates').delete().eq('id', id)
  if (error) throw error
}

/** A snapshot of a leg as it is now, ready to store as a template. */
export const legToTemplateData = (leg: Leg): Leg => cloneLeg(leg)

/** A snapshot of a task as it is now. Bonus tasks are stored as ordinary on-site tasks. */
export const taskToTemplateData = (task: Task): Task => ({
  ...structuredClone(task),
  id: crypto.randomUUID(),
  timing: task.timing === 'bonus' ? 'on_site' : task.timing,
})

/** A fresh copy of a leg template, with new ids, to put into a script. */
export function legFromTemplate(data: Leg): Leg {
  const base = newLeg()
  return cloneLeg({
    ...base,
    ...structuredClone(data),
    clues: data.clues?.length ? structuredClone(data.clues) : base.clues,
    tasks: (data.tasks ?? []).map((t) => taskFromTemplate(t, false)),
  })
}

/** A fresh copy of a task template. In the bonus list it becomes a bonus task. */
export function taskFromTemplate(data: Task, bonus: boolean): Task {
  const base = newTask(data.kind ?? 'info')
  const copy: Task = { ...base, ...structuredClone(data), id: crypto.randomUUID() }
  if (bonus) copy.timing = 'bonus'
  else if (copy.timing === 'bonus') copy.timing = 'on_site'
  return copy
}

/** Short description shown in lists and the picker. */
export function legSummary(leg: Leg) {
  return {
    location: leg.location_name || leg.address || '',
    clues: (leg.clues ?? []).filter((c) => c.text?.trim()).length,
    tasks: (leg.tasks ?? []).length,
    hasPin: leg.lat != null && leg.lng != null,
  }
}
