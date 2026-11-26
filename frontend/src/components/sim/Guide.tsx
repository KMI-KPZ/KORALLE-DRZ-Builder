import { Database } from 'lucide-react'
import { useSim } from '../../sim/simContext'
import { editStationValues } from './editValues'

/** How many stations run on values from the model instead of estimates; hidden when all are real. */
export function Guide() {
  const { build } = useSim()
  const total = build.steps.length
  if (total === 0) return null
  const real = total - build.missingCount
  if (real === total) return null
  return (
    <div className="guide guide--data">
      <Database size={14} aria-hidden="true" />
      <div className="guide__body guide__body--stack">
        <span>
          Datenbasis: <strong>{real} von {total}</strong> Stationen mit Modellwerten
        </span>
        <span className="sim-util__track guide__meter" aria-hidden="true">
          <span className="sim-util__fill" data-level={real === 0 ? 'high' : 'mid'} style={{ width: `${(real / total) * 100}%` }} />
        </span>
      </div>
      <button type="button" className="btn btn--small" onClick={editStationValues}>
        Bearbeiten
      </button>
    </div>
  )
}
