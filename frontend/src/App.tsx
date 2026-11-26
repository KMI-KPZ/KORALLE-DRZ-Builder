import { ReactFlowProvider } from '@xyflow/react'
import { useEffect, useRef } from 'react'
import { Canvas } from './components/Canvas'
import { DerivedProvider } from './components/derived'
import { Header } from './components/Header'
import { Inspector } from './components/inspector/Inspector'
import { DrzMatrix } from './components/matrix/DrzMatrix'
import { ExportModal, ImportModal, Toast } from './components/Modals'
import { VersionsModal } from './components/VersionsModal'
import { CompareView } from './components/sim/CompareView'
import { Palette } from './components/Palette'
import { SimulationPanel } from './components/sim/SimulationPanel'
import { SimProvider } from './sim/SimProvider'
import { orgFromUrl, sessionFromUrl, useLiveStore } from './sim/useLiveStore'
import { useAuthStore } from './auth/useAuthStore'
import { apiOrgId, useWorkspaceStore } from './workspace/useWorkspaceStore'
import { useModelStore } from './store/useModelStore'
import { useUiStore } from './store/useUiStore'

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || useUiStore.getState().modal) return
      const store = useModelStore.getState()
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) store.redo()
        else store.undo()
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        store.redo()
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && store.view === 'canvas') {
        e.preventDefault()
        store.deleteSelection()
      } else if (e.key === 'Escape') {
        if (store.analysis) store.stopAnalysis()
        else store.select(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

/**
 * A share link (`?live=<id>&org=<slug>`) opens the simulation view and joins the live session,
 * once it is clear which organization the user works in (after login and workspace selection).
 */
function useJoinFromLink() {
  const authStatus = useAuthStore((s) => s.status)
  const wsOrg = useWorkspaceStore((s) => s.org?.slug)
  const done = useRef(false)
  useEffect(() => {
    if (done.current) return
    const id = sessionFromUrl()
    if (!id) return
    const ready = authStatus === 'disabled' || (authStatus === 'signedIn' && wsOrg !== undefined)
    if (!ready) return
    done.current = true
    useModelStore.getState().setView('simulation')
    useLiveStore.getState().setMode('live')
    useLiveStore.getState().join(orgFromUrl() ?? apiOrgId(), id)
  }, [authStatus, wsOrg])
}

export default function App() {
  const view = useModelStore((s) => s.view)
  const modal = useUiStore((s) => s.modal)
  useShortcuts()
  useJoinFromLink()

  return (
    <ReactFlowProvider>
      <DerivedProvider>
        <SimProvider>
          <div className="app">
            <Header />
            <main className={`workspace${view === 'matrix' ? ' workspace--matrix' : ''}${view === 'simulation' ? ' workspace--sim' : ''}`}>
              {view === 'canvas' && <Palette />}
              {view === 'matrix' ? <DrzMatrix /> : <Canvas />}
              {view === 'simulation' ? <SimulationPanel /> : <Inspector />}
            </main>
          </div>
          {modal === 'export' && <ExportModal />}
          {modal === 'import' && <ImportModal />}
          {modal === 'versions' && <VersionsModal />}
          {modal === 'compare' && <CompareView />}
          <Toast />
        </SimProvider>
      </DerivedProvider>
    </ReactFlowProvider>
  )
}
