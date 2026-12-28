import { Effect, Layer } from "effect"
import { join } from "node:path"
import { layer as layerFiles } from "../../platform/files.ts"
import { Place } from "../program/place.ts"
import type { Unavailable } from "../schema/errors.ts"
import type { Uuid } from "../schema/ids.ts"
import type { CallRow, machineTables } from "../schema/tables/index.ts"
import { CallLog } from "../services/call-log.ts"
import { Files } from "../services/platform.ts"
import { MachineStore, Store } from "../services/store.ts"
import type { Reads, StoreOf, Writes } from "../services/store.ts"
import { layerMachineStore, layerStore, stateFolder } from "./index.ts"

// The tables `call` and `failure`, that are the same in the two stores.

type Tables = Pick<typeof machineTables, "call" | "failure">

const firstResult = (store: Reads<Tables>, request_id: Uuid) =>
  Effect.map(
    store.row("call", { request_id, output: { not: null } }),
    (row) => row === undefined || row.output === null ? undefined : { ...row, output: row.output }
  )

/** `besides`: the first result of an id that is not in this store. */
const callLogOf = (
  store: StoreOf<Tables, Writes<Tables>>,
  besides: (requestId: Uuid) => Effect.Effect<(CallRow & { readonly output: string }) | undefined, Unavailable>
) =>
  CallLog.of({
    find: Effect.fnUntraced(function*(requestId) {
      return (yield* firstResult(store, requestId)) ?? (yield* besides(requestId))
    }),
    keep: (call) =>
      store.transaction(Effect.fnUntraced(function*(tx) {
        if ((yield* firstResult(tx, call.request_id)) === undefined) yield* tx.put("call", { ...call, at: tx.at })
      })),
    end: ({ failure, ...call }) =>
      store.transaction(Effect.fnUntraced(function*(tx) {
        const { input_hash, request_id, seconds } = call
        const fingerprint = failure?.fingerprint ?? null
        if ((yield* firstResult(tx, request_id)) === undefined) {
          yield* tx.put("call", { ...call, failure: fingerprint, output: null, at: tx.at })
        } else {
          // With another input it is the result of another call, and this one leaves only what broke
          yield* tx.update("call", { request_id, input_hash }, { seconds, failure: fingerprint })
        }
        if (failure === null) return
        const before = yield* tx.row("failure", { fingerprint: failure.fingerprint })
        yield* before === undefined
          ? tx.insert("failure", { ...failure, first_at: tx.at, last_at: tx.at, count: 1 })
          : tx.update("failure", { fingerprint: failure.fingerprint }, { last_at: tx.at, count: before.count + 1 })
      }))
  })

/** To open it would make it. */
const machineIsThere = Effect.gen(function*() {
  const { mstackHome } = yield* Place
  return (yield* (yield* Files).info(join(mstackHome, "machine.db"))) !== undefined
})

/**
 * `init` begins with no project and ends with one, so the first result of its id is in the store of the computer. The other
 * ones of a project are in its own, that already said that it has none: if the one of the computer is not there or cannot be
 * used, the call goes on.
 */
const inProject = Layer.effect(CallLog, Effect.gen(function*() {
  const outside = yield* Effect.context<Place | Files>()
  return callLogOf(yield* Store, Effect.fnUntraced(function*(requestId) {
    if (!(yield* machineIsThere)) return undefined
    return yield* Effect.flatMap(MachineStore, (store) => firstResult(store, requestId)).pipe(Effect.provide(layerMachineStore))
  }, Effect.catchTag(["FileFailed", "Unavailable"], () => Effect.undefined), Effect.provideContext(outside)))
})).pipe(Layer.provide(layerStore))

/** `unseen`: why the store that may have the call was not read. To say that there is none would do again what may be done. */
const inMachine = (unseen?: Unavailable) => {
  const none = () => unseen === undefined ? Effect.undefined : Effect.fail(unseen)
  return Layer.effect(CallLog, Effect.map(MachineStore, (store) => callLogOf(store, none))).pipe(
    Layer.provide(layerMachineStore),
    // One that was never made has no call, so what it cannot do is only to keep this one
    Layer.catchTag("Unavailable", (why) =>
      Layer.effect(CallLog, machineIsThere.pipe(
        Effect.catchTag("FileFailed", () => Effect.succeed(true)),
        Effect.flatMap((isThere) => isThere
          ? Effect.fail(why)
          : Effect.succeed(CallLog.of({ find: none, keep: () => Effect.fail(why), end: () => Effect.fail(why) })))
      )))
  )
}

const layerCallLog = Layer.unwrap(Effect.gen(function*() {
  const { host, path } = yield* (yield* Place).project
  if (host !== null) return inMachine()
  const files = yield* Files
  return inProject.pipe(Layer.catchTag("Unavailable", (why) =>
    Layer.unwrap(files.info(join(stateFolder(path), "state.db")).pipe(
      Effect.map((kept) => inMachine(kept === undefined ? undefined : why)),
      Effect.catchTag("FileFailed", () => Effect.succeed(inMachine(why)))
    ))))
}).pipe(
  Effect.catchTag("Misused", () => Effect.succeed(inMachine())),
  Effect.catchTag("Unavailable", (why) => Effect.succeed(inMachine(why)))
))

export default layerCallLog.pipe(Layer.provide(layerFiles))
