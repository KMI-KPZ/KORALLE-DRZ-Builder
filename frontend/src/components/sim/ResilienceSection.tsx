import { GitCompareArrows, LoaderCircle, Radio, RotateCcw, ShieldCheck, Timer } from 'lucide-react'
import { useEffect, useState } from 'react'
import { showOutageLive, simulateOutage, type RunContext } from '../../sim/actions'
import type { ComponentId, ResilienceCheck, StressTest, WeakPoint } from '../../sim/contract'
import { useSim } from '../../sim/simContext'
import {
  BAND_COLOR,
  BAND_LABEL,
  DEFAULT_RESILIENCE,
  SEVERITY_COLOR,
  SEVERITY_LABEL,
  fingerprintOf,
  useResilienceStore,
} from '../../sim/useResilienceStore'
import { useSimStore } from '../../sim/useSimStore'
import { useModelStore } from '../../store/useModelStore'
import { useApiOrgId, useWorkspaceStore } from '../../workspace/useWorkspaceStore'
import { BacklogChart } from './BacklogChart'
import { fmtDuration, fmtNumber } from './format'
import { NumberField } from './ScenarioSection'
import { useViewPrefs } from '../../store/useViewPrefs'
import { useSharingAvailable } from '../../sim/sharing'
import { ShareButton } from '../ShareButton'
import { useProfiles } from '../../registry/useProfiles'
import { followsProfile } from '../../sim/configParts'

function useRunContext(): RunContext {
  const { build } = useSim()
  const orgId = useApiOrgId()
  const orgName = useModelStore((s) => s.organization.name)
  const schemaVersion = useModelStore((s) => s.schemaVersion)
  return { build, orgId, orgName, schemaVersion }
}

/** Score of the previous check of an older twin revision, for "54 → 71". */
function previousCheck(history: ResilienceCheck[], current: ResilienceCheck | null): ResilienceCheck | undefined {
  if (!current?.twinRevision) return undefined
  return history.find((h) => h.id !== current.id && h.twinRevision !== null && h.twinRevision < current.twinRevision!)
}

