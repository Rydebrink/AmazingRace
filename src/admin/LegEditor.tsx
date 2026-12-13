import type { Clue, Leg } from './types'
import { newClue } from './types'
import LocationPicker from './LocationPicker'
import { useI18n } from '../i18n'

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
  const { t } = useI18n()
  const set = <K extends keyof Leg>(key: K, value: Leg[K]) => onChange({ ...leg, [key]: value })
  const setClue = (i: number, c: Clue) => set('clues', leg.clues.map((x, j) => (j === i ? c : x)))

  return (
    <div className="leg-editor">
      <div className="grid-2">
        <label className="field">
          <span>{t('leg.name')}</span>
          <input value={leg.name} placeholder={t('leg.namePh')} onChange={(e) => set('name', e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={leg.is_social_stop} onChange={(e) => set('is_social_stop', e.target.checked)} />
          <span>{t('leg.social')}</span>
        </label>
      </div>

      <h3>{t('leg.location')}</h3>
      <p className="muted small">{t('leg.locationHint')}</p>
      <div className="grid-2">
        <label className="field">
          <span>{t('leg.locationName')}</span>
          <input
            value={leg.location_name}
            placeholder={t('leg.locationNamePh')}
            onChange={(e) => set('location_name', e.target.value)}
          />
        </label>
        <label className="field">
          <span>{t('leg.radius')}</span>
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
        <span>{t('leg.address')}</span>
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

      <h3>{t('leg.clues')}</h3>
      <p className="muted small">
        {t('leg.cluesHint', { min: Math.round((leg.clue_interval_sec ?? defaultIntervalSec) / 60) })}
      </p>
      <ol className="clue-list">
        {leg.clues.map((c, i) => (
          <li key={c.id} className="clue-row">
            <textarea
              rows={2}
              value={c.text}
              placeholder={i === 0 ? t('leg.cluePhFirst') : t('leg.cluePh')}
              onChange={(e) => setClue(i, { ...c, text: e.target.value })}
            />
            <div className="mini-actions">
              <button type="button" title={t('common.moveUp')} onClick={() => set('clues', move(leg.clues, i, i - 1))} disabled={i === 0}>
                ↑
              </button>
              <button
                type="button"
                title={t('common.moveDown')}
                onClick={() => set('clues', move(leg.clues, i, i + 1))}
                disabled={i === leg.clues.length - 1}
              >
                ↓
              </button>
              <button type="button" title={t('leg.removeClue')} onClick={() => set('clues', leg.clues.filter((_, j) => j !== i))}>
                ✕
              </button>
            </div>
          </li>
        ))}
      </ol>
      <div className="inline-row">
        <button type="button" className="btn small secondary" onClick={() => set('clues', [...leg.clues, newClue()])}>
          {t('leg.addClue')}
        </button>
        <label className="field inline">
          <span>{t('leg.interval')}</span>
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

      <h3>{t('leg.task')}</h3>
      <p className="muted small">{t('leg.taskHint')}</p>
      <div className="grid-2">
        <label className="field">
          <span>{t('leg.taskTitle')}</span>
          <input value={leg.task_title} placeholder={t('leg.taskTitlePh')} onChange={(e) => set('task_title', e.target.value)} />
        </label>
        <label className="field">
          <span>{t('leg.bonus')}</span>
          <input
            type="number"
            min={0}
            value={leg.task_bonus_points}
            onChange={(e) => set('task_bonus_points', Math.max(0, Number(e.target.value) || 0))}
          />
        </label>
      </div>
      <label className="field">
        <span>{t('leg.instructions')}</span>
        <textarea
          rows={4}
          value={leg.task_body}
          placeholder={t('leg.instructionsPh')}
          onChange={(e) => set('task_body', e.target.value)}
        />
      </label>
    </div>
  )
}
