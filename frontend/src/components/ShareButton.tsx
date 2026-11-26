import { Lock, Users } from 'lucide-react'
import type { Visibility } from '../workspace/twinClient'

/**
 * Private / shared state of a saved item, and the switch between them when allowed.
 * Without the right to change it, the same badge is shown as plain text.
 */
export function ShareButton({
  visibility,
  canShare,
  onChange,
  compact = false,
}: {
  visibility: Visibility
  canShare?: boolean
  onChange: (v: Visibility) => void
  compact?: boolean
}) {
  const shared = visibility === 'organization'
  const icon = shared ? <Users size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />
  const label = shared ? 'Geteilt' : 'Privat'
  if (!canShare)
    return (
      <span className={`share-badge${shared ? ' is-shared' : ''}`} title={shared ? 'Für die Organisation sichtbar' : 'Nur für dich sichtbar'}>
        {icon}
        {!compact && label}
      </span>
    )
  return (
    <button
      type="button"
      className={`btn btn--small share-badge share-badge--button${shared ? ' is-shared' : ''}`}
      onClick={() => onChange(shared ? 'private' : 'organization')}
      title={shared ? 'Geteilt. Klicken, um es privat zu machen' : 'Privat. Klicken, um es mit der Organisation zu teilen'}
    >
      {icon}
      {!compact && label}
    </button>
  )
}
