import { Effect } from "effect"
import { Refused } from "../schema/errors.ts"
import { Time } from "../schema/ids.ts"
import type { AccountId } from "../schema/ids.ts"
import type { Account, Accounts, ModelPrice } from "../schema/machine/index.ts"
import type { AccountStateRow, AccountWindowRow } from "../schema/tables/index.ts"
import { MachineStore } from "../services/store.ts"
import type { MachineTables, Writes } from "../services/store.ts"
import { ratesFor } from "./prices.ts"
import { newState } from "./state.ts"

// What a key spends in a month, over all the projects of the computer, against the most that the owner said.
// Each request adds its cost to one row, and the one that reaches the limit closes the account in the same
// transaction, until the month ends or the limit goes up.

/** The rows of `account_window` that mstack counts by itself. The second one is a part of the first one. */
export const months = { all: "month", searches: "searches" } as const

const twoDigits = (value: number) => String(value).padStart(2, "0")

/** How far the clock there is from UTC, in milliseconds. */
const offsetAt = (millis: number, timeZone: string) => {
  const there = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium" }).format(millis).replace(" ", "T")
  return Date.parse(`${there}Z`) - Math.floor(millis / 1000) * 1000
}

/** When the month ends there, as `2027-01-01T05:00:00.000Z`. */
export const endOfMonth = (now: number, timeZone: string): Time => {
  const there = new Date(now + offsetAt(now, timeZone))
  const [year, month] = [there.getUTCFullYear(), there.getUTCMonth() + 1]
  const wanted = Date.parse(`${month === 12 ? year + 1 : year}-${twoDigits(month === 12 ? 1 : month + 1)}-01T00:00:00Z`)
  return Time.make(new Date(wanted - offsetAt(wanted - offsetAt(wanted, timeZone), timeZone)).toISOString())
}

/** The tokens of one request. `in` is what was neither read from the cache nor written in it. */
export interface UsedNow {
  readonly in: number
  readonly cached: number
  readonly written: number
  readonly out: number
}

/** `longest` is of whoever adds several requests: how many tokens went at most into one of them. */
export const costOfRequest = ({ cached, in: input, out, written }: UsedNow, price: ModelPrice, longest = input + cached + written): number => {
  const rates = ratesFor(price, longest)
  return (input * rates.input + cached * (rates.cached ?? rates.input) + written * (rates.written ?? rates.input) + out * rates.output) / 1_000_000
}

/** What is said, in the place of the code of a provider, of an account that its month closed. */
export const monthIsReached = "monthly_usd"

/** An account with a key has the most that it may spend. A plan has none. */
export type Key = Account & { readonly monthly_usd: number }
export const isKey = (account: Account): account is Key => account.monthly_usd !== undefined

/** Closed by its month, and not by its provider: then only the end of the month or the owner opens it. */
export const isHeldByMonth = (state: AccountStateRow | undefined, month: AccountWindowRow | undefined) =>
  state?.state === "spent" && state.resets_at !== null && month?.source === "counted" && state.resets_at === month.resets_at

export const monthRow = (account: AccountId) => ({ account, window: months.all, source: "counted" })

export interface MonthNow {
  readonly spent: number
  readonly most: number
  readonly until: Time
  /** Its roles wait. */
  readonly isReached: boolean
}

const counted = (account: AccountId, window: string, amount: number, until: Time, at: Time): AccountWindowRow => ({
  account, window, minutes: null, used_percent: null, amount, currency: "USD", resets_at: until, read_at: at, source: "counted", error: null
})

const add = Effect.fnUntraced(function*(tx: Writes<MachineTables>, account: AccountId, window: string, usd: number, timeZone: string) {
  const row = yield* tx.row("account_window", { account, window, source: "counted" })
  const isSame = row?.resets_at != null && Date.parse(row.resets_at) > Date.parse(tx.at)
  const until = isSame ? row.resets_at! : endOfMonth(Date.parse(tx.at), timeZone)
  const spent = (isSame ? row.amount ?? 0 : 0) + usd
  // Whoever looks each minute does not wake the others
  if (!isSame || usd > 0) yield* tx.put("account_window", counted(account, window, spent, until, tx.at))
  return { before: row, spent, until }
})

/**
 * Adds what was spent now, and opens or closes the account as its month says. With nothing spent it follows the clock and
 * the file: a month that began, and a limit that the owner changed.
 */
export const keepMonth = Effect.fnUntraced(function*({ id, monthly_usd: most }: Key, spent: { readonly usd: number; readonly isSearch?: boolean } = { usd: 0 }) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return yield* (yield* MachineStore).transaction((tx) =>
    Effect.gen(function*() {
      const month = yield* add(tx, id, months.all, spent.usd, timeZone)
      if (spent.isSearch === true) yield* add(tx, id, months.searches, spent.usd, timeZone)
      else if (month.before?.resets_at !== month.until) yield* tx.remove("account_window", { account: id, window: months.searches })
      const state = yield* tx.row("account_state", { account: id })
      const isReached = month.spent >= most
      const wasHeld = isHeldByMonth(state, month.before)
      if (isReached && !(wasHeld && state?.resets_at === month.until)) {
        yield* tx.put("account_state", { ...(state ?? newState(id)), state: "spent", resets_at: month.until, next_try_at: month.until })
      } else if (!isReached && wasHeld) {
        // Nobody asked its provider since then
        yield* tx.put("account_state", { ...state!, state: "unknown", resets_at: null, next_try_at: null })
      }
      return { spent: month.spent, most, until: month.until, isReached } satisfies MonthNow
    }))
})

const notAKey = (id: AccountId, provider: string) =>
  new Refused({
    rule: "not-a-key",
    says: `${id} is a plan of ${provider}, and a plan has no monthly limit in mstack`,
    satisfy: "Name an account with a key: `mstack account list` says which ones have one"
  })

/** The account of a key, as the file has it. */
export const keyNamed = Effect.fnUntraced(function*(accounts: ReadonlyArray<Account>, id: AccountId) {
  const found = accounts.find((one) => one.id === id)
  if (found !== undefined && isKey(found)) return found
  return yield* found === undefined
    ? new Refused({
      rule: "not-a-key",
      says: `accounts.yaml has no ${id}`,
      satisfy: `Name one that it has: ${accounts.filter(isKey).map((one) => one.id).join(", ") || "it has no key, and the owner opens one with `mstack account add`"}`
    })
    : notAKey(id, found.provider)
})

/** The file with another limit for a key. */
export const withMonthly = (accounts: Accounts, id: AccountId, monthly_usd: number): Accounts => ({
  ...accounts,
  accounts: accounts.accounts.map((one) => one.id === id ? { ...one, monthly_usd } : one)
})

