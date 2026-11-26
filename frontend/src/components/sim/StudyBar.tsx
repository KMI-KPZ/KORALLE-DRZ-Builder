import { PackageCheck, Save, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Release } from '../../registry/registryClient'
import { useProfiles } from '../../registry/useProfiles'
import { useRegistryStore } from '../../registry/useRegistryStore'
import { applyProfile, followsProfile } from '../../sim/configParts'
import { canPublish, useWorkspaceStore } from '../../workspace/useWorkspaceStore'
import { currentConfig, fingerprint, useStudyStore } from '../../sim/useStudyStore'
import { useResilienceStore } from '../../sim/useResilienceStore'
import { useSimStore } from '../../sim/useSimStore'
import { useSharingAvailable } from '../../sim/sharing'
import { useApiOrgId } from '../../workspace/useWorkspaceStore'
import { ShareButton } from '../ShareButton'

/** Takes over the rules of a released evaluation profile, so results compare across models. */
function ProfilePicker({ profiles }: { profiles: Release[] }) {
  if (profiles.length === 0) return null
  const followed = profiles.find((p) => followsProfile(p.payload))
  return (
    <label className="study-bar__row study-bar__profile">
      <span className="field__label">Bewertung</span>
      <select
        className="select"
        aria-label="Bewertungsprofil"
        value={followed?.id ?? ''}
        onChange={(e) => {
          const p = profiles.find((x) => x.id === e.target.value)
          if (p) applyProfile(p.payload)
        }}
      >
        {!followed && <option value="">Eigene Einstellungen</option>}
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.seriesName} R{p.number}
            {p.active ? ' · im DRZ' : ''}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Releases the parts of the saved study: its scenarios for this model and its evaluation rules as a profile. */
function ReleaseForm({ orgId, studyId, profiles, onDone }: { orgId: string; studyId: string; profiles: Release[]; onDone: () => void }) {
  const twin = useWorkspaceStore((s) => s.twin)
  const shared = twin?.visibility === 'organization'
  const [scenarios, setScenarios] = useState(shared)
  const [withProfile, setWithProfile] = useState(true)
  const [profile, setProfile] = useState(() => profiles.find((p) => followsProfile(p.payload))?.seriesName ?? profiles.find((p) => p.active)?.seriesName ?? 'Standard')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    const ok = await useRegistryStore.getState().releaseStudy(orgId, studyId, { scenarios, profile: withProfile ? profile.trim() || 'Standard' : null, note })
    setBusy(false)
    if (ok) onDone()
  }
  return (
    <form
      className="study-bar__release"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <label className="check-row" title={shared ? undefined : 'Erst das Modell teilen'}>
        <input type="checkbox" checked={scenarios} disabled={!shared} onChange={(e) => setScenarios(e.target.checked)} />
        Szenarien für {twin?.name ?? 'dieses Modell'}
        {!shared && <span className="note"> (Modell erst teilen)</span>}
      </label>
      <div className="study-bar__row">
        <label className="check-row">
          <input type="checkbox" checked={withProfile} onChange={(e) => setWithProfile(e.target.checked)} />
          Bewertungsprofil
        </label>
        <input className="input" list="profile-names" value={profile} onChange={(e) => setProfile(e.target.value)} disabled={!withProfile} aria-label="Name des Profils" />
        <datalist id="profile-names">
          {profiles.map((p) => (
            <option key={p.series} value={p.seriesName} />
          ))}
        </datalist>
      </div>
      <input className="input" placeholder="Notiz (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Notiz" />
      <div className="study-bar__row">
        <button type="submit" className="btn btn--small btn--primary" disabled={busy || (!scenarios && !withProfile)}>
          <PackageCheck size={13} aria-hidden="true" />
          Freigeben
        </button>
        <button type="button" className="btn btn--small" onClick={onDone}>
          Abbrechen
        </button>
      </div>
    </form>
  )
}

/** Load and save the scenarios and settings as a study; share it with the organization. */
export function StudyBar() {
  const orgId = useApiOrgId()
  const available = useSharingAvailable()
  const { studies, currentId, savedFingerprint, busy, error } = useStudyStore()
  const { open, saveAs, save, share, remove, detach } = useStudyStore.getState()
  // Re-render on changes of the configuration, to show unsaved changes.
  useSimStore((s) => s.config)
  useResilienceStore((s) => s.config)
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [releasing, setReleasing] = useState(false)
  const manager = useWorkspaceStore((s) => canPublish(s.org))
  const profiles = useProfiles(orgId, available)
  if (!available) return null

  const current = studies.find((s) => s.id === currentId)
  const changed = current !== undefined && savedFingerprint !== fingerprint(currentConfig())

  const submit = async () => {
    await saveAs(orgId, name)
    setNaming(false)
    setName('')
  }

  return (
    <div className="study-bar">
      <div className="study-bar__row">
        <select
          className="select"
          aria-label="Studie"
          value={currentId ?? ''}
          onChange={(e) => (e.target.value ? void open(orgId, e.target.value) : detach())}
          disabled={busy}
        >
          <option value="">Nicht gespeichert</option>
          {studies.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.visibility === 'organization' ? ' · geteilt' : ''}
              {!s.mine && s.owner ? ` · ${s.owner}` : ''}
            </option>
          ))}
        </select>
        {current?.canEdit && (
          <button type="button" className="btn btn--small" disabled={busy || !changed} onClick={() => void save(orgId)} title={changed ? 'Änderungen speichern' : 'Keine Änderungen'}>
            <Save size={13} aria-hidden="true" />
            Speichern
          </button>
        )}
        <button type="button" className="btn btn--small" disabled={busy} onClick={() => setNaming(!naming)}>
          {current ? 'Speichern unter' : 'Als Studie speichern'}
        </button>
        {current && (
          <ShareButton visibility={current.visibility ?? 'private'} canShare={current.canShare} onChange={(v) => void share(orgId, current.id, v)} compact />
        )}
        {current && manager && (
          <button
            type="button"
            className="btn btn--icon btn--small btn--ghost"
            title={changed ? 'Erst speichern, dann freigeben' : 'In der Registry freigeben'}
            aria-label="Freigeben"
            aria-expanded={releasing}
            disabled={changed}
            onClick={() => setReleasing(!releasing)}
          >
            <PackageCheck size={13} />
          </button>
        )}
        {current?.canDelete &&
          (confirm ? (
            <button
              type="button"
              className="btn btn--small btn--danger"
              onClick={() => {
                void remove(orgId, current.id)
                setConfirm(false)
              }}
            >
              Löschen
            </button>
          ) : (
            <button type="button" className="btn btn--icon btn--small btn--ghost btn--danger" title="Studie löschen" aria-label="Studie löschen" onClick={() => setConfirm(true)}>
              <Trash2 size={13} />
            </button>
          ))}
      </div>
      {naming && (
        <form
          className="study-bar__row"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <input className="input" placeholder="Name der Studie" value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Name der Studie" />
          <button type="submit" className="btn btn--small btn--primary" disabled={!name.trim() || busy}>
            Speichern
          </button>
        </form>
      )}
      {releasing && current && !changed && <ReleaseForm orgId={orgId} studyId={current.id} profiles={profiles} onDone={() => setReleasing(false)} />}
      <ProfilePicker profiles={profiles} />
      {changed && <span className="note">Ungespeicherte Änderungen</span>}
      {error && <span className="note logic-error">{error}</span>}
    </div>
  )
}
