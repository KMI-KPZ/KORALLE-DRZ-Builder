import { Copy, Plus, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { useDismiss } from '../useDismiss'
import { StudyBar } from './StudyBar'
import { SCENARIO_TEMPLATES, applyTemplate, type ScenarioTemplate } from '../../sim/actions'
import { useResilienceStore } from '../../sim/useResilienceStore'
import { useApiOrgId } from '../../workspace/useWorkspaceStore'
import { useShallow } from 'zustand/react/shallow'
import { useSim } from '../../sim/simContext'
import { CHANGE_LABELS, useSimStore, type ChangeDraft, type ChangeKind, type ScenarioDraft } from '../../sim/useSimStore'
import { useModelStore } from '../../store/useModelStore'
import { useViewPrefs } from '../../store/useViewPrefs'

export function NumberField({
  id,
  label,
  unit,
  value,
  min,
  max,
  step,
  onChange,
}: {
  id: string
  label: string
  unit?: string
  value: number | undefined
  min?: number
  max?: number
  step?: number
  onChange: (v: number | undefined) => void
}) {
  return (
    <label className="field" htmlFor={id}>
      <span className="field__label">
        <span>{label}</span>
        {unit && <span>{unit}</span>}
      </span>
      <input
        id={id}
        className="input"
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step ?? 'any'}
        value={value ?? ''}
        onChange={(e) => {
          const raw = e.target.value
          if (raw === '') return onChange(undefined)
          const n = Number(raw)
          if (Number.isFinite(n)) onChange(n)
        }}
      />
    </label>
  )
}

const ACCURACY = [
  { reps: 3, label: 'Schnell' },
  { reps: 10, label: 'Normal' },
  { reps: 30, label: 'Genau' },
]

