import type { KpiName, ScenarioResult, Stat } from '../../sim/contract'
import { fmtDuration, fmtNumber } from './format'

/** Rows of the result tables. `simple` rows are shown to everyone, the rest in expert mode. */
export interface KpiRow {
  key: KpiName
  label: string
  hint: string
  better: 'higher' | 'lower'
  format: (v: number) => string
  /** Sum over all parts, shown as mean per completed part. */
  perPart?: boolean
  simple?: boolean
}

export const KPI_ROWS: KpiRow[] = [
  {
    key: 'throughputPerHour',
    label: 'Durchsatz',
    hint: 'fertige Teile pro Stunde',
    better: 'higher',
    format: (v) => `${fmtNumber(v, 1)} /h`,
    simple: true,
  },
  { key: 'leadTime', label: 'Durchlaufzeit', hint: 'Ankunft bis fertig, Mittelwert', better: 'lower', format: fmtDuration, simple: true },
  { key: 'leadTimeP95', label: 'Durchlaufzeit P95', hint: '95 % der Teile sind schneller', better: 'lower', format: fmtDuration },
  { key: 'entryWait', label: '… davon vor dem Start', hint: 'Warten vor der ersten Station (je Teil)', better: 'lower', format: fmtDuration },
  {
    key: 'blockedTime',
    label: '… davon blockiert',
    hint: 'fertig, aber die nächste Station ist voll (je Teil)',
    better: 'lower',
    format: fmtDuration,
    perPart: true,
  },
  { key: 'bufferTime', label: '… davon in Puffern', hint: 'Liegezeit in Puffern (je Teil)', better: 'lower', format: fmtDuration, perPart: true },
  { key: 'failures', label: 'Nacharbeit', hint: 'wiederholte Bearbeitungen', better: 'lower', format: (v) => fmtNumber(v, 1) },
  { key: 'completed', label: 'Fertige Teile', hint: 'am Ende angekommen', better: 'higher', format: (v) => fmtNumber(v, 1), simple: true },
]

export function delta(row: KpiRow, base: Stat, value: Stat): { text: string; tone: 'good' | 'bad' | 'same' } {
  const d = value.mean - base.mean
  if (Math.abs(d) <= Math.max(1e-6, Math.abs(base.mean) * 0.005)) return { text: '±0', tone: 'same' }
  const good = row.better === 'higher' ? d > 0 : d < 0
  const sign = d > 0 ? '+' : '−'
  // Relative change when there is a base value, otherwise the absolute difference.
  const text =
    Math.abs(base.mean) > 1e-9 ? `${sign}${fmtNumber((Math.abs(d) / Math.abs(base.mean)) * 100, 0)} %` : `${sign}${row.format(Math.abs(d))}`
  return { text, tone: good ? 'good' : 'bad' }
}

export function perPart(s: ScenarioResult, key: KpiName): Stat {
  const n = Math.max(1, s.kpis.completed.mean)
  const v = s.kpis[key]
  return { mean: v.mean / n, std: 0, min: v.min / n, max: v.max / n, p05: v.p05 / n, p95: v.p95 / n }
}

