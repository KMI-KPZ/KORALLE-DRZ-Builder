/** Opens the station table and puts the cursor into the first missing value. */
export function editStationValues() {
  const details = document.getElementById('sim-chain') as HTMLDetailsElement | null
  if (details) details.open = true
  requestAnimationFrame(() => {
    details?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    const first = details?.querySelector<HTMLInputElement>('input.is-assumed, input.is-missing')
    first?.focus({ preventScroll: true })
  })
}
