import { Cause, Clock, Effect, Exit, Fiber, Option, Schedule } from "effect"
import { randomUUID } from "node:crypto"
import { sessionVariable, writeSessionMark } from "../program/caller.ts"
import { copyNpmrc, userConfig } from "../infrastructure/npmrc.ts"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { Positive, Text, Uuid } from "../schema/ids.ts"
import { serveTimeoutSeconds } from "../schema/records/mstack-yaml.ts"
import type { MstackYaml } from "../schema/records/mstack-yaml.ts"
import type { ServeRow } from "../schema/tables/index.ts"
import { Files, Processes } from "../services/platform.ts"
import type { RunningProcess } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { Sandbox } from "../services/tree.ts"
import { Workspaces } from "../services/workspaces.ts"
import { passedOn } from "../tree/run-folder.ts"
import { waitForPlace } from "./place.ts"
import { Ports } from "./ports.ts"
import { serveOf } from "./product-file.ts"
import { cloneOf, hasEnded, liveStates, ownFolder, reviewerOf } from "./sides.ts"

// One product, from when it is wanted until it stopped. It is a job of the supervisor, and only this writes how it is.

type Serve = NonNullable<MstackYaml["serve"]>

/** From when it is asked to end until it is killed. */
const patience = "10 seconds"
/** One question that has no answer: the next one may find it ready. */
const oneQuestion = "10 seconds"

interface End {
  readonly state: "stopped" | "failed"
  readonly why: string
}

/** What is known of it when it ends, however it ends. */
interface Seen {
  readonly id: Uuid
  since: number | undefined
  /** In bytes. */
  peak: number
}

/** How its programs run: in its clone, inside the sandbox, with a home that is empty. */
const surroundings = Effect.fnUntraced(function*(row: ServeRow, id: Uuid, clone: string, port_base: number) {
  const place = yield* Place
  const { path: project } = yield* place.project
  const { home, temporary } = ownFolder(project, row)
  const sandbox = yield* Sandbox
  const marker = Text.make(writeSessionMark({ session: id, address: "serve", project }))
  return {
    marker,
    confine: (command: string) => sandbox.confine(["sh", "-c", command], [clone, home, temporary]),
    options: {
      cwd: clone,
      cleanEnv: true,
      env: {
        ...Object.fromEntries(passedOn.flatMap((name) => place.env[name] === undefined ? [] : [[name, place.env[name]]])),
        HOME: home,
        TMPDIR: temporary,
        GIT_CONFIG_NOSYSTEM: "1",
        [userConfig]: yield* copyNpmrc(yield* Files, place),
        [sessionVariable]: marker,
        MSTACK_PORT_BASE: String(port_base),
        MSTACK_CHANGE: row.change
      }
    }
  }
})
type Surroundings = Effect.Success<ReturnType<typeof surroundings>>

const start = Effect.fnUntraced(function*({ confine, marker, options }: Surroundings, seen: Seen, command: string, log: string) {
  const store = yield* Store
  const processes = yield* Processes
  const { args, program } = yield* confine(command)
  // Before it is there, so that whoever comes after a cut knows whose it is
  yield* store.transaction((tx) =>
    tx.insert("process", { id: seen.id, purpose: "serve", session: null, marker, pid: null, pid_started_at: null, group: null, state: "starting" })
  )
  seen.since = yield* Clock.currentTimeMillis
  const running = yield* processes.start(program, args, { ...options, logTo: log, endAfter: patience })
  yield* store.transaction((tx) =>
    tx.update("process", { id: seen.id }, { pid: running.pid, pid_started_at: running.startedAt, group: running.group, state: "running" })
  )
  const peak = yield* processes.watchPeakMemory(running.pid, "5 seconds")
  yield* Effect.addFinalizer(() => Effect.map(peak, (most) => void (seen.peak = most)))
  return running
})

