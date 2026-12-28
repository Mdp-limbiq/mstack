import { Cause, Effect, FiberMap, Queue, Schedule } from "effect"
import type { Place } from "../core/program/place.ts"
import { Refused } from "../core/schema/errors.ts"
import type { Unavailable } from "../core/schema/errors.ts"
import type { Files, Locks, Processes } from "../core/services/platform.ts"
import { MachineStore } from "../core/services/store.ts"
import type { Ask } from "./ask.ts"
import { keepBoard } from "./board.ts"
import { wakeCodex } from "./codex-line.ts"
import { betweenTries, followProject, saysOnce } from "./follow.ts"
import { sendKept } from "./kept.ts"
import { readWatched } from "./watched.ts"
import type { Watched } from "./watched.ts"

// `mstack notifier`: one for each computer. It keeps one task for each thing that it looks after, and starts one again
// when what it depends on changed: a new project, or another chat.

/** One that breaks for something that nobody foresaw says it and starts again. The others go on. */
const keepGoing = <A, E, R>(name: string, task: Effect.Effect<A, E, R>) =>
  task.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.logError(`${name}: ${Cause.pretty(cause)}`)
    ),
    Effect.andThen(Effect.sleep(betweenTries)),
    Effect.forever
  )

const watch = (project: Watched) =>
  Effect.gen(function*() {
    const changed = yield* Queue.unbounded<"now" | "beat">()
    return yield* Effect.all([followProject(project, changed), keepBoard(project, changed)], { concurrency: "unbounded" })
  })

interface Task {
  readonly name: string
  /** What it depends on. With another one it starts again. */
  readonly of: unknown
  readonly task: Effect.Effect<unknown, Unavailable, Ask | Files | Locks | MachineStore | Place | Processes>
}

const tasksOf = (all: ReadonlyArray<Watched>): ReadonlyArray<Task> => {
  const codex = Map.groupBy(
    all.filter(({ chat }) => chat?.tool === "codex"),
    ({ chat }) => chat!.id
  )
  return [
    ...all.map((one) => ({ name: `project ${one.name}`, of: one, task: watch(one) })),
    ...all.filter(({ host }) => host !== null).map((one) => ({ name: `kept for ${one.name}`, of: one, task: sendKept(one) })),
    ...[...codex].map(([chat, its]) => {
      const names = its.map(({ name }) => name)
      return { name: `chat ${chat}`, of: names, task: wakeCodex(chat, names) }
    })
  ]
}

const lease = "notifier"
const another = ({ holder, until }: { readonly holder: string; readonly until: string }) =>
  new Refused({
    rule: "already-running",
    says: `Another notifier of this computer is running (${holder}, until ${until})`,
    satisfy: "One is enough. If that one was killed, wait until that hour"
  })

export const runNotifier = Effect.gen(function*() {
  const machine = yield* MachineStore
  const { lost } = yield* machine.lease(lease, "30 seconds").pipe(Effect.catchTag("LeaseTaken", (its) => Effect.fail(another(its))))
  const running = yield* FiberMap.make<string>()
  const known = new Map<string, string>()
  const says = saysOnce()

  const look = Effect.gen(function*() {
    const tasks = tasksOf(yield* readWatched)
    for (const name of [...known.keys()].filter((one) => !tasks.some((task) => task.name === one))) {
      known.delete(name)
      yield* FiberMap.remove(running, name)
    }
    for (const { name, of, task } of tasks) {
      const now = JSON.stringify(of)
      if (known.get(name) === now) continue
      known.set(name, now)
      yield* FiberMap.run(running, name, keepGoing(name, task))
    }
    yield* says("")
  })
  return yield* look.pipe(
    // What runs goes on with what was known
    Effect.catch((error) => says(`the projects of this computer cannot be read: ${error.message}`)),
    Effect.repeat(Schedule.spaced(betweenTries)),
    Effect.andThen(Effect.never),
    Effect.raceFirst(Effect.mapError(lost, another))
  )
}).pipe(Effect.scoped)
