import { Effect, Schedule, Stream, SubscriptionRef } from "effect"
import { join } from "node:path"
import { Address } from "../../../src/core/schema/address.ts"
import { Slug } from "../../../src/core/schema/ids.ts"
import { fiber } from "../../../src/core/services/fiber.ts"
import { beganAtItsHour } from "../../../src/core/operators/runs.ts"
import { Schedules } from "../../../src/core/services/host.ts"
import type { ScheduledTask } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Place } from "../../../src/core/program/place.ts"
import { Dsh } from "../../../src/dsh/roles/dsh.ts"
import { AtWork } from "../../../src/dsh/supervisor/at-work.ts"
import turns from "../../../src/dsh/supervisor/fibers/turns.ts"
import type { Host } from "../../../src/dsh/supervisor/host.ts"

// Runs inside dsh, in the place of the fibers of the supervisor: an hour that comes in a pause, beside a runbook of nobody.

const all = Effect.gen(function*() {
  const schedules = yield* Schedules
  const store = yield* Store
  const dsh = yield* Dsh
  const { mode } = yield* AtWork
  const { folder: project } = yield* Place
  const known = Effect.promise(async () => (await dsh.get("schedule")!.list({ limit: 100 })).items)
  const task = (runbook: string, address: string): ScheduledTask => ({ runbook: Slug.make(runbook), address: Address.make(address), cron: "* * * * *", time_zone: "UTC" })

  yield* Effect.forkChild(turns.run as Effect.Effect<void, Error, Host>)
  yield* SubscriptionRef.set(mode, "pause")
  const fault = yield* Effect.flip(schedules.set([task("nobody", "writer/nothing"), task("invoices", "general-cto")]))
  const [made] = yield* known
  // The next hour of the task moves on only when dsh delivers it
  const paused = yield* known.pipe(Effect.repeat({ schedule: Schedule.spaced("1 second"), until: () => Date.now() > Date.parse(made!.scheduledAt) + 10_000 }))
  const turnsInPause = (yield* store.rows("session", {})).map(({ turn }) => turn)
  yield* SubscriptionRef.set(mode, "run")
  const came = yield* Stream.runHead(Stream.tap(schedules.due, (hour) => store.transaction((tx) => beganAtItsHour(tx, Address.make("general-cto"), hour))))
  const seen = {
    fault: fault.message,
    titles: paused.map(({ title }) => title),
    delivered: paused.some(({ lastDelivery }) => lastDelivery !== undefined),
    turnsInPause,
    came
  }
  yield* (yield* Files).write(join(project, ".mstack", "state", "seen.json"), JSON.stringify(seen))
  yield* store.transaction((tx) => tx.event({ actor: "try-late-hours", kind: "session.tried", subject: "try-late-hours", data: {} }))
})

let hasBegun = false
/** Apart: a pause ends the fibers of the supervisor, and this one makes it. */
const apart = Effect.suspend(() => {
  if (hasBegun) return Effect.never
  hasBegun = true
  return Effect.andThen(Effect.forkDetach(all), Effect.never)
})

export default fiber<Host>({ name: "only", holds: "the test of the late hours", run: apart as Effect.Effect<void, Error, Host> })
