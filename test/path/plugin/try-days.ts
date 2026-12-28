import { SessionId } from "@deepseek-ai/dsh-session"
import { Effect } from "effect"
import { join } from "node:path"
import { Address } from "../../../src/core/schema/address.ts"
import { Slug } from "../../../src/core/schema/ids.ts"
import { fiber } from "../../../src/core/services/fiber.ts"
import { Schedules } from "../../../src/core/services/host.ts"
import type { ScheduledTask } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Place } from "../../../src/core/program/place.ts"
import { Dsh } from "../../../src/dsh/roles/dsh.ts"
import { keepDays } from "../../../src/dsh/supervisor/fibers/infrastructure.ts"
import type { Host } from "../../../src/dsh/supervisor/host.ts"
import { choiceOf, sessionOf } from "../../../src/dsh/supervisor/session-of.ts"

// Runs inside dsh, in the place of the fibers of the supervisor: the days of the infrastructure beside the hour of a runbook,
// and a day that comes. No test waits for a midnight, so that day is the next second.

const all = Effect.gen(function*() {
  const schedules = yield* Schedules
  const store = yield* Store
  const dsh = yield* Dsh
  const { folder: project } = yield* Place
  const known = Effect.promise(async () => (await dsh.get("schedule")!.list({ limit: 100 })).items)
  const listed = Effect.map(known, (items) => items.map(({ kind, scheduledAt, title }) => [kind, title, kind === "at" ? scheduledAt : null]).toSorted())
  const cto = Address.make("general-cto")
  const task: ScheduledTask = { runbook: Slug.make("invoices"), address: cto, cron: "0 0 1 1 *", time_zone: "UTC" }

  // With no session there is nobody to make it for
  yield* keepDays({ from: undefined })
  const withNobody = yield* listed
  const session = yield* sessionOf(cto, yield* choiceOf(cto))
  yield* schedules.set([task])
  const kept = { from: undefined }
  yield* keepDays(kept)
  const days = yield* listed
  yield* keepDays({ from: undefined })
  const again = yield* listed
  yield* schedules.set([task])
  const afterHours = yield* listed

  const before = (yield* store.rows("infra_event")).length
  yield* Effect.promise(() =>
    dsh.get("schedule")!.create({
      title: "now",
      prompt: "It came",
      target: { kind: "session", sessionId: SessionId(session) },
      timing: { kind: "at", at: new Date(Date.now() + 2000).toISOString() }
    }))
  const events = yield* store.waitFor(Effect.map(store.rows("infra_event"), (rows) => rows.length > before ? rows : undefined))
  yield* keepDays({ from: undefined })
  const seen = {
    withNobody,
    days,
    "the same after another pass": JSON.stringify(days) === JSON.stringify(again) && JSON.stringify(days) === JSON.stringify(afterHours),
    before,
    events: events.map(({ kind, subject }) => [kind, subject]),
    left: yield* listed
  }
  yield* (yield* Files).write(join(project, ".mstack", "state", "seen.json"), JSON.stringify(seen))
  yield* store.transaction((tx) => tx.event({ actor: "try-days", kind: "session.tried", subject: "try-days", data: {} }))
  yield* Effect.never
})

export default fiber<Host>({ name: "only", holds: "the test of the days", run: all as Effect.Effect<void, Error, Host> })
