import type { AccountWindowRow } from "../schema/tables/index.ts"
import { months } from "./monthly.ts"

/** Only the whole month has a limit. Searches are part of it, and a balance is an amount. */
const leftOf = ({ source, window, amount, used_percent }: AccountWindowRow, cap: number | null) => {
  if (source !== "counted") return amount !== null || used_percent === null ? null : Math.min(100, Math.max(0, 100 - used_percent))
  if (window !== months.all || cap === null || amount === null) return null
  return amount >= cap ? 0 : Math.min(100, 100 - (amount / cap) * 100)
}

/** The window with the least left rules. When two have the same left, keep the first. */
export const leftNow = (rows: ReadonlyArray<AccountWindowRow>, monthly_usd: number | undefined) => {
  const windows = rows.map((row) => {
    const cap = row.source === "counted" ? monthly_usd ?? null : null
    const used_percent = row.used_percent ?? (cap !== null && cap > 0 && row.amount !== null ? (100 * row.amount) / cap : null)
    return { ...row, cap, used_percent, left_percent: leftOf(row, cap) }
  })
  let least: (typeof windows)[number] | undefined
  for (const one of windows) {
    if (one.left_percent !== null && one.left_percent < (least?.left_percent ?? Infinity)) least = one
  }
  const ruling = { window: least?.window ?? null, left_percent: least?.left_percent ?? null, resets_at: least?.resets_at ?? null }
  return { windows, ruling }
}
