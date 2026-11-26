import { useEffect, useMemo } from 'react'
import type { Release } from './registryClient'
import { useRegistryStore } from './useRegistryStore'

/** Newest released state of each evaluation profile. */
export function useProfiles(orgId: string, enabled: boolean): Release[] {
  const releases = useRegistryStore((s) => s.releases)
  useEffect(() => {
    if (enabled && orgId) useRegistryStore.getState().ensure(orgId)
  }, [enabled, orgId])
  return useMemo(() => {
    const newest = new Map<string, Release>()
    for (const r of releases) {
      if (r.kind !== 'profile' || r.status !== 'released') continue
      const seen = newest.get(r.series)
      if (!seen || seen.number < r.number) newest.set(r.series, r)
    }
    return [...newest.values()].sort((a, b) => Number(b.active) - Number(a.active) || a.seriesName.localeCompare(b.seriesName))
  }, [releases])
}

