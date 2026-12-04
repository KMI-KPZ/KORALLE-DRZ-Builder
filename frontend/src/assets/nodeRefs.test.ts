import { describe, expect, it } from 'vitest'
import { fromJsonLd, toJsonLd } from '../model/jsonld'
import type { KoralleModel } from '../model/types'
import type { AppNode } from '../store/flow'
import { nodeRefs } from './useAssetStore'

const node = (data: Partial<AppNode['data']>) =>
  ({ id: 'st-8', type: 'module', position: { x: 0, y: 0 }, data: { typeId: 'station', label: 'Emblem', properties: {}, groessen: [], drz: [], ...data } }) as AppNode

describe('data links', () => {
  it('collects identifiers from properties and links', () => {
    const n = node({ properties: { opcArbeitsplatz: 'M-AM-60', lnr: 8 }, bindings: [{ source: 's1', scheme: 'opc', value: 'M-AM-96' }, { source: 's2', scheme: '', value: '' }] })
    expect(nodeRefs(n)).toEqual(['lnr:8', 'opc:M-AM-60', 'opc:M-AM-96'])
  })

  it('keeps links in the JSON-LD file', () => {
    const model: KoralleModel = {
      schemaVersion: '0.4.0',
      organization: { id: 'magna', name: 'Magna' },
      nodes: [{ id: 'st-8', layout: { x: 0, y: 0 }, data: { typeId: 'station', label: 'Emblem', properties: {}, groessen: [], drz: [], bindings: [{ source: 's1', scheme: 'opc', value: 'M-AM-96', label: 'SSA' }] } }],
      edges: [],
    }
    expect(fromJsonLd(toJsonLd(model)).nodes[0].data.bindings).toEqual([{ source: 's1', scheme: 'opc', value: 'M-AM-96', label: 'SSA' }])
  })
})
