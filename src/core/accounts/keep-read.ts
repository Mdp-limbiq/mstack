import { Clock, Effect } from "effect"
import { Time } from "../schema/ids.ts"
import type { AccountId } from "../schema/ids.ts"
import type { AccountStateRow, AccountWindowRow } from "../schema/tables/index.ts"
import { Accounts } from "../services/accounts.ts"
import { MachineStore } from "../services/store.ts"

// When what is left of an account is read, and by which of the projects of the computer.

const minute = 60_000
const every = 10 * minute

/** The last time that somebody asked its source, also when it did not answer. */
const lastRead = (windows: ReadonlyArray<AccountWindowRow>) =>
  Math.max(-Infinity, ...windows.flatMap(({ read_at, source }) => (source === "counted" || read_at === null ? [] : [Date.parse(read_at)])))

/** Its week, or its hours, began again since then. */
const restarted = (windows: ReadonlyArray<AccountWindowRow>, read: number, now: number) =>
  windows.some(({ resets_at, source }) => source !== "counted" && resets_at !== null && Date.parse(resets_at) <= now && Date.parse(resets_at) > read)

/** `tried`: when this supervisor asked for the last time. A source that fails keeps the hour of its last figure. */
const isDue = (state: AccountStateRow | undefined, windows: ReadonlyArray<AccountWindowRow>, tried: number, now: number, isUsed: boolean) => {
  const read = lastRead(windows)
  const last = Math.max(read, tried)
  if (now - last < minute) return false
  if (state?.ask_at != null) return true
  return isUsed && (now - last >= every || restarted(windows, last, now))
}

/** The answer to `--fresh` when it was read less than a minute ago: what there is, is new. */
const answered = Effect.fnUntraced(function*(id: AccountId, state: AccountStateRow | undefined) {
  if (state?.ask_at == null) return
  yield* (yield* MachineStore).transaction((tx) => tx.update("account_state", { account: id, ask_at: state.ask_at }, { ask_at: null }))
})

/**
 * One look. `used` is asked only when there is one that may be due: the accounts that something owed uses or waits for. The
 * ones that somebody asks for are read all the same.
 */
export const readWhatIsDue = Effect.fnUntraced(function*<E, R>(tried: Map<AccountId, number>, used: Effect.Effect<ReadonlySet<AccountId>, E, R>) {
  const accounts = yield* Accounts
  const machine = yield* MachineStore
  const providers = new Map((yield* accounts.providers).map((one) => [one.id, one]))
  const all = (yield* accounts.file).accounts.filter(({ provider }) => providers.get(provider)?.left != null).map(({ id }) => id)
  const look = (id: AccountId, isUsed: boolean) =>
    Effect.gen(function*() {
      const now = yield* Clock.currentTimeMillis
      const state = yield* machine.row("account_state", { account: id })
      const windows = yield* machine.rows("account_window", { account: id })
      const due = isDue(state, windows, tried.get(id) ?? -Infinity, now, isUsed)
      if (!due && state?.ask_at != null && now - Math.max(lastRead(windows), tried.get(id) ?? -Infinity) < minute) yield* answered(id, state)
      return due
    })

  const maybe = yield* Effect.filter(all, (id) => look(id, true))
  if (maybe.length === 0) return
  const its = yield* used
  for (const id of maybe) {
    if (!(yield* look(id, its.has(id)))) continue
    // The supervisor of another project may be reading it
    yield* Effect.scoped(Effect.andThen(
      machine.lease(`read-left/${id}`, "2 minutes"),
      Effect.gen(function*() {
        if (!(yield* look(id, its.has(id)))) return
        tried.set(id, yield* Clock.currentTimeMillis)
        yield* accounts.readLeft(id)
      })
    )).pipe(Effect.catchTag("LeaseTaken", () => Effect.void))
  }
})

/** More than one request lasts: who took it may be killed in the middle. */
const tryLasts = 2 * minute

/**
 * Whether it is time to ask again a spent account whose provider said no hour. Only one supervisor of the computer gets it,
 * and no role begins a turn with it meanwhile: the next time is written before anybody asks.
 */
export const takeTry = Effect.fnUntraced(function*(id: AccountId) {
  return yield* (yield* MachineStore).transaction((tx) =>
    Effect.gen(function*() {
      const now = Date.parse(tx.at)
      const row = yield* tx.row("account_state", { account: id, state: "spent", resets_at: null })
      if (row === undefined || (row.next_try_at !== null && Date.parse(row.next_try_at) > now)) return false
      yield* tx.update("account_state", { account: id }, { next_try_at: Time.make(new Date(now + tryLasts).toISOString()) })
      return true
    }))
})

/** The request said nothing of its quota. The first role that waits for it may begin, and its turn will say it. */
export const leaveTry = (id: AccountId) =>
  Effect.flatMap(MachineStore, (machine) =>
    machine.transaction((tx) => tx.update("account_state", { account: id, state: "spent", resets_at: null }, { next_try_at: tx.at })))

/** In how many milliseconds the next one of those is due. */
export const nextTry = Effect.gen(function*() {
  const now = yield* Clock.currentTimeMillis
  const rows = yield* (yield* MachineStore).rows("account_state", { state: "spent", resets_at: null })
  return Math.min(minute, ...rows.map(({ next_try_at }) => Math.max(1000, next_try_at === null ? 0 : Date.parse(next_try_at) - now)))
})
