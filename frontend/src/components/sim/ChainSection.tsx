import { ArrowRight, Info } from 'lucide-react'
import type { StepParams } from '../../sim/buildProcess'
import { useSim } from '../../sim/simContext'
import { useSimStore } from '../../sim/useSimStore'
import { useModelStore } from '../../store/useModelStore'
import { useUiStore } from '../../store/useUiStore'
import { TypeIcon } from '../Icon'
import { useViewPrefs } from '../../store/useViewPrefs'

/** Value from a formula output: read-only here, edited in the inspector tab "Logik". */
function FormulaCell({ moduleId, name, value }: { moduleId: string; name: string; value: number }) {
  return (
    <button
      type="button"
      className="input sim-cell is-formula"
      title={`Aus Formel ${name}`}
      onClick={() => {
        useModelStore.getState().select({ nodeId: moduleId })
        useUiStore.getState().setInspectorTab('logik')
        useUiStore.getState().setInspectorOpen(true)
      }}
    >
      ƒ {Math.round(value * 1000) / 1000}
    </button>
  )
}

function setProperty(id: string, key: string, value: unknown) {
  const store = useModelStore.getState()
  const node = store.nodes.find((n) => n.id === id)
  if (!node) return
  const properties = { ...node.data.properties }
  if (value === undefined) delete properties[key]
  else properties[key] = value
  store.updateNodeData(id, { properties }, `node:${id}:${key}`)
}

function NumberCell({
  id,
  label,
  value,
  assumed,
  min,
  max,
  step,
  scale = 1,
  onChange,
}: {
  id: string
  label: string
  value: number | undefined
  assumed?: number
  min?: number
  max?: number
  step?: number
  scale?: number
  onChange: (v: number | undefined) => void
}) {
  const shown = value === undefined ? '' : Math.round(value * scale * 1000) / 1000
  return (
    <input
      id={id}
      className={`input sim-cell${value === undefined && assumed !== undefined ? ' is-assumed' : ''}${value === undefined && assumed === undefined ? ' is-missing' : ''}`}
      type="number"
      inputMode="decimal"
      aria-label={label}
      title={value === undefined && assumed !== undefined ? `${label}: fehlt im Modell, Annahme ${assumed * scale}` : label}
      min={min}
      max={max}
      step={step ?? 'any'}
      value={shown}
      placeholder={assumed !== undefined ? String(Math.round(assumed * scale * 1000) / 1000) : '?'}
      onChange={(e) => {
        const raw = e.target.value
        if (raw === '') return onChange(undefined)
        const n = Number(raw) / scale
        if (Number.isFinite(n)) onChange(n)
      }}
    />
  )
}

function StepRow({ step, selected, showRework, showGateways }: { step: StepParams; selected: boolean; showRework: boolean; showGateways: boolean }) {
  const select = useModelStore((s) => s.select)
  const props = useModelStore((s) => s.nodes.find((n) => n.id === step.moduleId)?.data.properties)
  const modelTime = typeof props?.simZeit === 'number' ? props.simZeit : undefined
  const modelCap = typeof props?.simKapazitaet === 'number' ? props.simKapazitaet : undefined
  const modelFail = typeof props?.simAusfall === 'number' ? props.simAusfall : undefined
  const idp = `sim-${step.moduleId}`

  return (
    <tr className={selected ? 'is-selected' : undefined}>
      <th scope="row">
        <button type="button" className="sim-step" onClick={() => select({ nodeId: step.moduleId })} title="Auf der Canvas auswählen">
          <TypeIcon typeId={step.typeId} size="small" />
          <span>{step.label}</span>
        </button>
      </th>
      <td>
        {step.time.formula ? (
          <FormulaCell moduleId={step.moduleId} name={step.time.formula} value={step.time.value ?? 0} />
        ) : (
        <NumberCell
          id={`${idp}-time`}
          label={`Bearbeitungszeit ${step.label} (s)`}
          value={modelTime}
          assumed={modelTime === undefined ? step.time.value : undefined}
          min={0}
          onChange={(v) => setProperty(step.moduleId, 'simZeit', v)}
        />
        )}
      </td>
      <td>
        {step.capacity.formula ? (
          <FormulaCell moduleId={step.moduleId} name={step.capacity.formula} value={step.capacity.value ?? 1} />
        ) : (
        <NumberCell
          id={`${idp}-cap`}
          label={`Plätze ${step.label}`}
          value={modelCap}
          assumed={modelCap === undefined ? step.capacity.value : undefined}
          min={1}
          step={1}
          onChange={(v) => setProperty(step.moduleId, 'simKapazitaet', v === undefined ? undefined : Math.max(1, Math.round(v)))}
        />
        )}
      </td>
      {showRework && (
      <td>
        {step.failFormula ? (
          <FormulaCell moduleId={step.moduleId} name={step.failFormula} value={step.failChance * 100} />
        ) : (
        <NumberCell
          id={`${idp}-fail`}
          label={`Nacharbeit ${step.label} (%)`}
          value={modelFail}
          assumed={modelFail === undefined ? 0 : undefined}
          min={0}
          max={99}
          scale={100}
          onChange={(v) => setProperty(step.moduleId, 'simAusfall', v === undefined ? undefined : Math.min(0.99, Math.max(0, v)))}
        />
        )}
      </td>
      )}
      {showGateways && (
      <td>
        <div className="sim-gw">
          {step.outgoing > 1 && (
            <select
              className="select sim-cell"
              aria-label={`Verzweigung nach ${step.label}`}
              title="Verzweigung: UND = an alle Folgestationen, ODER = an eine"
              value={step.split === 'OR' ? 'XOR' : step.split}
              onChange={(e) => setProperty(step.moduleId, 'simVerzweigung', e.target.value)}
            >
              <option value="AND">↦ UND</option>
              <option value="XOR">↦ ODER</option>
            </select>
          )}
          {step.incoming > 1 && (
            <select
              className="select sim-cell"
              aria-label={`Zusammenführung vor ${step.label}`}
              title="Zusammenführung: UND = auf alle Zuflüsse warten, ODER = jede Ankunft"
              value={step.join}
              onChange={(e) => setProperty(step.moduleId, 'simZusammenfuehrung', e.target.value)}
            >
              <option value="AND">↤ UND</option>
              <option value="XOR">↤ ODER</option>
            </select>
          )}
          {step.outgoing <= 1 && step.incoming <= 1 && <span className="sim-muted">–</span>}
        </div>
      </td>
      )}
    </tr>
  )
}

