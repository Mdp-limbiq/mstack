import { Effect, Layer } from "effect"
import { busyOf } from "../admission/fits.ts"
import { readLine } from "../admission/line.ts"
import { Place } from "../program/place.ts"
import { readOpened } from "../records/machine-files.ts"
import { accountOf, poolsOf, providerOf, saidPools } from "../records/opened.ts"
import { Refused, Unavailable } from "../schema/errors.ts"
import type { AccountId, ProviderId } from "../schema/ids.ts"
import { Accounts, Credentials } from "../services/accounts.ts"
import { Files, Locks, Processes } from "../services/platform.ts"
import { MachineStore } from "../services/store.ts"
import { changeAccounts } from "./file.ts"
import { loadReader, readRows } from "./left.ts"
import type { LoadReader } from "./left.ts"
import { isHeldByMonth, monthRow } from "./monthly.ts"
import { afterTurn, newState, openState } from "./state.ts"

const make = (load: LoadReader) =>
  Effect.gen(function*() {
    const machine = yield* MachineStore
    const given = Effect.provideContext(yield* Effect.context<Files | Locks | Place | Processes | Credentials>())
    const opened = readOpened.pipe(given)

    const accountNamed = Effect.fnUntraced(function*(id: AccountId) {
      const all = yield* opened
      const account = all.accounts.accounts.find((one) => one.id === id)
      if (account === undefined) {
        return yield* new Refused({
          rule: "no-such-account",
          says: `accounts.yaml has no ${id}`,
          satisfy: `Name one that it has: ${all.accounts.accounts.map((one) => one.id).join(", ") || "it has none, and the owner opens one with `mstack account add`"}`
        })
      }
      return { account, provider: yield* Effect.fromResult(providerOf(all, account.provider)) }
    })
    const stateOf = (account: AccountId) => Effect.map(machine.row("account_state", { account }), (row) => row ?? newState(account))
    const windowsOf = (account: AccountId) => machine.rows("account_window", { account }, { order: ["window"] })

    return Accounts.of({
      file: Effect.map(opened, ({ accounts }) => accounts),
      change: (edit) =>
        Effect.flatMap(
          Effect.context<Effect.Services<ReturnType<typeof edit>>>(),
          (own) => changeAccounts(({ accounts }) => Effect.provideContext(edit(accounts), own)).pipe(given)
        ),
      providers: Effect.map(opened, ({ providers }) => providers),
      provider: (id: ProviderId) => Effect.flatMap(opened, (all) => Effect.fromResult(providerOf(all, id))),
      ofPool: (project, pool) =>
        Effect.gen(function*() {
          const all = yield* opened
          const pools = poolsOf(all, project)
          const account = pools.includes(pool) ? accountOf(all, project, pool) : undefined
          return account ?? (yield* new Refused({
            rule: "pool-not-open",
            says: `the pool ${pool} is not open for ${project}`,
            satisfy: `${saidPools(pools)}. The owner opens another with \`mstack account add\` or \`mstack account pool\``
          }))
        }),
      now: (id) =>
        Effect.gen(function*() {
          const { account, provider } = yield* accountNamed(id)
          return { account, provider, state: yield* stateOf(id), windows: yield* windowsOf(id) }
        }),
      turnEnded: (id, end) =>
        Effect.gen(function*() {
          const { provider } = yield* accountNamed(id).pipe(
            Effect.catchTags({
              Refused: (error) => Effect.fail(new Unavailable({ needs: id, says: error.says })),
              FileFailed: (error) => Effect.fail(new Unavailable({ needs: error.path, says: error.why }))
            })
          )
          yield* machine.transaction((tx) =>
            Effect.gen(function*() {
              const row = (yield* tx.row("account_state", { account: id })) ?? newState(id)
              const busy = busyOf(yield* readLine(tx, Date.parse(tx.at)), id)
              const next = afterTurn(row, end, tx.at, provider.spent.ask_again_minutes, busy)
              // Its last answers are good, and they do not open what the owner's limit closed
              const isHeld = end._tag === "Good" && isHeldByMonth(row, yield* tx.row("account_window", monthRow(id)))
              yield* tx.put("account_state", isHeld ? { ...row, places: next.places, seen_at: tx.at } : next)
            }))
        }),
      opened: (id) =>
        machine.transaction((tx) =>
          Effect.gen(function*() {
            const row = (yield* tx.row("account_state", { account: id })) ?? newState(id)
            if (isHeldByMonth(row, yield* tx.row("account_window", monthRow(id)))) return
            yield* tx.put("account_state", openState(row, tx.at))
          })),
      readLeft: (id) =>
        Effect.gen(function*() {
          const { account, provider } = yield* accountNamed(id)
          const rows = yield* readRows(load, account, provider, yield* windowsOf(id)).pipe(given)
          yield* machine.transaction((tx) =>
            Effect.gen(function*() {
              // What mstack counts by itself is of another writer
              if (provider.left !== null) yield* tx.remove("account_window", { account: id, source: provider.left.source })
              yield* Effect.forEach(rows, (row) => tx.put("account_window", row), { discard: true })
              yield* tx.update("account_state", { account: id }, { ask_at: null })
            }))
          return yield* windowsOf(id)
        })
    })
  })

/** `load` finds the reader of a source. A test gives its own. */
export const layerAccountsWith = (load: LoadReader) => Layer.effect(Accounts, make(load))

export const layerAccounts = layerAccountsWith(loadReader)
