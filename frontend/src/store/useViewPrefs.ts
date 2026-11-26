import { create } from 'zustand'

/**
 * View preferences of this browser: simple or expert controls, and whether the simulation shows only the
 * process chain. Kept in browser storage; they change what is shown, never the model.
 */
interface ViewPrefs {
  expert: boolean
  chainOnly: boolean
  setExpert: (v: boolean) => void
  setChainOnly: (v: boolean) => void
}

const KEY = 'koralle.view.v1'

function read(): Pick<ViewPrefs, 'expert' | 'chainOnly'> {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null') as Partial<ViewPrefs> | null
    return { expert: raw?.expert === true, chainOnly: raw?.chainOnly !== false }
  } catch {
    return { expert: false, chainOnly: true }
  }
}

export const useViewPrefs = create<ViewPrefs>()((set, get) => {
  const save = () => {
    try {
      const { expert, chainOnly } = get()
      globalThis.localStorage?.setItem(KEY, JSON.stringify({ expert, chainOnly }))
    } catch {
      // stays for this session
    }
  }
  return {
    ...read(),
    setExpert: (expert) => {
      set({ expert })
      save()
    },
    setChainOnly: (chainOnly) => {
      set({ chainOnly })
      save()
    },
  }
})
