import { describe, expect, it } from 'vitest'
import { summarizeChanges } from './versionSummary'

describe('version summary', () => {
  it('describes creation', () => {
    expect(summarizeChanges({ created: true, nodes: 1, edges: 3 })).toEqual(['Erstellt mit 1 Baustein und 3 Verbindungen'])
  })
  it('lists changes with names', () => {
    expect(
      summarizeChanges({
        nodes: { added: { count: 7, names: ['A', 'B'] }, changed: { count: 1, names: ['Lack'] }, moved: { count: 3, names: [] } },
        edges: { removed: { count: 1, names: [] } },
      }),
    ).toEqual(['+ 7 Bausteine (A, B, …)', '1 Baustein geändert (Lack)', '3 Bausteine verschoben', '− 1 Verbindung'])
  })
  it('says when nothing changed', () => {
    expect(summarizeChanges({})).toEqual(['Keine inhaltliche Änderung'])
  })
})
