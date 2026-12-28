// What `supervise` sees of dsh, without dsh: a program that says that it is alive, and does what it is asked in the files.
//   node acts-as-dsh.ts <project> <home of mstack> [slow]
// Slow, it is not quiet until a test writes `may-be-quiet`, and does not go on after that until there is `may-go-on`.
import { Effect, Schedule } from "effect"
import { join } from "node:path"
import { layerStoresOf } from "../../../../test/path/layer.ts"
import { Place } from "../../../core/program/place.ts"
import { Files, Processes } from "../../../core/services/platform.ts"
import { Store } from "../../../core/services/store.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { modeNow, modeWanted, tellMode } from "../wanted.ts"

const [project, mstackHome, slow] = process.argv.slice(2)

const program = Effect.gen(function*() {
  const store = yield* Store
  const me = yield* (yield* Processes).identify(process.pid)
  yield* Place
  const files = yield* Files
  const waitFor = (name: string) =>
    Effect.andThen(
      store.transaction((tx) => tx.event({ actor: "test", kind: "session.asked", subject: "dsh", data: { waits: name } })),
      Effect.repeat(files.info(join(project!, name)), { until: (info) => info !== undefined, schedule: Schedule.spaced("50 millis") })
    )
  const pass = Effect.gen(function*() {
    yield* store.transaction((tx) =>
      tx.put("service", { name: "dsh", port: null, pid: process.pid, pid_started_at: me?.startedAt ?? null, seen_at: tx.at }))
    const [wanted, now] = [yield* modeWanted, yield* modeNow]
    if (slow !== undefined && wanted === "stop" && now === "run") {
      yield* waitFor("may-be-quiet")
      yield* tellMode("stop")
      return yield* waitFor("may-go-on")
    }
    yield* tellMode(wanted)
  })
  yield* Effect.repeat(pass, Schedule.spaced("200 millis"))
})

await Effect.runPromise(program.pipe(Effect.provide(layerStoresOf({ mstackHome: mstackHome!, project: project! })), Effect.provide(layerSystem)))
