import { Context, Deferred, Effect, Layer, Semaphore } from "effect"
import { Time } from "../../schema/ids.ts"
import { Admission } from "../../services/admission.ts"
import type { Admitted, Ask } from "../../services/admission.ts"
import { Jobs } from "../../services/host.ts"
import { Sandbox } from "../../services/tree.ts"

// What the host and the pieces beside this one give, as much as the checks and the queue ask of them.

/** Who asked for a place, and how much each run said that it used. */
export class Places extends Context.Service<Places, { readonly asked: Array<Ask>; readonly used: Array<number> }>()("test/Places") {}

/** One place for the whole computer, with the ten ports of its row. */
export const layerAdmission = Layer.effectContext(Effect.gen(function*() {
  const one = yield* Semaphore.make(1)
  const places = { asked: [] as Array<Ask>, used: [] as Array<number> }
  const admitted: Admitted = {
    used: (bytes: number) => Effect.sync(() => void places.used.push(bytes)),
    port_base: 21340,
    give: () => Effect.void
  }
  const wait = (ask: Ask) =>
    Effect.sync(() => places.asked.push(ask)).pipe(
      Effect.andThen(Effect.acquireRelease(one.take(1), () => one.release(1), { interruptible: true })),
      Effect.as(admitted)
    )
  return Context.make(Admission, Admission.of({ take: wait, wait, roomForChange: Effect.succeed(true), tight: Effect.succeed(false) })).pipe(
    Context.add(Places, places)
  )
}))

/** What dsh asks of bubblewrap on Linux. */
export const inBubblewrap = (command: ReadonlyArray<string>, folders: ReadonlyArray<string>) => ({
  program: "bwrap",
  args: [
    "--ro-bind", "/", "/", "--dev", "/dev", "--unshare-pid", "--proc", "/proc", "--die-with-parent",
    ...folders.flatMap((one) => ["--bind", one, one]),
    "--", ...command
  ]
})

/** Lets everything through, for the workspaces. The real one is tried in their own tests. */
export const openSandbox = Layer.succeed(Sandbox, Sandbox.of({ confine: ([program, ...args]) => Effect.succeed({ program, args }) }))

/** Each job is a fiber of the test. */
export const layerJobs = Layer.effect(Jobs, Effect.gen(function*() {
  const scope = yield* Effect.scope
  const all = new Map<string, { readonly name: string; readonly done: Deferred.Deferred<void> }>()
  const now = (id: string, name: string) => ({ id, name, started_at: Time.make("2026-12-23T10:00:00.000Z") })
  return Jobs.of({
    start: (name, work) =>
      Effect.gen(function*() {
        const id = String(all.size + 1)
        const done = yield* Deferred.make<void>()
        all.set(id, { name, done })
        yield* work.pipe(Effect.exit, Effect.andThen(Deferred.succeed(done, undefined)), Effect.forkIn(scope))
        return now(id, name)
      }),
    stop: () => Effect.void,
    wait: (id) => Deferred.await(all.get(id)!.done),
    running: Effect.succeed([])
  })
}))

/** The one of the system, with the rule of dsh: it writes in these folders and nowhere else. */
export const layerSandbox = Layer.succeed(Sandbox, Sandbox.of({
  confine: ([program, ...args], folders) =>
    Effect.succeed(process.platform === "linux" ? inBubblewrap([program!, ...args], folders) : {
      program: "/usr/bin/sandbox-exec",
      args: [
        "-p",
        `(version 1)(allow default)(deny file-write* (subpath "/"))(allow file-write* (subpath "/dev")${folders.map((one) => `(subpath ${JSON.stringify(one)})`).join("")})`,
        program!,
        ...args
      ]
    })
}))
