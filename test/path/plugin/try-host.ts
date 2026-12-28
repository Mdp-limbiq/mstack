import { Cause, Effect, Exit, Queue, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Slug, Uuid } from "../../../src/core/schema/ids.ts"
import type { TeamRole } from "../../../src/core/schema/ids.ts"
import { fiber } from "../../../src/core/services/fiber.ts"
import { Jobs, Sessions } from "../../../src/core/services/host.ts"
import type { SessionEvent, SessionPlan } from "../../../src/core/services/host.ts"
import { Files, Processes } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Sandbox } from "../../../src/core/services/tree.ts"
import { Place } from "../../../src/core/program/place.ts"
import { Dsh } from "../../../src/dsh/roles/dsh.ts"
import type { Host } from "../../../src/dsh/supervisor/host.ts"

// Runs inside dsh, in the place of the fibers of the supervisor: `Sessions`, `Jobs` and `Sandbox` as the pieces that use
// them see them. What it saw is in a file, and `host.test.ts` says what it has to be.

const why = <A, E extends { readonly message: string }, R>(work: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(work), (exit) => {
    if (Exit.isSuccess(exit)) return "it did it"
    const [reason] = exit.cause.reasons
    return reason?._tag === "Fail" ? `${(reason.error as { _tag?: string })._tag}: ${reason.error.message}` : String(reason)
  })

