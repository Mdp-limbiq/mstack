import type { UsedNow, WindowNow } from "../../core/accounts/status.ts"
import { localDay, localHour } from "../../core/owner/local-time.ts"
import type { Time } from "../../core/schema/ids.ts"
import { table } from "./table.ts"

// What is left in each account, as shown by `account status`.

export type Line = WindowNow | UsedNow
const isWindow = (one: Line): one is WindowNow => "provider" in one

const day = 86_400_000

/** `today 14:00`, `Sun 27 10:00` within a week, and `Fri 1 Jan` after it. */
const resetText = (time: Time, now: number, zone: string) => {
  const today = localDay(new Date(now).toISOString() as Time, zone)
  if (localDay(time, zone) === today) return `today ${localHour(time, zone)}`
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, ...options }).format(new Date(time))
  const name = `${part({ weekday: "short" })} ${part({ day: "numeric" })}`
  return Math.abs(Date.parse(time) - now) < 7 * day ? `${name} ${localHour(time, zone)}` : `${name} ${part({ month: "short" })}`
}

const units = [[day, "d"], [3_600_000, "h"], [60_000, "min"]] as const
const agoText = (time: Time, now: number) => {
  const past = Math.max(0, now - Date.parse(time))
  const [length, name] = units.find(([length]) => past >= length) ?? units[2]
  return `${Math.floor(past / length)} ${name} ago`
}

const money = (amount: number) => amount.toFixed(2).replace(/\.00$/, "")

const lineOf = (one: WindowNow, now: number, zone: string) => {
  const { amount, cap, currency, left_percent, read_at, resets_at, source } = one
  const spent = source !== "counted" || amount === null ? undefined
    : cap === null ? `${amount.toFixed(2)} ${currency ?? "USD"} spent` : `${amount.toFixed(2)} of ${money(cap)} ${currency ?? "USD"}`
  const balance = source !== "counted" && amount !== null ? `${currency === null ? money(amount) : `${amount.toFixed(2)} ${currency}`} left` : undefined
  return {
    window: one.window,
    left: left_percent === null ? (amount === null ? "?" : "-") : `${Math.round(left_percent)}%`,
    resets: balance ?? (resets_at === null ? "-" : resetText(resets_at, now, zone)),
    read: source === "counted" ? "counted" : read_at === null ? "-" : agoText(read_at, now),
    more: spent
  }
}

/** Name each project once, even when several roles share the account. */
const usedBy = ({ used_by, waiting }: UsedNow) => {
  const projects = Map.groupBy(used_by, ({ project }) => project)
  const who = [...projects].map(([name, rows]) => `${name} (${rows.map(({ role }) => role).join(", ")})`).join(", ")
  return waiting === 0 ? who : `${who} (waiting for quota: ${waiting})`.trim()
}

export const statusTable = (lines: ReadonlyArray<Line>, now: number, zone: string): string => {
  const windows = lines.filter(isWindow)
  if (windows.length === 0) return "No role uses an account of it here."
  const uses = new Map(lines.filter((one): one is UsedNow => !isWindow(one)).map((one) => [one.account, one]))
  const seen = new Set<string>()
  const rows = windows.map((one) => {
    const isFirst = !seen.has(one.account)
    seen.add(one.account)
    const { left, more, read, resets, window } = lineOf(one, now, zone)
    const its = uses.get(one.account)
    const last = [more ?? "", isFirst && its !== undefined ? usedBy(its) : ""].filter((text) => text !== "").join(", ")
    return [isFirst ? one.provider : "", isFirst ? one.account : "", its?.window === window ? `${window} *` : window, left, resets, read, last]
  })
  const why = [...new Set(windows.flatMap(({ account, error }) => (error === null ? [] : [`not read: ${account}, ${error}`])))]
  return [...table([["provider", "account", "window", "left", "resets", "read", "used by"], ...rows]), ...why].join("\n")
}
