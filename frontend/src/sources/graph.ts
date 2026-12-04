import { useModelStore } from '../store/useModelStore'

/** The model as the suggestion service needs it (may be unsaved). */
export function graphForSuggestions() {
  const { nodes, edges } = useModelStore.getState()
  return {
    nodes: nodes.map((n) => ({ id: n.id, data: { typeId: n.data.typeId, label: n.data.label, properties: n.data.properties, bindings: n.data.bindings ?? [] } })),
    edges: edges.map((e) => ({ source: e.source, target: e.target })),
  }
}
