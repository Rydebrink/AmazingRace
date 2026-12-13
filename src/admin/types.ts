export type Clue = {
  id: string
  text: string
  image: string | null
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
  task_title: string
  task_body: string
  task_image: string | null
  task_bonus_points: number
  clues: Clue[]
}

export type ScoringMode = 'placement' | 'time'

export type Script = {
  id: string
  name: string
  city: string
  clue_interval_sec: number
  scoring_mode: ScoringMode
  placement_points: number[]
  legs: Leg[]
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
  task_title: '',
  task_body: '',
  task_image: null,
  task_bonus_points: 0,
  clues: [newClue()],
})

export const newScript = (): Script => ({
  id: crypto.randomUUID(),
  name: 'New script',
  city: '',
  clue_interval_sec: 300,
  scoring_mode: 'placement',
  placement_points: [4, 3, 2, 1],
  legs: [],
})

/* eslint-disable @typescript-eslint/no-explicit-any */
export function scriptFromDb(row: any): Script {
  const legs = [...(row.script_legs ?? [])].sort((a: any, b: any) => a.position - b.position)
  return {
    id: row.id,
    name: row.name ?? '',
    city: row.city ?? '',
    clue_interval_sec: row.clue_interval_sec ?? 300,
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
      task_title: l.task_title ?? '',
      task_body: l.task_body ?? '',
      task_image: l.task_image,
      task_bonus_points: l.task_bonus_points ?? 0,
      clues: [...(l.script_clues ?? [])]
        .sort((a: any, b: any) => a.position - b.position)
        .map((c: any) => ({ id: c.id, text: c.text ?? '', image: c.image })),
    })),
  }
}

/** A copy with fresh ids, for duplicating a script or a leg. */
export function cloneScript(s: Script, name: string): Script {
  return { ...s, id: crypto.randomUUID(), name, legs: s.legs.map(cloneLeg) }
}

export function cloneLeg(l: Leg): Leg {
  return { ...l, id: crypto.randomUUID(), clues: l.clues.map((c) => ({ ...c, id: crypto.randomUUID() })) }
}