const isReady = Effect.fnUntraced(function*({ ready }: Serve, port: number, { confine, options }: Surroundings) {
  if ("path" in ready) return yield* (yield* Ports).answers(port, ready.path)
  const { args, program } = yield* confine(ready.command)
  return (yield* (yield* Processes).run(program, args, options)).exitCode === 0
})

/** Asked once a second. */
const untilReady = (serve: Serve, port: number, its: Surroundings) =>
  isReady(serve, port, its).pipe(
    Effect.timeoutOption(oneQuestion),
    Effect.map(Option.getOrElse(() => false)),
    Effect.repeat({ until: (it) => it, schedule: Schedule.spaced("1 second") })
  )

const exitOf = ({ exitCode }: RunningProcess) => Effect.map(exitCode, (code) => ({ _tag: "Exit", code }) as const)

const holdFolder = Effect.fnUntraced(function*(clone: string) {
  const kind = (yield* (yield* Files).info(clone))?.kind
  // The sandbox lets it write where a link leads
  if (kind !== "folder") return yield* new Unavailable({ needs: clone, says: kind === undefined ? "it is not there" : `it is a ${kind}, and not a clone` })
})

const look = Effect.fnUntraced(function*(clone: string) {
  yield* holdFolder(clone)
  const { head, uncommitted } = yield* (yield* Workspaces).look(clone)
  return { commit: head, unsaved: uncommitted.length > 0 }
})

/**
 * For whoever ends one that nobody had looked at: which commit is there. Its folder goes now, because a row with no log
 * does not say later that there is one.
 */
export const lookIfNobodyDid = Effect.fnUntraced(function*({ asked_at, change, side }: ServeRow) {
  const store = yield* Store
  const row = yield* store.row("serve", { change, side, asked_at, commit: null })
  if (row === undefined) return {}
  const { path: project } = yield* (yield* Place).project
  yield* (yield* Files).remove(ownFolder(project, row).root)
  const its = yield* store.row("change", { name: change })
  return its === undefined ? {} : yield* look(yield* cloneOf(its, side)).pipe(Effect.catch(() => Effect.succeed({})))
})

const product = Effect.fnUntraced(function*(row: ServeRow, seen: Seen) {
  const store = yield* Store
  const files = yield* Files
  const { path: project } = yield* (yield* Place).project
  const mine = { change: row.change, side: row.side, asked_at: row.asked_at }
  const change = yield* store.row("change", { name: row.change })
  if (change === undefined) return yield* new Unavailable({ needs: row.change, says: "there is no such change" })
  const clone = yield* cloneOf(change, row.side)
  const { home, log, root, temporary } = ownFolder(project, row)
  yield* files.remove(root)
  yield* Effect.forEach([root, home, temporary], (one) => files.makeFolder(one, 0o700), { discard: true })
  yield* files.create(log, "")

  // It may wait long for its place, and whoever no longer wants it is told of what it was
  const asked = yield* look(clone)
  yield* store.transaction((tx) => tx.update("serve", { ...mine, state: "wanted" }, { ...asked, log_path: Text.make(log) }))
  const { give, port_base } = yield* waitForPlace(row)

  const now = yield* look(clone)
  const serve = yield* serveOf(clone)
  yield* store.transaction((tx) => tx.update("serve", { ...mine, state: "wanted" }, { ...now, port_base, state: "starting" }))
  const its = yield* surroundings(row, seen.id, clone, port_base)
  const running = yield* start(its, seen, serve.command, log)
  yield* store.transaction((tx) => tx.update("serve", mine, { pid: Positive.make(running.pid), pid_started_at: Text.make(running.startedAt) }))
  yield* give(running)

  const seconds = serve.timeout_seconds ?? serveTimeoutSeconds
  const first = yield* Effect.raceFirst(exitOf(running), Effect.as(untilReady(serve, port_base, its), { _tag: "Ready" } as const)).pipe(
    Effect.timeoutOption(`${seconds} seconds`)
  )
  if (Option.isNone(first)) return { state: "failed", why: `it did not answer in ${seconds} seconds` } satisfies End
  if (first.value._tag === "Exit") return { state: "failed", why: `it ended with ${first.value.code} before it answered` } satisfies End
  yield* store.transaction((tx) => tx.update("serve", { ...mine, state: "starting" }, { state: "ready", ready_at: tx.at }))
  return { state: "stopped", why: `it ended by itself, with ${yield* running.exitCode}` } satisfies End
})

