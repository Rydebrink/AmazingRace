export type Clue = {
  id: string
  text: string
  image: string | null
}

export type TaskKind = 'info' | 'answer' | 'quiz' | 'photo'
export type TaskTiming = 'on_site' | 'side_quest' | 'gate' | 'bonus'
export type TaskScoring = 'correct' | 'fastest' | 'best'
export type QuizQuestion = { text: string; options: string[]; correct: number }

export type Task = {
  id: string
  kind: TaskKind
  timing: TaskTiming
  scoring: TaskScoring
  title: string
  body: string
  max_points: number
  time_limit_sec: number | null
  /** On-site answer/quiz/photo: must be submitted before the next leg starts automatically. */
  required: boolean
  config: { accepted?: string[]; questions?: QuizQuestion[] }
}

export type Leg = {
  id: string
  name: string
  is_social_stop: boolean
  location_name: string
  address: string
  lat: number | null
  lng: number | null
  radius_m: number
  clue_interval_sec: number | null
  max_minutes: number | null
  task_title: string
  task_body: string
  task_image: string | null
  task_bonus_points: number
  clues: Clue[]
  tasks: Task[]
}

export type ScoringMode = 'placement' | 'time'

export type Script = {
  id: string
  name: string
  city: string
  clue_interval_sec: number
  max_leg_minutes: number | null
  auto_advance: boolean
  auto_advance_delay_sec: number
  scoring_mode: ScoringMode
  placement_points: number[]
  legs: Leg[]
  bonus_tasks: Task[]
}

export const newClue = (text = ''): Clue => ({ id: crypto.randomUUID(), text, image: null })

export const newLeg = (): Leg => ({
  id: crypto.randomUUID(),
  name: '',
  is_social_stop: false,
  location_name: '',
  address: '',
  lat: null,
  lng: null,
  radius_m: 75,
  clue_interval_sec: null,
  max_minutes: null,
  task_title: '',
  task_body: '',
  task_image: null,
  task_bonus_points: 0,
  clues: [newClue()],
  tasks: [],
})

/** Sensible defaults per kind: quizzes and answers are graded by the app, photos and info by the game master. */
export const newTask = (kind: TaskKind): Task => ({
  id: crypto.randomUUID(),
  kind,
  timing: 'on_site',
  scoring: kind === 'quiz' || kind === 'answer' ? 'correct' : 'best',
  title: '',
  body: '',
  max_points: 3,
  time_limit_sec: kind === 'quiz' ? 30 : null,
  required: kind !== 'info',
  config:
    kind === 'quiz'
      ? { questions: [{ text: '', options: ['', ''], correct: 0 }] }
      : kind === 'answer'
        ? { accepted: [] }
        : {},
})

export const newScript = (): Script => ({
  id: crypto.randomUUID(),
  name: 'New script',
  city: '',
  clue_interval_sec: 300,
  max_leg_minutes: null,
  auto_advance: true,
  auto_advance_delay_sec: 300,
  scoring_mode: 'placement',
  placement_points: [4, 3, 2, 1],
  legs: [],
  bonus_tasks: [],
})

/* eslint-disable @typescript-eslint/no-explicit-any */
const taskFromDb = (t: any): Task => ({
  id: t.id,
  kind: t.kind,
  timing: t.timing,
  scoring: t.scoring,
  title: t.title ?? '',
  body: t.body ?? '',
  max_points: t.max_points ?? 0,
  time_limit_sec: t.time_limit_sec,
  required: t.required ?? true,
  config: t.config ?? {},
})

export function scriptFromDb(row: any): Script {
  const legs = [...(row.script_legs ?? [])].sort((a: any, b: any) => a.position - b.position)
  return {
    id: row.id,
    name: row.name ?? '',
    city: row.city ?? '',
    clue_interval_sec: row.clue_interval_sec ?? 300,
    max_leg_minutes: row.max_leg_minutes ?? null,
    auto_advance: row.auto_advance ?? true,
    auto_advance_delay_sec: row.auto_advance_delay_sec ?? 300,
    scoring_mode: row.scoring_mode ?? 'placement',
    placement_points: row.placement_points ?? [4, 3, 2, 1],
    legs: legs.map((l: any) => ({
      id: l.id,
      name: l.name ?? '',
      is_social_stop: !!l.is_social_stop,
      location_name: l.location_name ?? '',
      address: l.address ?? '',
      lat: l.lat,
      lng: l.lng,
      radius_m: l.radius_m ?? 75,
      clue_interval_sec: l.clue_interval_sec,
      max_minutes: l.max_minutes ?? null,
      task_title: l.task_title ?? '',
      task_body: l.task_body ?? '',
      task_image: l.task_image,
      task_bonus_points: l.task_bonus_points ?? 0,
      clues: [...(l.script_clues ?? [])]
        .sort((a: any, b: any) => a.position - b.position)
        .map((c: any) => ({ id: c.id, text: c.text ?? '', image: c.image })),
      tasks: [...(l.script_tasks ?? [])]
        .sort((a: any, b: any) => a.position - b.position)
        .map(taskFromDb),
    })),
    bonus_tasks: [...(row.script_tasks ?? [])].sort((a: any, b: any) => a.position - b.position).map(taskFromDb),
  }
}

/** A copy with fresh ids, for duplicating a script or a leg. */
export function cloneScript(s: Script, name: string): Script {
  return {
    ...s,
    id: crypto.randomUUID(),
    name,
    legs: s.legs.map(cloneLeg),
    bonus_tasks: s.bonus_tasks.map((t) => ({ ...t, id: crypto.randomUUID() })),
  }
}

export function cloneLeg(l: Leg): Leg {
  return {
    ...l,
    id: crypto.randomUUID(),
    clues: l.clues.map((c) => ({ ...c, id: crypto.randomUUID() })),
    tasks: l.tasks.map((t) => ({ ...t, id: crypto.randomUUID() })),
  }
}
