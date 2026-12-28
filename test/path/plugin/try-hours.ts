import { Effect, Schedule, Stream } from "effect"
import { Address } from "../../../src/core/schema/address.ts"
import { Slug } from "../../../src/core/schema/ids.ts"
import { beganAtItsHour } from "../../../src/core/operators/runs.ts"
import { fiber } from "../../../src/core/services/fiber.ts"
import { Schedules, Sessions } from "../../../src/core/services/host.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Dsh } from "../../../src/dsh/roles/dsh.ts"
import turns from "../../../src/dsh/supervisor/fibers/turns.ts"
import type { Host } from "../../../src/dsh/supervisor/host.ts"

// Runs inside dsh, in the place of the fibers of the supervisor: a runbook of each minute, and a turn of mstack that goes
// on while its next hour comes.

const address = Address.make("general-cto")

const all = Effect.gen(function*() {
  const schedules = yield* Schedules
  const store = yield* Store
  const schedule = (yield* Dsh).get("schedule")!
  yield* Effect.forkChild(turns.run as Effect.Effect<void, Error, Host>)
  yield* Effect.forkChild(Stream.runForEach(schedules.due, (hour) => store.transaction((tx) => beganAtItsHour(tx, address, hour))))
  yield* schedules.set([{ runbook: Slug.make("invoices"), address, cron: "* * * * *", time_zone: "UTC" }])

  const { id } = yield* store.waitFor(Effect.gen(function*() {
    const isKnown = (yield* store.row("runbook_run", {})) !== undefined
    return isKnown ? yield* store.row("session", { address, state: "idle" }) : undefined
  }))
  const lastHour = Effect.promise(async () => (await schedule.list({ limit: 1 })).items[0]!.lastDelivery!.scheduledAt)
  const before = yield* lastHour
  yield* (yield* Sessions).message(id, "How is it going?")
  yield* lastHour.pipe(Effect.repeat({ schedule: Schedule.spaced("200 millis"), until: (now) => now !== before }))
  // The supervisor looked at the hours again after dsh wrote this one
  const looks = Promise.withResolvers<void>()
  let count = 0
  const list = schedule.list.bind(schedule)
  schedule.list = (request) => {
    count += 1
    if (count === 3) looks.resolve()
    return list(request)
  }
  yield* Effect.promise(() => looks.promise)
  yield* store.transaction((tx) => tx.event({ actor: "try-hours", kind: "session.tried", subject: "try-hours", data: {} }))
  yield* Effect.never
})

export default fiber<Host>({ name: "only", holds: "the test of the turns of an hour", run: all as Effect.Effect<void, Error, Host> })
