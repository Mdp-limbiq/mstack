import { Effect } from "effect"
import { join } from "node:path"
import { newState } from "../../../src/core/accounts/state.ts"
import { parseDutyId } from "../../../src/core/schema/duties.ts"
import { AccountId, ChangeName, Time } from "../../../src/core/schema/ids.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { MachineStore, Store } from "../../../src/core/services/store.ts"
import { textOf, wantedPath } from "../../../src/dsh/supervisor/wanted.ts"
import { confirm, ctoThatReads, first, isGeneralCto, recordsOf, workersOf } from "../../path/case.ts"
import { layerStoresOf } from "../../path/layer.ts"
import { gate, makeModelServer, say } from "../../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../../support/world.ts"
import { startTrial, until } from "./dsh.ts"
import type { Rows } from "./rows.ts"

// The whole supervisor of mstack, with the package beside it: a writer is cut while its model answers.

/** How things are when dsh starts again. */
export type When =
  /** Nothing stops it: mstack gives the writer its work again. */
  | "it goes on"
  | "the project is paused"
  | "the account is spent"
  /** The writer came back twice for less than a minute, and dsh ended with it. */
  | "it fell twice"

const address = `writer/${first.change}` as const
const account = AccountId.make("main")
const ofTheWriter = { change: ChangeName.make(first.change), role: "writer" } as const

const prepare = Effect.fnUntraced(function*(project: string, when: When) {
  const store = yield* Store
  if (when === "the project is paused") yield* (yield* Files).write(wantedPath(project), textOf("pause"))
  if (when === "the account is spent") {
    const later = Time.make(new Date(Date.now() + 3_600_000).toISOString())
    yield* (yield* MachineStore).transaction((tx) => tx.put("account_state", { ...newState(account), state: "spent", resets_at: later, next_try_at: later }))
  }
  if (when === "it fell twice") {
    const row = yield* store.row("session", ofTheWriter)
    if (row === undefined) return yield* Effect.die(new Error("there is no session of the writer"))
    // As `recover` and `sessionOf` leave them
    for (const kind of ["session.resumed", "session.fell", "session.resumed"] as const) {
      yield* store.transaction((tx) => tx.event({ actor: "supervisor", kind, subject: row.address, data: { session: row.id, address: row.address } }))
    }
  }
})

/** What `prepare` put is taken away, with dsh running. */
const lift = Effect.fnUntraced(function*(project: string, when: When) {
  if (when === "the project is paused") yield* (yield* Files).write(wantedPath(project), textOf("run"))
  if (when === "the account is spent") yield* (yield* MachineStore).transaction((tx) => tx.put("account_state", newState(account)))
})

/** What mstack wrote when it did not give the writer its work, and only then. Undefined: it did not get there, or it gave it. */
const whyNot = Effect.gen(function*() {
  const store = yield* Store
  const duties = (yield* store.rows("duty_state", {})).filter(({ duty }) => parseDutyId(duty).address === address)
  const passed = duties.find(({ passed_to }) => passed_to !== null)
  if (passed !== undefined) return `it passed its duty to ${passed.passed_to}`
  // A duty waits for its account also when somebody else has its only place
  const isSpent = (yield* (yield* MachineStore).row("account_state", { account }))?.state === "spent"
  if (isSpent && duties.some(({ waits_for }) => waits_for === "account")) return "the duty waits for the account"
  // The pause is written before what was cut is marked
  const isMarked = (yield* store.row("session", { ...ofTheWriter, state: "idle", end_reason: "cut" })) !== undefined
  if (isMarked && (yield* store.row("event", { kind: "service.paused" })) !== undefined) return "it is paused"
  return undefined
})

export const cutWhole = Effect.fnUntraced(function*(rows: Rows, when: When) {
  const world = yield* makeWorld({ inside: outsideTemporary, records: recordsOf(first) })
  const answering = gate()
  const askedAgain = gate()
  let isCut = false
  const [writer] = workersOf(first, join(world.project, "outside.txt"))
  const model = yield* makeModelServer({
    sessions: [
      { name: "general-cto", match: isGeneralCto, turns: ctoThatReads([first]) },
      { ...writer!, turns: () => say("Nobody hears this", { hold: isCut ? askedAgain : answering }) }
    ]
  })
  return yield* Effect.gen(function*() {
    const store = yield* Store
    const one = yield* startTrial(world, model.url, { rows })
    yield* confirm(world, first)
    yield* one.unlessItEnds(answering.arrived)
    yield* one.kill
    isCut = true
    yield* prepare(world.project, when)
    const before = model.requestsOf(address).length

    const two = yield* startTrial(world, model.url, { rows })
    const cut = yield* store.row("session", ofTheWriter)
    const its = cut!.id
    const itsLines = () => two.did().filter(({ session }) => session === its)
    const read = Effect.gen(function*() {
      const asked = model.requestsOf(address).length - before
      const sessions = yield* store.rows("session", ofTheWriter)
      return { asked, sessions: sessions.map(({ end_reason, id, state }) => ({ isTheOne: id === its, state, end_reason })) }
    })
    // The end of the turn of the package says nothing of mstack, that may not have looked yet
    const given = Effect.as(askedAgain.arrived, undefined)
    const held = yield* two.unlessItEnds(Effect.raceFirst(store.waitFor(whyNot), given))
    if (rows.config?.policy === "resume") yield* two.unlessItEnds(until(() => itsLines().some(({ what }) => what === "end") || undefined))
    const seen = { did: itsLines(), listed: two.listed(its), held, ...yield* read }
    if (when !== "the project is paused" && when !== "the account is spent") return seen
    yield* lift(world.project, when)
    yield* two.unlessItEnds(given)
    return { ...seen, lifted: yield* read }
  }).pipe(Effect.provide(layerStoresOf(world)))
}, Effect.scoped)
