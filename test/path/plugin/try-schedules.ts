import { Effect, Fiber, Stream } from "effect"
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
import turns from "../../../src/dsh/supervisor/fibers/turns.ts"
import type { Host } from "../../../src/dsh/supervisor/host.ts"

// Runs inside dsh, in the place of the fibers of the supervisor: a runbook with an hour, that is the next minute. It is
// written as a person may write it, and dsh keeps the same hours in other words.

const all = Effect.gen(function*() {
  const schedules = yield* Schedules
  const store = yield* Store
  const dsh = yield* Dsh
  const { folder: project } = yield* Place
  const known = Effect.promise(async () => (await dsh.get("schedule")!.list({ limit: 100 })).items.map(({ id, title }) => [id, title]))
  const task: ScheduledTask = { runbook: Slug.make("invoices"), address: Address.make("general-cto"), cron: "*/1 0-23 * 01-12 0,1,2,3,4,5,6", time_zone: "etc/utc" }

  yield* Effect.forkChild(turns.run as Effect.Effect<void, Error, Host>)
  const due = yield* Effect.forkChild(Stream.runHead(Stream.tap(schedules.due, (hour) => store.transaction((tx) => beganAtItsHour(tx, task.address, hour)))))
  yield* schedules.set([task])
  const first = yield* known
  yield* schedules.set([task])
  const again = yield* known
  const came = yield* Fiber.join(due)
  yield* schedules.set([])
  const seen = { titles: first.map(([, title]) => title), "the same task": JSON.stringify(first) === JSON.stringify(again), came, left: yield* known }
  yield* (yield* Files).write(join(project, ".mstack", "state", "seen.json"), JSON.stringify(seen))
  yield* store.transaction((tx) => tx.event({ actor: "try-schedules", kind: "session.tried", subject: "try-schedules", data: {} }))
  yield* Effect.never
})

export default fiber<Host>({ name: "only", holds: "the test of the hours", run: all as Effect.Effect<void, Error, Host> })
