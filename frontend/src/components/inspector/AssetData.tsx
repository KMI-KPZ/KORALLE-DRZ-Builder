import { Plus, RefreshCw, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Asset, SeriesPoint, SignalSummary } from '../../assets/assetsClient'
import { useAssetStore } from '../../assets/useAssetStore'
import { canPublish, useWorkspaceStore } from '../../workspace/useWorkspaceStore'
import { fmtNumber } from '../sim/format'

const SPARK_W = 72
const SPARK_H = 18

const dateTime = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
const num = (v: number | null) => (v === null ? '–' : fmtNumber(v, Math.abs(v) < 10 ? 2 : 1))

/** Daily means as a small line. */
function Sparkline({ points }: { points: SeriesPoint[] }) {
  const values = points.map((p) => p.mean).filter((v): v is number => v !== null)
  if (values.length < 2) return null
  const lo = Math.min(...values)
  const span = Math.max(...values) - lo || 1
  const d = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${((i / (values.length - 1)) * SPARK_W).toFixed(1)},${(SPARK_H - 1 - ((v - lo) / span) * (SPARK_H - 2)).toFixed(1)}`).join(' ')
  return (
    <svg className="asset-spark" width={SPARK_W} height={SPARK_H} viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} aria-hidden="true">
      <path d={d} />
    </svg>
  )
}

function SignalRow({ orgId, asset, s }: { orgId: string; asset: Asset; s: SignalSummary }) {
  const points = useAssetStore((st) => st.series[`${asset.id}:${s.signal}`])
  const loadSeries = useAssetStore((st) => st.loadSeries)
  useEffect(() => {
    void loadSeries(orgId, asset.id, s.signal)
  }, [orgId, asset.id, s.signal, loadSeries])
  return (
    <tr>
      <th scope="row" title={`letzter Wert ${dateTime(s.last.time)}`}>
        {s.signal}
      </th>
      <td>{s.last.value !== null ? num(s.last.value) : s.last.text || '–'}</td>
      <td title={`${s.window.count} Werte ab ${dateTime(s.window.from)}`}>{num(s.window.mean)}</td>
      <td>
        {num(s.window.min)} – {num(s.window.max)}
      </td>
      <td>{points && <Sparkline points={points} />}</td>
    </tr>
  )
}

function Identifiers({ orgId, asset, manager }: { orgId: string; asset: Asset; manager: boolean }) {
  const { addIdentifier, removeIdentifier } = useAssetStore.getState()
  const [adding, setAdding] = useState(false)
  const [scheme, setScheme] = useState('opc')
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    const err = await addIdentifier(orgId, asset, scheme.trim(), value.trim())
    setError(err)
    if (!err) {
      setValue('')
      setAdding(false)
    }
  }
  return (
    <section className="inspector__section">
      <div className="inspector__section-head">
        <h3 className="section-title">Kennungen</h3>
        {manager && !adding && (
          <button type="button" className="btn btn--small btn--ghost" onClick={() => setAdding(true)}>
            <Plus size={13} aria-hidden="true" />
            Kennung
          </button>
        )}
      </div>
      <div className="asset-ids">
        {asset.identifiers.map((i) => (
          <span key={`${i.scheme}:${i.value}`} className="chip" title={i.origin === 'manual' ? 'manuell' : 'aus dem Modell'}>
            <span className="asset-ids__scheme">{i.scheme}</span> {i.value}
            {manager && i.origin === 'manual' && (
              <button type="button" className="asset-ids__remove" aria-label={`${i.scheme}:${i.value} entfernen`} onClick={() => void removeIdentifier(orgId, asset, i.scheme, i.value).then(setError)}>
                <X size={11} />
              </button>
            )}
          </span>
        ))}
      </div>
      {adding && (
        <form
          className="asset-ids__form"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <input className="input" value={scheme} onChange={(e) => setScheme(e.target.value)} aria-label="Schema" placeholder="Schema" />
          <input className="input" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Wert" placeholder="Wert" autoFocus />
          <button type="submit" className="btn btn--small btn--primary" disabled={!scheme.trim() || !value.trim()}>
            Hinzufügen
          </button>
          <button type="button" className="btn btn--small" onClick={() => setAdding(false)}>
            Abbrechen
          </button>
        </form>
      )}
      {error && <p className="note logic-error">{error}</p>}
    </section>
  )
}

/** The real asset behind a module (via the DRZ) and its measurements. */
export function AssetData({ nodeId }: { nodeId: string }) {
  const org = useWorkspaceStore((s) => s.org)
  const twinId = useWorkspaceStore((s) => s.twin?.id)
  const orgId = org?.slug ?? ''
  const { drz, assets, loaded, signals, load, loadSignals } = useAssetStore()
  const asset = assets[nodeId]
  const data = asset ? signals[asset.id] : undefined

  useEffect(() => {
    if (orgId && twinId) void load(orgId, twinId)
  }, [orgId, twinId, load])
  useEffect(() => {
    if (orgId && asset) void loadSignals(orgId, asset.id)
  }, [orgId, asset, loadSignals])

  if (!loaded) return <p className="note inspector__section">Lädt …</p>
  if (!drz) return <p className="note inspector__section">Noch kein DRZ. Messdaten gibt es, sobald ein Release dieses Modells in der Registry aktiviert ist.</p>
  if (!asset) {
    return (
      <p className="note inspector__section">
        Keine Anlage im {drz.name}. Anlagen entstehen aus dem aktiven Modell-Release; neue Module erscheinen nach Freigeben und Aktivieren.
      </p>
    )
  }
  return (
    <>
      <section className="inspector__section">
        <div className="inspector__section-head">
          <h3 className="section-title">Messdaten</h3>
          <button type="button" className="btn btn--icon btn--small btn--ghost" title="Neu laden" aria-label="Messdaten neu laden" onClick={() => void loadSignals(orgId, asset.id, true)}>
            <RefreshCw size={13} />
          </button>
        </div>
        <p className="note">
          Anlage im {drz.name}
          {asset.retired ? ' · nicht mehr im aktiven Modell' : ''}
        </p>
        {data === 'loading' || data === undefined ? (
          <p className="note">Lädt …</p>
        ) : data === 'error' ? (
          <p className="note logic-error">Messdaten nicht erreichbar.</p>
        ) : data.length === 0 ? (
          <p className="note">Noch keine Messdaten. Datenquellen finden die Anlage über die Kennungen unten.</p>
        ) : (
          <table className="sim-table asset-signals">
            <thead>
              <tr>
                <th scope="col">Signal</th>
                <th scope="col">Letzter</th>
                <th scope="col" title="Mittel der letzten 7 Tage mit Daten">Ø 7 T.</th>
                <th scope="col">Min – Max</th>
                <th scope="col">
                  <span className="sr-only">Verlauf</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((s) => (
                <SignalRow key={s.signal} orgId={orgId} asset={asset} s={s} />
              ))}
            </tbody>
          </table>
        )}
      </section>
      <Identifiers orgId={orgId} asset={asset} manager={canPublish(org)} />
    </>
  )
}
