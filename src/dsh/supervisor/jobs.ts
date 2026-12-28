import type { JobId } from "@deepseek-ai/dsh-jobs"
import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import { Time } from "../../core/schema/ids.ts"
import { Jobs } from "../../core/services/host.ts"
import type { JobNow } from "../../core/services/host.ts"
import { ask, Dsh } from "../roles/dsh.ts"

declare module "@deepseek-ai/dsh-jobs" {
  interface JobKindMap {
    mstack: "mstack"
  }
}

const make = Effect.gen(function*() {
  const dsh = yield* Dsh
  const services = yield* Effect.context<never>()
  const running = new Map<string, { readonly now: JobNow; readonly fiber: Fiber.Fiber<void, unknown> }>()
  // dsh refuses a job that nobody could read or stop, and these have no session
  dsh.jobs.attachController("mstack")

  const start = (name: string, work: Effect.Effect<void, unknown>): JobNow => {
    const known = [...running.values()].find(({ now }) => now.name === name)
    if (known !== undefined) return known.now
    const started_at = Time.make(new Date().toISOString())
    const id = dsh.jobs.start({
      kind: "mstack",
      label: name,
      run: (job) => {
        // Out of the list before whoever waits for it goes on: its name is then free. It gives way first, to be in the list
        const ended = Effect.sync(() => void running.delete(job.id))
        const fiber = Effect.runForkWith(services)(Effect.yieldNow.pipe(Effect.andThen(work), Effect.ensuring(ended)))
        running.set(job.id, { now: { id: job.id, name, started_at }, fiber })
        const done = Effect.runPromise(Fiber.await(fiber)).then((exit) => {
          if (Exit.isSuccess(exit)) return { status: "completed" as const }
          if (Cause.hasInterruptsOnly(exit.cause)) return { status: "killed" as const }
          const detail = Cause.pretty(exit.cause)
          dsh.logger.error(`the job ${name} failed: ${detail}`)
          return { status: "failed" as const, detail }
        })
        return { cancel: () => fiber.interruptUnsafe(), done }
      }
    })
    return { id, name, started_at }
  }

  return Jobs.of({
    start: (name, work) => ask(`the job ${name}`, () => start(name, work)),
    stop: (id) =>
      Effect.suspend(() => running.has(id) ? Effect.asVoid(ask("stopping a job", () => dsh.jobs.kill(id as JobId))) : Effect.void),
    wait: (id) => Effect.suspend(() => {
      const one = running.get(id)
      return one === undefined ? Effect.void : Effect.asVoid(Fiber.await(one.fiber))
    }),
    running: Effect.sync(() => [...running.values()].map(({ now }) => now))
  })
})

/** The jobs of mstack in dsh. They have no owner: one with a session would end with it, and wake it. */
export const layerJobs = Layer.effect(Jobs, make)
