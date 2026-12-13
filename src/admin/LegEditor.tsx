import type { Clue, Leg } from './types'
import { newClue } from './types'
import LocationPicker from './LocationPicker'

type Props = {
  leg: Leg
  defaultIntervalSec: number
  fallbackCenter: [number, number]
  onChange: (leg: Leg) => void
}

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list
  const copy = [...list]
  const [item] = copy.splice(from, 1)
  copy.splice(to, 0, item)
  return copy
}

export default function LegEditor({ leg, defaultIntervalSec, fallbackCenter, onChange }: Props) {
  const set = <K extends keyof Leg>(key: K, value: Leg[K]) => onChange({ ...leg, [key]: value })
  const setClue = (i: number, c: Clue) => set('clues', leg.clues.map((x, j) => (j === i ? c : x)))

  return (
    <div className="leg-editor">
      <div className="grid-2">
        <label className="field">
          <span>Leg name</span>
          <input value={leg.name} placeholder="e.g. The pub quiz" onChange={(e) => set('name', e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={leg.is_social_stop} onChange={(e) => set('is_social_stop', e.target.checked)} />
          <span>Social stop (everyone meets up here)</span>
        </label>
      </div>

      <h3>Location</h3>
      <p className="muted small">Players never see the location name, address or pin. Only the clues.</p>
      <div className="grid-2">
        <label className="field">
          <span>Location name</span>
          <input
            value={leg.location_name}
            placeholder="e.g. Kvarnen"
            onChange={(e) => set('location_name', e.target.value)}
          />
        </label>
        <label className="field">
          <span>Check-in radius (meters)</span>
          <input
            type="number"
            min={10}
            max={1000}
            step={5}
            value={leg.radius_m}
            onChange={(e) => set('radius_m', Math.max(10, Number(e.target.value) || 75))}
          />
        </label>
      </div>
      <label className="field">
        <span>Address</span>
        <input value={leg.address} onChange={(e) => set('address', e.target.value)} />
      </label>
      <LocationPicker
        lat={leg.lat}
        lng={leg.lng}
        radius={leg.radius_m}
        fallback={fallbackCenter}
        onPick={(lat, lng, address) =>
          onChange({ ...leg, lat, lng, address: address && !leg.address ? address : leg.address })
        }
      />

      <h3>Clues</h3>
      <p className="muted small">
        Clue 1 shows when the leg starts. The next one appears every{' '}
        {Math.round((leg.clue_interval_sec ?? defaultIntervalSec) / 60)} minutes. Go from hard to easy.
      </p>
      <ol className="clue-list">
        {leg.clues.map((c, i) => (
          <li key={c.id} className="clue-row">
            <textarea
              rows={2}
              value={c.text}
              placeholder={i === 0 ? 'The hardest clue' : 'An easier clue'}
              onChange={(e) => setClue(i, { ...c, text: e.target.value })}
            />
            <div className="mini-actions">
              <button type="button" title="Move up" onClick={() => set('clues', move(leg.clues, i, i - 1))} disabled={i === 0}>
                ↑
              </button>
              <button
                type="button"
                title="Move down"
                onClick={() => set('clues', move(leg.clues, i, i + 1))}
                disabled={i === leg.clues.length - 1}
              >
                ↓
              </button>
              <button type="button" title="Remove clue" onClick={() => set('clues', leg.clues.filter((_, j) => j !== i))}>
                ✕
              </button>
            </div>
          </li>
        ))}
      </ol>
      <div className="inline-row">
        <button type="button" className="btn small secondary" onClick={() => set('clues', [...leg.clues, newClue()])}>
          Add clue
        </button>
        <label className="field inline">
          <span>Minutes between clues</span>
          <input
            type="number"
            min={1}
            max={120}
            placeholder={String(Math.round(defaultIntervalSec / 60))}
            value={leg.clue_interval_sec ? Math.round(leg.clue_interval_sec / 60) : ''}
            onChange={(e) => set('clue_interval_sec', e.target.value ? Math.max(1, Number(e.target.value)) * 60 : null)}
          />
        </label>
      </div>

      <h3>Task</h3>
      <p className="muted small">Shown to the team when they check in.</p>
      <div className="grid-2">
        <label className="field">
          <span>Task title</span>
          <input value={leg.task_title} placeholder="e.g. Pub quiz" onChange={(e) => set('task_title', e.target.value)} />
        </label>
        <label className="field">
          <span>Bonus points available</span>
          <input
            type="number"
            min={0}
            value={leg.task_bonus_points}
            onChange={(e) => set('task_bonus_points', Math.max(0, Number(e.target.value) || 0))}
          />
        </label>
      </div>
      <label className="field">
        <span>Instructions</span>
        <textarea
          rows={4}
          value={leg.task_body}
          placeholder="What the team has to do here"
          onChange={(e) => set('task_body', e.target.value)}
        />
      </label>
    </div>
  )
}