const all = Effect.gen(function*() {
  const sessions = yield* Sessions
  const jobs = yield* Jobs
  const store = yield* Store
  const files = yield* Files
  const processes = yield* Processes
  const sandbox = yield* Sandbox
  const dsh = yield* Dsh
  const { folder: project } = yield* Place
  const seen: Record<string, unknown> = {}

  const events = yield* Queue.unbounded<SessionEvent>()
  yield* Effect.forkScoped(Stream.runForEach(sessions.events, (event) => Queue.offer(events, event)))
  const next = <K extends SessionEvent["_tag"]>(tag: K) =>
    Effect.gen(function*() {
      while (true) {
        const event = yield* Queue.take(events)
        if (event._tag === tag) return event as Extract<SessionEvent, { _tag: K }>
      }
    })
  /** Tells the test that the script of the model may go on. */
  const tell = (what: string) =>
    store.transaction((tx) => tx.event({ actor: "try-host", kind: `session.${what}`, subject: "try-host", data: {} }))
  /** The test says that the request is waiting at the model. A turn starts before its request leaves. */
  const requestOf = (turn: string) =>
    store.waitFor(store.row("event", { actor: Slug.make("test"), kind: "session.asked", subject: Slug.make(turn) }))

  const brief = yield* store.keepText("You are `writer/try`.")
  const folder = join(project, ".mstack", "workspaces", "try")
  const beside = join(project, ".mstack", "workspaces", "beside")
  yield* Effect.forEach([folder, beside], (one) => files.makeFolder(one))
  const plan = (role: TeamRole = "writer", model = "model-a"): SessionPlan => ({
    session: Uuid.make(randomUUID()),
    address: Address.make("writer/try"),
    role,
    change: ChangeName.make("try"),
    model,
    effort: "high",
    account: AccountId.make("main"),
    folder,
    also_writes: [beside],
    brief
  })

  const one = plan()
  const { session } = one
  const opened = yield* sessions.open(one)
  seen["opened"] = [opened.dsh_session === session, opened.model, opened.effort]
  seen["a role with no preset"] = yield* why(sessions.open(plan("nobody" as TeamRole)))
  seen["a model that is not there"] = yield* why(sessions.open(plan("writer", "model-z")))
  seen["an effort that it does not have"] = yield* why(sessions.open({ ...plan(), effort: "max" }))
  seen["not open"] = yield* why(sessions.message(Uuid.make(randomUUID()), "hello"))
  seen["how many are open"] = (yield* sessions.all).length

  seen["compact with nothing in it"] = yield* sessions.compactNow(session)

  yield* sessions.message(session, "first")
  const { end, tokens } = yield* next("TurnEnded")
  seen["first turn"] = [end._tag, tokens.in > 0, tokens.out > 0]
  yield* next("Idle")
  seen["idle"] = (yield* sessions.look(session))?.idle

  // The model holds its answer until the test hears that the steer is in
  yield* sessions.message(session, "second")
  yield* requestOf("second")
  seen["idle in a turn"] = (yield* sessions.look(session))?.idle
  seen["compact in a turn"] = yield* why(sessions.compactNow(session))
  yield* sessions.steer(session, "and also this")
  yield* tell("steered")
  seen["steered turn"] = (yield* next("TurnEnded")).end._tag

  yield* sessions.message(session, "third")
  yield* requestOf("third")
  yield* sessions.stop(session, "the test stops it")
  seen["stopped turn"] = (yield* next("TurnEnded")).end._tag

  seen["an account that is not there"] = yield* why(sessions.useAccount(session, AccountId.make("third")))
  yield* sessions.useAccount(session, AccountId.make("second"))
  yield* sessions.message(session, "fourth")
  seen["on another account"] = (yield* next("TurnEnded")).end._tag
  yield* sessions.message(session, "fifth")
  seen["with nothing left"] = (yield* next("TurnEnded")).end

  yield* sessions.close(session)
  yield* next("Closed")
  seen["closed"] = yield* sessions.look(session)
  yield* sessions.resume({ ...one, dsh_session: opened.dsh_session })
  const sixth = Uuid.make(randomUUID())
  yield* sessions.message(session, [{ id: sixth, text: "sixth" }])
  seen["resumed"] = (yield* next("TurnEnded")).end._tag

  yield* next("Idle")
  const isThere = Effect.map(sessions.find(session, [sixth]), (found) => found.get(sixth) ?? "nowhere")
  const before = yield* isThere
  seen["compact"] = yield* sessions.compactNow(session)
  seen["a message, before and after that"] = [before, yield* isThere]
  yield* next("Compacted")

  const first = yield* jobs.start("wait", Effect.never)
  seen["the same job"] = (yield* jobs.start("wait", Effect.void)).id === first.id
  seen["running"] = (yield* jobs.running).map(({ name }) => name)
  yield* jobs.stop(first.id)
  yield* jobs.wait(first.id)
  seen["running after stop"] = (yield* jobs.running).length
  const failing = yield* jobs.start("fails", Effect.fail(new Error("on purpose")))
  yield* jobs.wait(failing.id)

  const outside = join(project, "outside.txt")
  const { args, program } = yield* sandbox.confine(["/bin/sh", "-c", `echo in > in.txt; echo out > ${outside}`], [folder])
  yield* processes.run(program, args, { cwd: folder })
  // The scripted model wrote in the second folder before and after the resume, and tried a third one
  seen["the other folder"] = ["before.txt", "after.txt"].map((name) => existsSync(join(beside, name)))
  seen["a third folder"] = existsSync(join(project, "third.txt"))
  seen["has a schedule"] = dsh.get("schedule") !== undefined
  seen["sandbox"] = [existsSync(join(folder, "in.txt")), existsSync(outside)]

  yield* files.write(join(project, ".mstack", "state", "seen.json"), JSON.stringify(seen))
  yield* tell("tried")
}).pipe(
  Effect.scoped,
  // A step that fails ends the test, and does not leave it waiting
  Effect.tapCause((cause) =>
    Effect.gen(function*() {
      const { folder } = yield* Place
      yield* (yield* Files).write(join(folder, ".mstack", "state", "seen.json"), JSON.stringify(Cause.pretty(cause)))
      yield* (yield* Store).transaction((tx) => tx.event({ actor: "try-host", kind: "session.tried", subject: "try-host", data: {} }))
    })
  )
)

let times = 0

export default fiber<Host>({
  name: "only",
  holds: "the test",
  // The first time it fails, to see that it is said and that it starts again
  run: Effect.gen(function*() {
    times += 1
    if (times === 1) return yield* Effect.die(new Error("the first time"))
    yield* all
    return yield* Effect.never
  })
})
