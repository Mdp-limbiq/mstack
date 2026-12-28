import { Clock, Effect, Stream } from "effect"
import { Place } from "../program/place.ts"
import { Text } from "../schema/ids.ts"
import type { ServeRow } from "../schema/tables/index.ts"
import { Admission } from "../services/admission.ts"
import { Jobs } from "../services/host.ts"
import { Files, Processes } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { lookIfNobodyDid, runProduct } from "./run.ts"
import { cloneOf, hasEnded, liveStates, ownFolder } from "./sides.ts"

// What the supervisor looks at, each time that something is written and every few seconds: a process that ends writes
// nothing, and the memory of the computer does not either.

/** Another one for each time that it is asked: one that is ending still has the name of before. */
const jobOf = ({ asked_at, change, side }: ServeRow) => `serve ${change} ${side} ${asked_at}`

const startWanted = Effect.gen(function*() {
  const jobs = yield* Jobs
  for (const row of yield* (yield* Store).rows("serve", { state: "wanted" }, { order: ["asked_at"] })) {
    const work = Effect.provideContext(runProduct(row), yield* Effect.context<Effect.Services<ReturnType<typeof runProduct>>>())
    // dsh has a limit of jobs, and the end of any of them is written: then this one is looked at again
    yield* jobs.start(jobOf(row), work).pipe(
      Effect.catch(({ message }) => Effect.logWarning(`the product of ${row.change} does not start yet: ${message}`))
    )
  }
})

/** One that no job has is of a dsh that ended. Its process may have outlived it. It is not started again. */
const settleLost = Effect.gen(function*() {
  const store = yield* Store
  const processes = yield* Processes
  const rows = yield* store.rows("serve", { state: { in: ["starting", "ready", "stopping"] } })
  if (rows.length === 0) return
  const running = new Set((yield* (yield* Jobs).running).map(({ name }) => name))
  for (const row of rows.filter((one) => !running.has(jobOf(one)))) {
    const { asked_at, change, end_reason, pid, pid_started_at, side } = row
    if (pid !== null && pid_started_at !== null) yield* processes.endGroup({ pid, startedAt: pid_started_at }, "10 seconds")
    const seen = yield* lookIfNobodyDid(row)
    yield* store.transaction((tx) =>
      tx.update("serve", { change, side, asked_at, state: { in: liveStates } }, {
        ...seen,
        state: "stopped",
        pid: null,
        pid_started_at: null,
        ended_at: tx.at,
        end_reason: end_reason ?? Text.make("dsh ended")
      })
    )
  }
})

const ofMemory = Text.make("the computer was short of memory")
/** What the memory takes to be said again after one ended. */
const rest = 30_000

/** One at a time, the one that was asked for longest ago. The sessions at rest come after all of these. */
const stopForMemory = Effect.gen(function*() {
  const store = yield* Store
  if (!(yield* (yield* Admission).tight)) return
  if ((yield* store.row("serve", { state: "stopping" })) !== undefined) return
  const last = yield* store.row("serve", { end_reason: ofMemory, state: "stopped" }, { order: ["-ended_at"] })
  if (last?.ended_at != null && (yield* Clock.currentTimeMillis) - Date.parse(last.ended_at) < rest) return
  const row = yield* store.row("serve", { state: { in: ["starting", "ready"] } }, { order: ["asked_at"] })
  if (row === undefined) return
  const { asked_at, change, side } = row
  yield* store.transaction((tx) =>
    tx.update("serve", { change, side, asked_at, state: { in: ["starting", "ready"] } }, { state: "stopping", end_reason: ofMemory })
  )
})

/** The log and the home of one that ended go with its clone. */
const removeLeft = Effect.gen(function*() {
  const store = yield* Store
  const files = yield* Files
  const { path: project } = yield* (yield* Place).project
  for (const row of yield* store.rows("serve", { state: { in: ["stopped", "failed"] }, log_path: { not: null } })) {
    const { asked_at, change, side } = row
    const its = yield* store.row("change", { name: change })
    if (its !== undefined && !hasEnded(its) && (yield* files.info(yield* cloneOf(its, side))) !== undefined) continue
    yield* files.remove(ownFolder(project, row).root)
    yield* store.transaction((tx) => tx.update("serve", { change, side, asked_at, state: { in: ["stopped", "failed"] } }, { log_path: null }))
  }
})

/** One look at all of it. */
export const lookOnce = Effect.gen(function*() {
  yield* settleLost
  yield* stopForMemory
  yield* removeLeft
  yield* startWanted
})

/** Less than the ten that a product has at any other time: dsh gives five to its plugins and exits, and then nobody would end it. */
const beforeDsh = "3 seconds"

/** When dsh ends. Their jobs are not under this one, and dsh does not wait for the end of a job. */
const stopAll = Effect.gen(function*() {
  const store = yield* Store
  const processes = yield* Processes
  yield* store.transaction((tx) =>
    tx.update("serve", { state: { in: ["wanted", "starting", "ready"] } }, { state: "stopping", end_reason: Text.make("dsh ended") })
  )
  yield* Effect.forEach(yield* store.rows("serve", { state: "stopping" }), ({ pid, pid_started_at }) =>
    pid === null || pid_started_at === null ? Effect.void : processes.endGroup({ pid, startedAt: pid_started_at }, beforeDsh), { concurrency: "unbounded", discard: true })
  // One that was wanted, and that no job had yet
  yield* settleLost
  yield* store.waitFor(Effect.map(store.row("serve", { state: { in: liveStates } }), (row) => row === undefined ? true : undefined))
}).pipe(Effect.interruptible, Effect.timeoutOption("4500 millis"), Effect.ignore)

/** Without end. */
export const serveProducts = Effect.gen(function*() {
  const store = yield* Store
  // The products of a dsh that was killed. With them their places are free, and the next look of the admission sees it
  yield* settleLost
  const beats = Stream.fromEffectRepeat(Effect.sleep("5 seconds"))
  yield* Stream.runForEach(Stream.merge(Stream.map(store.changes, () => undefined), beats), () => lookOnce)
}).pipe(Effect.onInterrupt(() => stopAll))