export function ChainSection() {
  const { build } = useSim()
  const config = useSimStore((s) => s.config)
  const setConfig = useSimStore((s) => s.setConfig)
  const expert = useViewPrefs((s) => s.expert)
  const selectedId = useModelStore((s) => s.nodes.find((n) => n.selected)?.id)
  const label = (id: string) => build.candidates.find((c) => c.id === id)?.label ?? id
  const needsRange = build.warnings.some((w) => w.startsWith('Kein '))
  // Columns appear when they matter for this chain, or always in expert mode.
  const showRework = expert || build.steps.some((s) => s.failChance > 0 || s.failFormula)
  const showGateways = expert || build.steps.some((s) => s.outgoing > 1 || s.incoming > 1)

  return (
    <details className="inspector__section sim-chain" id="sim-chain" open={build.missingCount > 0 || build.candidates.length === 0 || undefined}>
      <summary className="inspector__section-head">
        <h3 className="section-title" id="sim-chain-title">
          Stationen und Werte
        </h3>
        <span className="note">
          {build.steps.length} Stationen{build.missingCount > 0 ? ` · ${build.missingCount} geschätzt` : ''}
        </span>
      </summary>

      {build.candidates.length === 0 ? (
        <div className="callout">
          <Info size={14} aria-hidden="true" />
          <span>Keine Stationen mit Materialfluss.</span>
        </div>
      ) : (
        <>
          {(expert || needsRange || config.startId || config.endId) && (
            <div className="sim-range">
              <label className="field">
                <span className="field__label">Start</span>
                <select className="select" value={config.startId ?? ''} onChange={(e) => setConfig({ startId: e.target.value || null })}>
                  <option value="">Automatisch ({build.entry.map(label).join(', ') || '–'})</option>
                  {build.candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              <ArrowRight size={14} aria-hidden="true" className="sim-range__arrow" />
              <label className="field">
                <span className="field__label">Ende</span>
                <select className="select" value={config.endId ?? ''} onChange={(e) => setConfig({ endId: e.target.value || null })}>
                  <option value="">Automatisch ({build.exit.map(label).join(', ') || '–'})</option>
                  {build.candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {build.steps.length > 0 && (
            <div className="sim-table-wrap">
              <table className="sim-table sim-table--params">
                <thead>
                  <tr>
                    <th scope="col">Station</th>
                    <th scope="col" title="Bearbeitungszeit je Teil in Sekunden">
                      Zeit s
                    </th>
                    <th scope="col" title="Teile gleichzeitig (bei Puffern: Stellplätze)">
                      Plätze
                    </th>
                    {showRework && (
                      <th scope="col" title="Anteil der Teile, die nachgearbeitet werden, in Prozent">
                        Nacharb. %
                      </th>
                    )}
                    {showGateways && (
                      <th scope="col" title="Verzweigung und Zusammenführung">
                        Verzweigung
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {build.steps.map((s) => (
                    <StepRow key={s.moduleId} step={s} selected={s.moduleId === selectedId} showRework={showRework} showGateways={showGateways} />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <label className="check-row" htmlFor="sim-assume">
            <input id="sim-assume" type="checkbox" checked={config.useAssumptions} onChange={(e) => setConfig({ useAssumptions: e.target.checked })} />
            <span>
              Fehlende Werte schätzen ({config.assumptions.time} s, {config.assumptions.capacity} Platz, Puffer {config.assumptions.bufferCapacity})
            </span>
          </label>
          {build.missingCount > 0 && !config.useAssumptions && <p className="note">Ohne Schätzwerte keine Simulation möglich.</p>}
          {build.warnings.map((w) => (
            <p key={w} className="note">
              {w}
            </p>
          ))}
          {build.logicErrors.map((w) => (
            <p key={w} className="note logic-error">
              Formel: {w}
            </p>
          ))}
        </>
      )}
    </details>
  )
}
