import { Clock, Effect, Schedule } from "effect"
import { datesOf } from "../../../core/infrastructure/dates.ts"
import { lastReading, readInfrastructure } from "../../../core/infrastructure/read.ts"
import { infrastructureCto } from "../../../core/infrastructure/route.ts"
import { lastTimes } from "../../../core/infrastructure/triggers.ts"
import { Place } from "../../../core/program/place.ts"
import { today } from "../../../core/records/write.ts"
import { Address } from "../../../core/schema/address.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Jobs, Schedules } from "../../../core/services/host.ts"
import { Files, Git } from "../../../core/services/platform.ts"
import { Records } from "../../../core/services/records.ts"
import { Store } from "../../../core/services/store.ts"
import { Dsh } from "../../roles/dsh.ts"
import type { Host } from "../host.ts"
import { restIfItFails, startOrLater } from "../rest.ts"
import { settings } from "../../../core/settings.ts"

const generalCto = Address.make("general-cto")

/** The hours of the target, or while there is none the ones of `mstack.yaml`. */
const hours = Effect.gen(function*() {
  const records = yield* Records
  const target = yield* records.find("architecture-target")
  return target?.value.header.read_at ?? (yield* records.mstackYaml()).infrastructure_read_at
})

/** Whether an hour passed since the last reading. With no hours at all, once in each start. */
export const isDue = (isStart: boolean) =>
  Effect.gen(function*() {
    const its = yield* hours
    if (its === undefined) return isStart
    const [hour] = lastTimes(its, yield* Clock.currentTimeMillis, 1)
    const read = yield* lastReading
    return hour !== undefined && (read === undefined || read < hour)
  })

const readOnce = Effect.gen(function*() {
  const needs = yield* Effect.context<Files | Git | Place | Records | Store>()
  yield* startOrLater(yield* Jobs, "infrastructure read", Effect.provideContext(restIfItFails(Effect.asVoid(readInfrastructure()), (yield* settings).duties), needs))
})

/** The records that the days in dsh were made from, and the day when they were. */
export interface KeptDays {
  from: string | undefined
}

/** The days to come of the credentials and of the drills, again each time that the records change. The ones that came are events. */
export const keepDays = Effect.fnUntraced(function*(kept: KeptDays) {
  const day = yield* today
  const from = `${yield* (yield* Records).commit} ${day}`
  if (from === kept.from) return
  const days = (yield* datesOf).flatMap(({ due }) => (due > day ? [due] : []))
  const store = yield* Store
  const known = yield* store.rows("session", { address: { in: [infrastructureCto, generalCto] }, dsh_session: { not: null } }, { order: ["-last_seen_at"], limit: 1 })
  // dsh makes no task for nobody. Until somebody works here, each hour looks at the days by itself
  if (known[0] === undefined) return
  yield* (yield* Schedules).setDays(days, known[0].id)
  kept.from = from
})

export default fiber<Host>({
  name: "infrastructure",
  holds: "what comes from production, the triggers of the stage, and the days of the credentials and the drills",
  run: Effect.gen(function*() {
    let isStart = true
    const kept: KeptDays = { from: undefined }
    const { logger } = yield* Dsh
    const pass = Effect.gen(function*() {
      const due = yield* isDue(isStart)
      isStart = false
      if (due) yield* readOnce
      yield* Effect.catch(keepDays(kept), ({ message }) => Effect.sync(() => logger.error(`the days of the infrastructure are not in dsh: ${message}`)))
    })
    yield* Effect.repeat(pass, Schedule.spaced("1 minute"))
  })
})
