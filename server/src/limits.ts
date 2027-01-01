import { ActionError } from './actions.ts'

/** Bound memory and use the transport peer, never a client-supplied forwarding header.
 * Behind a shared reverse proxy apply anonymous limits at the edge instead. */
export function requestBudget() {
  const counts = new Map<string, number>()
  let minute = -1
  return (key: string, max: number, now = Date.now()) => {
    const bucket = Math.floor(now / 60000)
    if (bucket !== minute) { counts.clear(); minute = bucket }
    const used = counts.get(key) ?? 0
    if (used >= max || (!used && counts.size >= 50000)) throw new ActionError('Too many requests. Try again in a minute.', 429)
    counts.set(key, used + 1)
  }
}