export function SettingsSection() {
  const config = useSimStore((s) => s.config)
  const setConfig = useSimStore((s) => s.setConfig)
  const expert = useViewPrefs((s) => s.expert)
  const hours = (config.parts * config.interarrival) / 3600

  return (
    <section className="inspector__section" aria-labelledby="sim-settings-title">
      <h3 className="section-title" id="sim-settings-title">
        Einstellungen
      </h3>
      <div className="sim-grid">
        <NumberField
          id="sim-interarrival"
          label="Takt"
          unit="s"
          value={config.interarrival}
          min={1}
          onChange={(v) => setConfig({ interarrival: Math.max(0.001, v ?? 90) })}
        />
        <NumberField id="sim-parts" label="Teile" value={config.parts} min={1} step={1} onChange={(v) => setConfig({ parts: Math.max(1, Math.round(v ?? 1)) })} />
        {expert && (
          <label className="field" htmlFor="sim-arrival">
            <span className="field__label">Ankünfte</span>
            <select id="sim-arrival" className="select" value={config.arrival} onChange={(e) => setConfig({ arrival: e.target.value as 'fixed' | 'exponential' })}>
              <option value="fixed">im Takt</option>
              <option value="exponential">zufällig</option>
            </select>
          </label>
        )}
        {expert ? (
          <NumberField
            id="sim-reps"
            label="Wiederholungen"
            value={config.replications}
            min={1}
            max={200}
            step={1}
            onChange={(v) => setConfig({ replications: Math.min(200, Math.max(1, Math.round(v ?? 1))) })}
          />
        ) : (
          <div className="field">
            <span className="field__label">Genauigkeit</span>
            <div className="segmented" role="group" aria-label="Genauigkeit">
              {ACCURACY.map((a) => (
                <button key={a.reps} type="button" aria-pressed={config.replications === a.reps} onClick={() => setConfig({ replications: a.reps })} title={`${a.reps} Wiederholungen`}>
                  {a.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {!expert && (config.arrival !== 'fixed' || !ACCURACY.some((a) => a.reps === config.replications)) && (
        <p className="note">
          Detaileinstellungen aktiv:{' '}
          {[config.arrival !== 'fixed' && 'zufällige Ankünfte', !ACCURACY.some((a) => a.reps === config.replications) && `${config.replications} Wiederholungen`].filter(Boolean).join(', ')}
        </p>
      )}
      <p className="note">
        Simulierte Zeit ≈ {hours < 1 ? `${Math.round(hours * 60)} min` : `${hours.toLocaleString('de-DE', { maximumFractionDigits: 1 })} h`}
      </p>
    </section>
  )
}

const KINDS: ChangeKind[] = ['downtime', 'time', 'capacity', 'failChance', 'param']

function ChangeRow({ scenario, change }: { scenario: ScenarioDraft; change: ChangeDraft }) {
  const { build } = useSim()
  const update = useSimStore((s) => s.updateChange)
  const remove = useSimStore((s) => s.removeChange)
  const labels = useModelStore(useShallow((s) => Object.fromEntries(s.nodes.map((n) => [n.id, n.data.label]))))
  const set = (patch: Partial<ChangeDraft>) => update(scenario.id, change.id, patch)
  const idp = `chg-${change.id}`
  const step = build.steps.find((s) => s.moduleId === change.moduleId)
  // Parameter changes may target any module with logic parameters, also outside the chain.
  const paramNodes = (build.logic?.nodes ?? []).filter((n) => Object.keys(n.params).length > 0)
  const paramNode = paramNodes.find((n) => n.id === change.moduleId)
  const isParam = change.kind === 'param'
  const inChain = isParam ? paramNode !== undefined && change.key !== undefined && change.key in paramNode.params : build.stepIds.has(change.moduleId)
  const expert = useViewPrefs((s) => s.expert)
  const kinds = KINDS.filter((k) => (k !== 'param' || paramNodes.length > 0) && (expert || (k !== 'param' && k !== 'failChance') || k === change.kind))
  const setKind = (kind: ChangeKind) => {
    if (kind === 'param') {
      const n = paramNodes.find((x) => x.id === change.moduleId) ?? paramNodes[0]
      const key = Object.keys(n.params)[0]
      set({ kind, moduleId: n.id, key, value: n.params[key] })
    } else if (isParam && !build.stepIds.has(change.moduleId)) {
      set({ kind, moduleId: build.steps[0]?.moduleId ?? change.moduleId, key: undefined })
    } else set({ kind, key: undefined })
  }

  return (
    <div className={`sim-change${inChain ? '' : ' is-invalid'}`}>
      <div className="sim-change__head">
        <select
          className="select"
          aria-label="Station"
          value={change.moduleId}
          onChange={(e) => set({ moduleId: e.target.value })}
        >
          {!inChain && <option value={change.moduleId}>{change.moduleId in labels ? `${labels[change.moduleId]} (nicht in der Kette)` : '(Station gibt es nicht mehr)'}</option>}
          {isParam
            ? paramNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {labels[n.id] ?? n.alias}
                </option>
              ))
            : build.steps.map((s) => (
                <option key={s.moduleId} value={s.moduleId}>
                  {s.label}
                </option>
              ))}
        </select>
        <select className="select" aria-label="Art der Änderung" value={change.kind} onChange={(e) => setKind(e.target.value as ChangeKind)}>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {CHANGE_LABELS[k]}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn--icon btn--small btn--ghost" onClick={() => remove(scenario.id, change.id)} aria-label="Änderung entfernen">
          <X size={14} />
        </button>
      </div>
      <div className="sim-grid">
        {change.kind === 'downtime' && (
          <>
            <NumberField id={`${idp}-start`} label="ab" unit="min" value={change.start} min={0} onChange={(v) => set({ start: v })} />
            <NumberField id={`${idp}-dur`} label="für" unit="min" value={change.duration} min={0} onChange={(v) => set({ duration: v })} />
          </>
        )}
        {change.kind === 'time' && (
          <NumberField id={`${idp}-time`} label={`Zeit (jetzt ${step?.time.value ?? '–'} s)`} unit="s" value={change.value} min={0} onChange={(v) => set({ value: v })} />
        )}
        {change.kind === 'capacity' && (
          <NumberField
            id={`${idp}-cap`}
            label={`Plätze (jetzt ${step?.capacity.value ?? '–'})`}
            value={change.value}
            min={1}
            step={1}
            onChange={(v) => set({ value: v })}
          />
        )}
        {isParam && paramNode && (
          <>
            <label className="field" htmlFor={`${idp}-key`}>
              <span className="field__label">Parameter</span>
              <select
                id={`${idp}-key`}
                className="select"
                value={change.key ?? ''}
                onChange={(e) => set({ key: e.target.value, value: paramNode.params[e.target.value] })}
              >
                {Object.keys(paramNode.params).map((k) => (
                  <option key={k} value={k}>
                    {paramNode.alias}.{k}
                  </option>
                ))}
              </select>
            </label>
            <NumberField
              id={`${idp}-param`}
              label={`Wert (jetzt ${change.key !== undefined ? paramNode.params[change.key] : '–'})`}
              value={change.value}
              onChange={(v) => set({ value: v })}
            />
          </>
        )}
        {change.kind === 'failChance' && (
          <NumberField
            id={`${idp}-fail`}
            label={`Nacharbeit (jetzt ${Math.round((step?.failChance ?? 0) * 100)} %)`}
            unit="%"
            value={change.value}
            min={0}
            max={99}
            onChange={(v) => set({ value: v })}
          />
        )}
      </div>
    </div>
  )
}

export function ScenarioSection() {
  const { build, bottleneckId } = useSim()
  const scenarios = useSimStore((s) => s.config.scenarios)
  const addScenario = useSimStore((s) => s.addScenario)
  const updateScenario = useSimStore((s) => s.updateScenario)
  const removeScenario = useSimStore((s) => s.removeScenario)
  const duplicateScenario = useSimStore((s) => s.duplicateScenario)
  const addChange = useSimStore((s) => s.addChange)
  const selectedId = useModelStore((s) => s.nodes.find((n) => n.selected)?.id)
  const resilienceTop = useResilienceStore((s) => s.result?.weakPoints[0]?.moduleId ?? s.result?.weakPoints[0]?.task)
  const orgId = useApiOrgId()
  const orgName = useModelStore((s) => s.organization.name)
  const schemaVersion = useModelStore((s) => s.schemaVersion)
  const [menu, setMenu] = useState(false)
  const menuRef = useDismiss<HTMLDivElement>(menu, () => setMenu(false))
  const max = 11

  // Templates apply to the selected station, otherwise to the bottleneck or the biggest risk.
  const stations = build.steps.filter((s) => s.typeId !== 'lager')
  const target =
    [selectedId, bottleneckId, resilienceTop].find((id) => id && build.stepIds.has(id)) ??
    stations[Math.floor(stations.length / 2)]?.moduleId ??
    build.steps[0]?.moduleId ??
    ''
  const targetLabel = build.steps.find((s) => s.moduleId === target)?.label

  const addEmpty = () => {
    const id = addScenario()
    if (target) addChange(id, { moduleId: target, kind: 'downtime', start: 60, duration: 30 })
    updateScenario(id, { label: `Stillstand ${targetLabel ?? ''} 30 min`.trim() })
    setMenu(false)
  }
  const fromTemplate = (t: ScenarioTemplate) => {
    void applyTemplate({ build, orgId, orgName, schemaVersion }, t, target)
    setMenu(false)
  }
  const full = build.steps.length === 0 || scenarios.length >= max
  // Changes the engine skips: station removed from the model or outside the chain (same rule as toScenarios).
  const logicParams = new Set((build.logic?.nodes ?? []).flatMap((n) => Object.keys(n.params).map((k) => `${n.id}.${k}`)))
  const skipped = (sc: ScenarioDraft) =>
    sc.changes.filter((c) => (c.kind === 'param' ? !logicParams.has(`${c.moduleId}.${c.key}`) : !build.stepIds.has(c.moduleId))).length

  return (
    <section className="inspector__section" aria-labelledby="sim-scen-title">
      <div className="inspector__section-head">
        <h3 className="section-title" id="sim-scen-title">
          Szenarien
        </h3>
        <div className="menu-anchor" ref={menuRef}>
          <button type="button" className="btn btn--small" onClick={() => setMenu(!menu)} disabled={full} aria-expanded={menu}>
            <Plus size={13} aria-hidden="true" />
            Szenario
          </button>
          {menu && (
            <div className="menu" role="menu">
              <span className="menu__head">{targetLabel ? `für ${targetLabel}` : 'Vorlage'}</span>
              {SCENARIO_TEMPLATES.map((t) => (
                <button key={t.id} type="button" role="menuitem" className="menu__item" title={t.hint} onClick={() => fromTemplate(t)}>
                  {t.label}
                </button>
              ))}
              <button type="button" role="menuitem" className="menu__item" onClick={addEmpty}>
                Leer
              </button>
            </div>
          )}
        </div>
      </div>
      <StudyBar />
      {scenarios.map((sc) => {
        const on = sc.enabled !== false
        return (
          <div key={sc.id} className={`sim-scenario${on ? '' : ' is-off'}`}>
            <div className="sim-scenario__head">
              <input
                type="checkbox"
                className="sim-scenario__toggle"
                checked={on}
                onChange={(e) => updateScenario(sc.id, { enabled: e.target.checked })}
                aria-label={on ? `${sc.label} nicht rechnen` : `${sc.label} rechnen`}
                title={on ? 'wird gerechnet' : 'ausgeschaltet'}
              />
              <input className="input input--bare sim-scenario__name" aria-label="Name des Szenarios" value={sc.label} onChange={(e) => updateScenario(sc.id, { label: e.target.value })} />
              <button type="button" className="btn btn--icon btn--small btn--ghost" onClick={() => duplicateScenario(sc.id)} aria-label={`${sc.label} kopieren`} title="Kopieren" disabled={full}>
                <Copy size={13} />
              </button>
              <button type="button" className="btn btn--icon btn--small btn--ghost btn--danger" onClick={() => removeScenario(sc.id)} aria-label={`${sc.label} löschen`} title="Löschen">
                <Trash2 size={13} />
              </button>
            </div>
            {on && skipped(sc) > 0 && (
              <span className="note logic-error">
                {skipped(sc) === 1 ? '1 Änderung wird nicht gerechnet' : `${skipped(sc)} Änderungen werden nicht gerechnet`}
              </span>
            )}
            {on &&
              sc.changes.map((c) => <ChangeRow key={c.id} scenario={sc} change={c} />)}
            {on && (
              <button
                type="button"
                className="btn btn--small btn--ghost sim-scenario__add"
                onClick={() => addChange(sc.id, { moduleId: target, kind: 'capacity', value: (build.steps.find((s) => s.moduleId === target)?.capacity.value ?? 1) + 1 })}
                disabled={build.steps.length === 0}
              >
                <Plus size={13} aria-hidden="true" />
                Änderung
              </button>
            )}
          </div>
        )
      })}
    </section>
  )
}
