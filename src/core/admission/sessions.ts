import { Clock, Effect, Schema } from "effect"
import { Address } from "../schema/address.ts"
import type { WaitsFor } from "../schema/duties.ts"
import { Positive, Uuid } from "../schema/ids.ts"
import type { AccountId } from "../schema/ids.ts"
import type { ProcessId } from "../services/platform.ts"
import { Place } from "../program/place.ts"
import { MachineStore } from "../services/store.ts"
import { randomUUID } from "node:crypto"
import type { Computer } from "./computer.ts"
import { holds } from "./fits.ts"
import { isMine, thisProject } from "./here.ts"
import { keepTurn, readLine, removeTurnsOf, turnName } from "./line.ts"
import type { Waiting } from "./line.ts"
import { defaults } from "../settings.ts"

// What the supervisor of a project does with the places of its sessions, beside asking for them.

/**
 * How many of the turns of this process wait inside a tool of mstack, in each account: they call no model, so their place is
 * of others meanwhile. When they go on they have it again, also when that is one too many: the next ones wait.
 */
export const letRest = Effect.fnUntraced(function*(me: ProcessId, resting: ReadonlyMap<AccountId, number>) {
  const machine = yield* MachineStore
  const changes = (line: Effect.Success<ReturnType<typeof readLine>>) => {
    const mine = new Set<string>(line.slots.filter(isMine(me)).map(({ id }) => id))
    const byAccount = Map.groupBy(line.turns.filter(({ slot }) => mine.has(slot)), ({ account }) => account)
    return [...byAccount].flatMap(([account, turns]) => {
      const wanted = Math.min(turns.length, resting.get(account) ?? 0)
      // The ones that rest already stay so
      return turns.sort((a, b) => Number(b.rests) - Number(a.rests) || (a.name < b.name ? -1 : 1))
        .flatMap(({ name, rests }, at) => rests === at < wanted ? [] : [{ name, rests: !rests }])
    })
  }
  if (changes(yield* readLine(machine, yield* Clock.currentTimeMillis)).length === 0) return
  yield* machine.transaction((tx) =>
    Effect.gen(function*() {
      const now = Date.parse(tx.at)
      yield* Effect.forEach(changes(yield* readLine(tx, now)), ({ name, rests }) => keepTurn(tx, now, name, rests), { discard: true })
    })
  )
})

/** The place of a turn that did not wait for one: dsh began it, with a task of an hour or the next round of a goal. */
export const countTurn = Effect.fnUntraced(function*(me: ProcessId, account: AccountId, rules = defaults.admission) {
  const machine = yield* MachineStore
  const project = yield* thisProject
  const id = Uuid.make(randomUUID())
  yield* Effect.acquireRelease(
    machine.transaction((tx) =>
      Effect.gen(function*() {
        yield* tx.insert("slot", { id, project, purpose: "session", weight: Positive.make(rules.session_mib), port_base: null, pid: me.pid, pid_started_at: me.startedAt, at: tx.at })
        yield* keepTurn(tx, Date.parse(tx.at), turnName(account, id), false)
      })
    ),
    () =>
      Effect.ignore(machine.transaction((tx) =>
        Effect.gen(function*() {
          yield* removeTurnsOf(tx, yield* readLine(tx, Date.parse(tx.at)), new Set([id]))
          yield* tx.remove("slot", { id })
        })))
  )
})

/** Whether a turn of this project that waits could have its place now. The one that asks for it is the supervisor. */
export const turnCanStart = Effect.fnUntraced(function*(computer: Computer, rules = defaults.admission) {
  const machine = yield* MachineStore
  const project = yield* thisProject
  const line = yield* readLine(machine, yield* Clock.currentTimeMillis)
  const mine = line.waiting.filter((one): one is Waiting & { readonly purpose: "session" } => one.purpose === "session" && one.project === project)
  if (mine.length === 0) return false
  const now = { memory: yield* computer.memory, load: yield* computer.load }
  for (const one of mine) {
    const account = yield* machine.row("account_state", { account: one.account! })
    if (account?.state === "spent") continue
    if (holds(line, { ...one, runs: 0 }, one.name, { ...now, account }, rules) === undefined) return true
  }
  return false
})

const isAddress = Schema.is(Address)

export interface WaitingNow extends Pick<Waiting, "purpose" | "account" | "class" | "since" | "says"> {
  /** The address of a turn, when who asked for it said it. */
  readonly who: Address | null
  readonly waits_for: WaitsFor
}

/** What of this project waits for a place of the computer, and why, the oldest first. For `status`, that needs no admission. */
export const waitsForPlace = Effect.gen(function*() {
  // A folder that is no project of the list is asked too, and its name may be one that no project can have
  const { name: project } = yield* (yield* Place).project
  const { waiting } = yield* readLine(yield* MachineStore, yield* Clock.currentTimeMillis)
  return waiting.filter((one) => one.project === project)
    .sort((a, b) => a.since < b.since ? -1 : a.since > b.since ? 1 : a.name < b.name ? -1 : 1)
    .map(({ account, asker, class: its, purpose, says, since, waits_for }): WaitingNow => ({
      purpose, account, who: purpose === "session" && isAddress(asker) ? asker : null, class: its, since, waits_for, says
    }))
})