function ScoreCard() {
  const result = useResilienceStore((s) => s.result)
  const check = useResilienceStore((s) => s.check)
  const history = useResilienceStore((s) => s.history)
  const sharing = useSharingAvailable()
  const orgId = useApiOrgId()
  if (!result) return null
  const { value, band, components } = result.score
  const prev = previousCheck(history, check)
  const diff = prev ? value - prev.score : 0
  return (
    <div className="res-score">
      <div className="res-score__head">
        <span className="res-score__value">{value}</span>
        <span className="res-score__max">/ 100</span>
        <span className="res-score__band">
          <span className="dot" style={{ ['--c' as string]: `var(${BAND_COLOR[band]})` }} />
          {BAND_LABEL[band]}
        </span>
        {check?.visibility && sharing && (
          <span className="res-score__share">
            <ShareButton visibility={check.visibility} canShare={check.canShare} onChange={(v) => void useResilienceStore.getState().share(orgId, v)} />
          </span>
        )}
        {prev && (
          <span className={`sim-delta sim-delta--${diff > 0 ? 'good' : diff < 0 ? 'bad' : 'same'}`} title={`Version ${prev.twinRevision}: ${prev.score}`}>
            {diff > 0 ? '+' : diff < 0 ? '−' : '±'}
            {Math.abs(diff)} ggü. Version {prev.twinRevision}
          </span>
        )}
      </div>
      <ul className="res-components">
        {components.map((c) => (
          <li key={c.id} title={c.detail}>
            <span className="res-components__label">{c.label}</span>
            <span className="sim-util__track res-components__track" aria-hidden="true">
              <span className="sim-util__fill" data-level={c.value >= 75 ? 'good' : c.value >= 50 ? 'mid' : 'high'} style={{ width: `${c.value}%` }} />
            </span>
            <span className="res-components__value">{fmtNumber(c.value, 0)}</span>
            <span className="res-components__weight" title="Gewicht">
              ×{fmtNumber(c.weight, 0)}
            </span>
            <span className="note res-components__detail">{c.detail}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function WeakPointItem({ w, ctx, inChain }: { w: WeakPoint; ctx: RunContext; inChain: boolean }) {
  const select = useModelStore((s) => s.select)
  const busy = useSimStore((s) => s.running)
  const minutes = useResilienceStore((s) => s.config.disruptionMinutes)
  const id = w.moduleId ?? w.task
  const dur = minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`
  return (
    <li className="res-weak" style={{ ['--sev' as string]: `var(${SEVERITY_COLOR[w.severity]})` }}>
      <div className="res-weak__head">
        <span className="res-weak__rank">{w.rank}</span>
        <button type="button" className="sim-link" onClick={() => select({ nodeId: id })}>
          {w.label}
        </button>
        <span className="res-weak__sev">{SEVERITY_LABEL[w.severity]}</span>
      </div>
      <ul className="res-weak__reasons">
        {w.reasons.map((r) => (
          <li key={r.code + r.text}>{r.text}</li>
        ))}
      </ul>
      {inChain && (
        <div className="res-weak__actions">
          <button type="button" className="btn btn--small" disabled={busy} onClick={() => void simulateOutage(ctx, id)} title={`Ausfall ${dur} simulieren`}>
            <Timer size={13} aria-hidden="true" />
            Ausfall {dur}
          </button>
          <button
            type="button"
            className="btn btn--small"
            disabled={busy}
            onClick={() => void simulateOutage(ctx, id, { compareExtraSlot: true })}
            title="Ausfall mit und ohne zusätzlichen Platz simulieren"
          >
            <GitCompareArrows size={13} aria-hidden="true" />
            +1 Platz
          </button>
          <button type="button" className="btn btn--small btn--ghost" onClick={() => void showOutageLive(ctx, id)} title="In der Live-Simulation stoppen">
            <Radio size={13} aria-hidden="true" />
            Live
          </button>
        </div>
      )}
    </li>
  )
}

function StressTable({ tests }: { tests: StressTest[] }) {
  const [open, setOpen] = useState<string | null>(null)
  const shown = tests.find((t) => t.task === open) ?? tests[0]
  return (
    <>
      <div className="sim-table-wrap">
        <table className="sim-table">
          <thead>
            <tr>
              <th scope="col">Station</th>
              <th scope="col" title="Höchster Rückstand gegenüber dem ungestörten Lauf">
                Rückstand
              </th>
              <th scope="col" title="Teile, die am Ende der Beobachtung noch fehlen">
                Fehlmenge
              </th>
              <th scope="col" title="Zeit nach dem Ausfall, bis der Rückstand abgebaut ist">
                Erholungszeit
              </th>
            </tr>
          </thead>
          <tbody>
            {tests.map((t) => (
              <tr key={t.task} className={t.task === shown?.task ? 'is-selected' : undefined}>
                <th scope="row">
                  <button type="button" className="sim-step" onClick={() => setOpen(t.task)}>
                    <span>{t.label}</span>
                  </button>
                </th>
                <td>{fmtNumber(t.peakBacklog.mean, 0)}</td>
                <td>{fmtNumber(t.backlogAtEnd.mean, 0)}</td>
                <td>
                  {t.recoveryTime && t.recoveredShare >= 0.5 ? (
                    fmtDuration(t.recoveryTime.mean)
                  ) : (
                    <span className="sim-delta sim-delta--bad">&gt; {fmtNumber((t.horizon - t.end) / 3600, 0)} h</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown && <BacklogChart curve={shown.curve} start={shown.start} end={shown.end} label={`Rückstand bei Ausfall ${shown.label}`} />}
    </>
  )
}

const WEIGHT_LABELS: Record<ComponentId, string> = {
  redundancy: 'Redundanz',
  buffers: 'Puffer',
  reserve: 'Reserve',
  recovery: 'Erholung',
}

function Settings() {
  const expert = useViewPrefs((s) => s.expert)
  const config = useResilienceStore((s) => s.config)
  const set = useResilienceStore((s) => s.setConfig)
  const reset = useResilienceStore((s) => s.resetConfig)
  const pct = (v: number) => Math.round(v * 1000) / 10
  const changed = JSON.stringify(config) !== JSON.stringify(DEFAULT_RESILIENCE)
  // Released evaluation profile the settings follow (scores then compare across models).
  useSimStore((s) => `${s.config.replications}:${s.config.seed}`) // re-render when the statistics change
  const profiles = useProfiles(useApiOrgId(), useSharingAvailable())
  const profile = profiles.find((p) => followsProfile(p.payload))
  return (
    <details className="res-settings">
      <summary>Einstellungen{profile ? ` · ${profile.seriesName} R${profile.number}` : changed ? ' (angepasst)' : ''}</summary>
      <div className="sim-grid">
        <NumberField id="res-dur" label="Ausfalldauer" unit="min" value={config.disruptionMinutes} min={1} onChange={(v) => set({ disruptionMinutes: Math.max(1, v ?? 120) })} />
        <NumberField id="res-start" label="Ausfall nach" unit="min" value={config.disruptionStartMinutes} min={0} onChange={(v) => set({ disruptionStartMinutes: Math.max(0, v ?? 60) })} />
        <NumberField id="res-observe" label="Beobachten danach" unit="h" value={config.observeHours} min={0.5} max={72} onChange={(v) => set({ observeHours: Math.min(72, Math.max(0.5, v ?? 8)) })} />
        {expert && (
          <>
        <NumberField id="res-tests" label="Ausfalltests" value={config.stressTests} min={0} max={8} step={1} onChange={(v) => set({ stressTests: Math.min(8, Math.max(0, Math.round(v ?? 3))) })} />
        <NumberField id="res-reps" label="Wiederholungen" value={config.replications} min={1} max={50} step={1} onChange={(v) => set({ replications: Math.min(50, Math.max(1, Math.round(v ?? 5))) })} />
        <NumberField id="res-target" label="Ziel-Reserve" unit="%" value={pct(config.targetReserve)} min={1} max={100} onChange={(v) => set({ targetReserve: Math.min(1, Math.max(0.01, (v ?? 20) / 100)) })} />
        <NumberField id="res-warn" label="Reserve knapp unter" unit="%" value={pct(config.reserveWarning)} min={0} max={100} onChange={(v) => set({ reserveWarning: Math.min(1, Math.max(config.reserveCritical, (v ?? 15) / 100)) })} />
        <NumberField id="res-crit" label="Reserve kritisch unter" unit="%" value={pct(config.reserveCritical)} min={0} max={100} onChange={(v) => set({ reserveCritical: Math.min(config.reserveWarning, Math.max(0, (v ?? 5) / 100)) })} />
          </>
        )}
      </div>
      {expert && (
        <>
      <span className="field__label res-settings__group">Gewichte im Score</span>
      <div className="sim-grid sim-grid--4">
        {(Object.keys(WEIGHT_LABELS) as ComponentId[]).map((k) => (
          <NumberField key={k} id={`res-w-${k}`} label={WEIGHT_LABELS[k]} value={config.weights[k]} min={0} max={1000} onChange={(v) => set({ weights: { ...config.weights, [k]: Math.max(0, v ?? 0) } })} />
        ))}
      </div>
      <div className="sim-grid">
        <NumberField id="res-good" label="robust ab" value={config.bands.good} min={0} max={100} onChange={(v) => set({ bands: { ...config.bands, good: Math.min(100, Math.max(config.bands.medium, v ?? 75)) } })} />
        <NumberField id="res-medium" label="mittel ab" value={config.bands.medium} min={0} max={100} onChange={(v) => set({ bands: { ...config.bands, medium: Math.min(config.bands.good, Math.max(0, v ?? 50)) } })} />
      </div>
        </>
      )}
      <div className="res-settings__foot">
        <span />
        {changed && (
          <button type="button" className="btn btn--small btn--ghost" onClick={reset}>
            <RotateCcw size={12} aria-hidden="true" />
            Standard
          </button>
        )}
      </div>
    </details>
  )
}

/** Check button with state, in the sticky panel head. */
export function ResilienceAction() {
  const ctx = useRunContext()
  const { build } = ctx
  const engine = useSimStore((s) => s.engine.status)
  const interarrival = useSimStore((s) => s.config.interarrival)
  const arrival = useSimStore((s) => s.config.arrival)
  const { status, error, result, fingerprint, config } = useResilienceStore()
  const run = useResilienceStore((s) => s.run)
  const stale = result !== null && fingerprint !== fingerprintOf(build.process, interarrival, arrival, config)
  const running = status === 'running'
  const canRun = build.process !== null && engine === 'online' && !running
  const check = () => build.process && void run(ctx.orgId, ctx.schemaVersion, build.process, `${ctx.orgName}: Resilienz`, build.logic)
  const reason = !build.process ? 'Kette unvollständig' : engine !== 'online' ? 'Nicht verbunden' : ''
  return (
    <>
      <div className="sim-run">
        <button type="button" className="btn btn--primary sim-run__button" disabled={!canRun} onClick={check}>
          {running ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <ShieldCheck size={15} aria-hidden="true" />}
          {running ? 'Analysiere …' : result ? 'Erneut analysieren' : 'Analysieren'}
        </button>
        {reason && !running && <span className="note">{reason}</span>}
        {stale && !running && <span className="note">Modell geändert</span>}
      </div>
      {error && (
        <div className="callout callout--error" role="alert">
          <div>
            <strong>{error.message}</strong>
            {error.details.length > 0 && (
              <ul>
                {error.details.slice(0, 6).map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </>
  )
}

export function ResilienceSection() {
  const ctx = useRunContext()
  const { build } = ctx
  const { result, history } = useResilienceStore()
  const { load, loadHistory } = useResilienceStore.getState()
  const twinId = useWorkspaceStore((s) => s.twin?.id)

  useEffect(() => load(ctx.orgId), [ctx.orgId, load])
  useEffect(() => {
    if (twinId) void loadHistory(ctx.orgId, twinId)
  }, [ctx.orgId, twinId, loadHistory])

  return (
    <>
      <section className="inspector__section" aria-labelledby="res-title">
        <div className="inspector__section-head">
          <h3 className="section-title" id="res-title">
            Resilienz
          </h3>
          {result && <span className="note">{fmtNumber(result.durationMs / 1000, 1)} s</span>}
        </div>
        {result && build.assumedCount > 0 && (
          <div className="callout callout--warning">
            <span>Basiert auf Schätzwerten ({build.assumedCount} von {build.steps.length} Stationen).</span>
          </div>
        )}
        <ScoreCard />
        {result?.notes.map((n) => (
          <p key={n} className="note">
            {n}
          </p>
        ))}
        <Settings />
      </section>

      {result && (
        <section className="inspector__section" aria-labelledby="res-weak-title">
          <h3 className="section-title" id="res-weak-title">
            Schwachstellen · {result.weakPoints.length}
          </h3>
          {result.weakPoints.length === 0 ? (
            <p className="note">Keine Schwachstelle gefunden.</p>
          ) : (
            <ol className="res-weak-list">
              {result.weakPoints.map((w) => (
                <WeakPointItem key={w.task} w={w} ctx={ctx} inChain={build.stepIds.has(w.moduleId ?? w.task)} />
              ))}
            </ol>
          )}
        </section>
      )}

      {result && result.stressTests.length > 0 && (
        <section className="inspector__section" aria-labelledby="res-tests-title">
          <h3 className="section-title" id="res-tests-title">
            Ausfalltests · {fmtDuration(result.config.disruptionMinutes * 60)}
          </h3>
          <StressTable tests={result.stressTests} />
        </section>
      )}

      {history.length > 1 && (
        <section className="inspector__section" aria-labelledby="res-history-title">
          <h3 className="section-title" id="res-history-title">
            Verlauf
          </h3>
          <ol className="res-history">
            {history.slice(0, 8).map((h) => (
              <li key={h.id}>
                <span className="res-history__score" style={{ ['--c' as string]: `var(${BAND_COLOR[h.band]})` }}>
                  {h.score}
                </span>
                <span>{h.twinRevision ? `Version ${h.twinRevision}` : 'ungespeichert'}</span>
                <span className="note">
                  {new Date(h.createdAt).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  {h.createdBy ? ` · ${h.createdBy}` : ''}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  )
}