/** Why it has to stop, when it does. Of a reviewer, it ends with the session that asked for it. */
const untilStop = Effect.fnUntraced(function*({ change, side }: ServeRow) {
  const store = yield* Store
  const reviewer = side === "change" ? undefined : yield* store.row("session", { address: reviewerOf(change), state: { not: "ended" } })
  return yield* store.waitFor(Effect.gen(function*() {
    const now = yield* store.row("serve", { change, side })
    if (now?.state === "stopping") return now.end_reason ?? "somebody asked for it"
    const its = yield* store.row("change", { name: change })
    if (its === undefined || hasEnded(its)) return `the change is ${its?.state ?? "not there"}`
    if (side === "change") return undefined
    const session = reviewer === undefined ? undefined : yield* store.row("session", { id: reviewer.id, state: { not: "ended" } })
    return session === undefined ? "the session of its reviewer ended" : undefined
  }))
})

/** The last thing: nothing of it runs any more, and its place is free. */
const close = Effect.fnUntraced(function*(row: ServeRow, { id, peak, since }: Seen, { state, why }: End) {
  const store = yield* Store
  const { asked_at, change, side } = row
  const seen = yield* lookIfNobodyDid(row)
  const seconds = since === undefined ? undefined : ((yield* Clock.currentTimeMillis) - since) / 1000
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      // Who asked for its end wrote why, and it may be gone before this side reads it
      const asked = (yield* tx.row("serve", { change, side, asked_at }))?.end_reason
      yield* tx.update("serve", { change, side, asked_at, state: { in: liveStates } }, {
        ...seen,
        state: asked == null ? state : "stopped",
        pid: null,
        pid_started_at: null,
        ended_at: tx.at,
        end_reason: asked ?? Text.make(why)
      })
      // Its row is written before it starts, and it may be asked to end between the two
      yield* tx.update("process", { id }, { state: "ended" })
      if (seconds === undefined) return
      const peak_mib = peak === 0 ? null : Positive.make(Math.ceil(peak / 1024 ** 2))
      yield* tx.event({ actor: "supervisor", kind: "serve.ended", subject: change, data: { change, side, seconds, peak_mib } })
    })
  )
})

/** From `wanted` to `stopped` or `failed`. Interrupting it ends the product too. */
export const runProduct = Effect.fnUntraced(function*(row: ServeRow) {
  const store = yield* Store
  const { asked_at, change, side } = row
  if ((yield* store.row("serve", { change, side, asked_at, state: "wanted" })) === undefined) return
  const seen: Seen = { id: Uuid.make(randomUUID()), since: undefined, peak: 0 }
  yield* Effect.acquireUseRelease(
    Effect.forkDetach(Effect.interruptible(Effect.scoped(product(row, seen)))),
    (running) =>
      Effect.raceFirst(Fiber.join(running), Effect.map(untilStop(row), (why): End => ({ state: "stopped", why }))).pipe(
        Effect.catch(({ message }) => Effect.succeed<End>({ state: "failed", why: message }))
      ),
    (running, exit) =>
      Effect.gen(function*() {
        yield* store.transaction((tx) => tx.update("serve", { change, side, asked_at, state: { in: ["wanted", "starting", "ready"] } }, { state: "stopping" }))
        yield* Fiber.interrupt(running)
        yield* close(row, seen, endOf(exit))
      })
  )
})

const endOf = (exit: Exit.Exit<End>): End => {
  if (Exit.isSuccess(exit)) return exit.value
  return Cause.hasInterruptsOnly(exit.cause) ? { state: "stopped", why: "dsh ended" } : { state: "failed", why: Cause.pretty(exit.cause) }
}
