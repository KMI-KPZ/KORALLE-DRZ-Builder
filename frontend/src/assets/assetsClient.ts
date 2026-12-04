import { request } from '../registry/registryClient'

/** Assets and measurements (apps.assets, apps.events). */

export interface AssetIdentifier {
  scheme: string
  value: string
  origin: 'model' | 'manual'
}

export interface Asset {
  id: string
  key: string
  name: string
  type: string
  parent: string | null
  retired: boolean
  identifiers: AssetIdentifier[]
}

export interface SignalSummary {
  signal: string
  last: { time: string; value: number | null; text: string }
  /** Last days with data, counted back from the newest observation. */
  window: { from: string; count: number; mean: number | null; min: number | null; max: number | null }
  /** Values of linked identifiers that are not assigned to the asset yet (preview until the model is published). */
  pending: number
}

export interface NodeData {
  drz: { id: string; name: string } | null
  asset: Asset | null
  signals: SignalSummary[]
}

export interface SeriesPoint {
  t: string
  n: number
  mean: number | null
  min: number | null
  max: number | null
}

const org = (o: string) => `/api/organizations/${encodeURIComponent(o)}/`
const json = (method: string, body?: unknown): RequestInit => ({ method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })

const refQuery = (refs: string[]) => refs.map((r) => `ref=${encodeURIComponent(r)}`).join('&')

export const assetsClient = {
  /** Asset and measurements of a module; `refs` ("opc:M-AM-60") add data of its links not assigned yet. */
  nodeData: (o: string, twin: string, node: string, refs: string[]) =>
    request<NodeData>(`${org(o)}twins/${twin}/nodes/${encodeURIComponent(node)}/data/${refs.length ? `?${refQuery(refs)}` : ''}`),
  nodeSeries: (o: string, twin: string, node: string, signal: string, refs: string[]) =>
    request<{ points: SeriesPoint[] }>(
      `${org(o)}twins/${twin}/nodes/${encodeURIComponent(node)}/series/?signal=${encodeURIComponent(signal)}&bucket=day${refs.length ? `&${refQuery(refs)}` : ''}`,
    ).then((r) => r.points),
  forTwin: (o: string, twin: string) =>
    request<{ drz: { id: string; name: string } | null; assets: Record<string, Asset> }>(`${org(o)}twins/${twin}/assets/`),
  signals: (o: string, asset: string) => request<{ signals: SignalSummary[] }>(`${org(o)}assets/${asset}/signals/`).then((r) => r.signals),
  series: (o: string, asset: string, signal: string, bucket: 'hour' | 'day' = 'day') =>
    request<{ points: SeriesPoint[] }>(`${org(o)}assets/${asset}/series/?signal=${encodeURIComponent(signal)}&bucket=${bucket}`).then((r) => r.points),
  addIdentifier: (o: string, asset: string, scheme: string, value: string) =>
    request<Asset>(`${org(o)}assets/${asset}/identifiers/`, json('POST', { scheme, value })),
  removeIdentifier: (o: string, asset: string, scheme: string, value: string) =>
    request<Asset>(`${org(o)}assets/${asset}/identifiers/?scheme=${encodeURIComponent(scheme)}&value=${encodeURIComponent(value)}`, json('DELETE')),
}
