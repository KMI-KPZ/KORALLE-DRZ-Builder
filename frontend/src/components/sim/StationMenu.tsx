import { useEffect, useRef } from 'react'
import { SCENARIO_TEMPLATES, applyTemplate, showOutageLive, type RunContext } from '../../sim/actions'
import { useResilienceStore } from '../../sim/useResilienceStore'
import { useModelStore } from '../../store/useModelStore'
import { editStationValues } from './editValues'

import type { useUiStore } from '../../store/useUiStore'

export type StationMenuState = NonNullable<ReturnType<typeof useUiStore.getState>['stationMenu']>

/** Right-click menu of a station in the simulation: test a change right away or open its values. */
export function StationMenu({ menu, ctx, onClose }: { menu: StationMenuState; ctx: RunContext; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const minutes = useResilienceStore((s) => s.config.disruptionMinutes)
  const step = ctx.build.steps.find((s) => s.moduleId === menu.id)

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('wheel', onClose, { passive: true })
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('wheel', onClose)
    }
  }, [onClose])

  if (!step) return null
  const dur = minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`
  const items: { label: string; run: () => void }[] = [
    ...SCENARIO_TEMPLATES.filter((t) => t.id !== 'supply' && t.build(ctx.build, menu.id)).map((t) => ({
      label: t.id === 'outage' ? `Ausfall ${dur} simulieren` : `${t.label} simulieren`,
      run: () => void applyTemplate(ctx, t, menu.id, true),
    })),
    { label: 'In Live-Simulation stoppen', run: () => void showOutageLive(ctx, menu.id) },
    {
      label: 'Werte bearbeiten',
      run: () => {
        useModelStore.getState().select({ nodeId: menu.id })
        editStationValues()
      },
    },
  ]
  // Keep the menu on screen.
  const left = Math.min(menu.x, window.innerWidth - 220)
  const top = Math.min(menu.y, window.innerHeight - (items.length + 1) * 34 - 16)

  return (
    <div ref={ref} className="menu menu--floating" role="menu" style={{ left, top }}>
      <span className="menu__head">{step.label}</span>
      {items.map((it, i) => (
        <button
          key={it.label}
          type="button"
          role="menuitem"
          className={`menu__item${i === items.length - 2 ? ' menu__item--sep' : ''}`}
          onClick={() => {
            onClose()
            it.run()
          }}
        >
          {it.label}
        </button>
      ))}
    </div>
  )
}
