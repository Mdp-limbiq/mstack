import { defaults } from "../../core/settings.ts"

export const downtime = (rules: typeof defaults.duties) => rules.restart_pause_minutes * 60_000

/**
 * Counts the ends of one thing. The answer is since when it is stopped, if it has to be left down now, and then its count
 * starts again. Repeated pauses count as one stop until it works through a whole window.
 */
export const countEnds = () => {
  let ends: ReadonlyArray<number> = []
  let backAt: number | undefined
  let since: number | undefined
  return (now: number, rules = defaults.duties): number | undefined => {
    const most = rules.restart_failures
    const inside = rules.restart_window_minutes * 60_000
    const downFor = downtime(rules)
    if (backAt === undefined || now - backAt >= inside) since = undefined
    ends = [...ends.filter((at) => now - at < inside), now]
    const isTooMuch = ends.length >= most
    backAt = isTooMuch ? now + downFor : now
    if (!isTooMuch) return undefined
    ends = []
    since ??= now
    return since
  }
}
