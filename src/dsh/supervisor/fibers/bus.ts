import { Cause, Effect, Ref, Schedule, Scope, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { raiseFlag } from "../../../core/duties/state/raise-flag.ts"
import { Unavailable } from "../../../core/schema/errors.ts"
import { Uuid } from "../../../core/schema/ids.ts"
import { Place } from "../../../core/program/place.ts"
import { Bus } from "../../../core/services/bus.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Processes } from "../../../core/services/platform.ts"
import { Store } from "../../../core/services/store.ts"
import { boardMark, endBoards } from "../board-left.ts"
import { freePort } from "../free-port.ts"
import { settings } from "../../../core/settings.ts"

// The server of the board, a child of dsh. Its port is kept, because the chat of the owner looks at it too.

const portsToTry = 5
const mostFailures = 3

/** One that outlived a dsh that was killed has the log open, and two servers would write in it. */
const endOld = Effect.gen(function*() {
  const store = yield* Store
  const processes = yield* Processes
  for (const { id, pid, pid_started_at } of yield* store.rows("process", { purpose: "bus", state: "running" })) {
    if (pid !== null && pid_started_at !== null) yield* processes.endGroup({ pid, startedAt: pid_started_at })
    yield* store.transaction((tx) => tx.update("process", { id }, { state: "ended" }))
  }
  yield* endBoards((yield* (yield* Place).project).path)
})

const start = Effect.fnUntraced(function*(port: number) {
  const store = yield* Store
  const bus = yield* Bus
  const { args, env, program } = bus.server(port)
  const { path } = yield* (yield* Place).project
  const running = yield* (yield* Processes).start(program, args, { cwd: path, cleanEnv: true, env: { PATH: process.env["PATH"] ?? "", ...env, ...boardMark(path) } })
  const { service_log_lines } = (yield* settings).kept
  const said = yield* Ref.make<ReadonlyArray<string>>([])
  // To the end: it dies when it writes a line and nobody has the other side
  for (const output of [running.stdout, running.stderr]) {
    yield* output.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) => Ref.update(said, (lines) => [...lines, line].slice(-service_log_lines))),
      Effect.ignore,
      Effect.forkScoped
    )
  }
  const id = Uuid.make(randomUUID())
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      yield* tx.put("service", { name: "bus", port, pid: running.pid, pid_started_at: running.startedAt, seen_at: tx.at })
      yield* tx.insert("process", {
        id, purpose: "bus", session: null, marker: "bus", pid: running.pid, pid_started_at: running.startedAt, group: running.group, state: "running"
      })
      yield* tx.event({ actor: "supervisor", kind: "service.started", subject: "bus", data: { name: "bus" } })
    })
  )
  yield* Effect.addFinalizer(() => Effect.ignore(store.transaction((tx) => tx.update("process", { id }, { state: "ended" }))))
  const ended = Effect.flatMap(running.exitCode, (code) =>
    Effect.flatMap(Ref.get(said), (lines) =>
      Effect.fail(new Unavailable({ needs: "the bus", says: `its server ended with ${code}: ${lines.join("\n") || "it said nothing"}` }))))
  return { ended }
})

/** It answers a moment after it starts, and says why it does not when it never does. */
const untilItAnswers = Effect.gen(function*() {
  const bus = yield* Bus
  yield* bus.recover.pipe(
    // It is flagged, and the rest was posted
    Effect.catchTag("OtherText", () => Effect.void),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 120 })
  )
})

/** What SQLite says of a file that is broken from its start. No server ever opens it, on any port. */
const isDamaged = <E>(cause: Cause.Cause<E>) => /file is not a database|database disk image is malformed/.test(Cause.pretty(cause))

/** One whose port another program has ends with no answer, and another port is tried. */
const startOn = (
  port: number,
  left: number
): ReturnType<typeof start> =>
  Effect.gen(function*() {
    const scope = yield* Scope.fork(yield* Effect.scope)
    const server = yield* start(port).pipe(Effect.provideService(Scope.Scope, scope))
    const answers = yield* Effect.exit(Effect.raceFirst(untilItAnswers, server.ended))
    if (answers._tag === "Success") return server
    yield* Scope.close(scope, answers)
    return left === 0 || isDamaged(answers.cause) ? yield* Effect.failCause(answers.cause) : yield* startOn(yield* freePort, left - 1)
  })

const startOnSomePort = Effect.gen(function*() {
  const kept = (yield* (yield* Store).row("service", { name: "bus" }))?.port ?? undefined
  return yield* startOn(kept ?? (yield* freePort), portsToTry - 1)
})

const isQuiet = Effect.gen(function*() {
  const store = yield* Store
  return (yield* store.row("session", { state: { in: ["busy", "waiting", "starting"] } })) === undefined &&
    (yield* store.row("outbox", { bus_id: null })) === undefined
})

/** Looks at it once a minute, and ends with what its log needs. Damaged, it still takes messages, so only reading says it. */
const watchLog = Effect.gen(function*() {
  const store = yield* Store
  const bus = yield* Bus
  let failures = 0
  while (true) {
    yield* Effect.sleep("1 minute")
    failures = yield* bus.health.pipe(Effect.as(0), Effect.catch(() => Effect.succeed(failures + 1)))
    if (failures >= mostFailures) return "damaged" as const
    if (failures > 0) continue
    yield* store.transaction((tx) => tx.update("service", { name: "bus" }, { seen_at: tx.at }))
    const position = (yield* store.row("bus_cursor", {}))?.position ?? 0
    // 10,000 messages are 42 MB, and the package removes nothing.
    if (position > (yield* settings).kept.bus_messages && (yield* isQuiet)) return "long" as const
  }
})

const flagNewLog = Effect.gen(function*() {
  yield* raiseFlag(yield* Store, {
    facts: ["bus log", randomUUID()],
    subject: "bus",
    text: "The log of the bus could not be read, so it goes to `.mstack/bus-old/` and a new one starts. What nobody had handled is sent again. The older messages are only in the old log, and in the texts of `.mstack/state/`."
  })
})

const oneLog = Effect.scoped(Effect.gen(function*() {
  const { ended } = yield* startOnSomePort
  return yield* Effect.raceFirst(watchLog, ended)
})).pipe(Effect.catchCause((cause) => isDamaged(cause) ? Effect.succeed("damaged" as const) : Effect.failCause(cause)))

export default fiber({
  name: "bus",
  holds: "the board, where the roles and the owner's chat read what they say to each other",
  while_paused: true,
  run: Effect.gen(function*() {
    const bus = yield* Bus
    yield* endOld
    while (true) {
      const why = yield* oneLog
      // Its server ended with its scope
      // Before it is moved: killed in between, the next one finds the file as it was and says it again
      if (why === "damaged") yield* flagNewLog
      yield* bus.newLog
    }
  })
})
