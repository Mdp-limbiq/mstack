import { parseCronInput } from "@deepseek-ai/dsh-schedule"
import type { ScheduleCatalogEntry, ScheduleService } from "@deepseek-ai/dsh-schedule"
import { SessionId } from "@deepseek-ai/dsh-session"
import { Clock, Effect, Layer, Queue, Schedule, Stream, SubscriptionRef } from "effect"
import { eventsOfNow } from "../../core/infrastructure/state.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Uuid } from "../../core/schema/ids.ts"
import type { Day } from "../../core/schema/ids.ts"
import { NotOpen, Schedules } from "../../core/services/host.ts"
import type { ScheduledTask } from "../../core/services/host.ts"
import { Store } from "../../core/services/store.ts"
import { ask, Dsh } from "../roles/dsh.ts"
import { AtWork } from "./at-work.ts"
import type { Host } from "./host.ts"
import { hourOf, listenToHours, saysItsHour } from "./hour-begins.ts"
import type { Hour } from "./hour-begins.ts"
import { choiceOf, sessionOf } from "./session-of.ts"

/** All the tasks of this dsh are of mstack: no role has the tool that makes one. */
const mostTasks = 500

const promptOf = ({ runbook }: ScheduledTask) =>
  `${saysItsHour(runbook)} Follow it now, step by step, and report it with \`runbook_report\`.`

/** dsh keeps the hours in its own words, `1,2,3` as `1-3`, so they are compared in them. One that it cannot read is of no task. */
const hoursIn = ({ cron, time_zone }: ScheduledTask) => {
  try {
    return parseCronInput({ expression: cron, time_zone })
  } catch {
    return undefined
  }
}

/** The same hour, maybe for another session: the one that it has now goes on, also when it came and nobody was there. */
const isOf = (one: ScheduleCatalogEntry, task: ScheduledTask) => {
  if (one.status !== "active" || one.kind !== "cron" || one.title !== task.runbook) return false
  const hours = hoursIn(task)
  return hours !== undefined && one.expression === hours.expression && one.timeZone === hours.timeZone
}

const isSame = (one: ScheduleCatalogEntry, task: ScheduledTask, session: Uuid) =>
  isOf(one, task) && one.prompt === promptOf(task) && one.target.kind === "session" && one.target.sessionId === SessionId(session)

/** In UTC, as every day of the records. */
const startOf = (day: Day) => `${day}T00:00:00.000Z`
const promptOfDay = (day: Day) => `What the records say for ${day}: a credential to change, or the drill of a restore. mstack writes its events, and no turn begins with this.`

const cameFor = (session: Uuid, now: number) => (one: ScheduleCatalogEntry) =>
  one.kind === "at" && one.status === "active" && one.target.kind === "session" && one.target.sessionId === SessionId(session) && Date.parse(one.scheduledAt) <= now

/** One that failed at its hour is not tried again by dsh until some task is written. */
const lateAfter = 60_000

const make = Effect.gen(function*() {
  const dsh = yield* Dsh
  const services = yield* Effect.context<Exclude<Host, Schedules>>()

  const calls = <A>(what: string, call: (schedule: ScheduleService) => Promise<A>) =>
    Effect.suspend(() => {
      const schedule = dsh.get("schedule")
      return schedule === undefined
        ? Effect.fail(new Unavailable({ needs: "dsh: its schedule", says: "its profile does not have it" }))
        : ask(what, () => call(schedule))
    })
  const all = Effect.map(calls("its tasks", (schedule) => schedule.list({ limit: mostTasks })), ({ items }) => items)

  // It does not wait for admission: the other tasks of dsh would wait with it
  const open = Effect.fnUntraced(function*(session: Uuid) {
    // A day needs no session: its events are owed, and the loop gives them all together in a new one. The task goes away in the
    // next pass, that finds its day behind
    if ((yield* all).some(cameFor(session, yield* Clock.currentTimeMillis))) {
      yield* eventsOfNow
      return yield* new NotOpen({ session })
    }
    // In a pause nothing begins. Its hour is not lost: it is asked again when the project goes on
    if ((yield* SubscriptionRef.get((yield* AtWork).mode)) !== "run") return yield* new NotOpen({ session })
    const row = yield* (yield* Store).row("session", { id: session })
    if (row === undefined) return yield* new NotOpen({ session })
    const id = yield* sessionOf(row.address, yield* choiceOf(row.address))
    const agent = dsh.agents.get(SessionId(id))
    return agent === undefined ? yield* new NotOpen({ session }) : agent
  })
  dsh.on("schedule/resolve-agent", (session) => Effect.runPromiseWith(services)(open(Uuid.make(session))))

  const hours = yield* Queue.unbounded<Hour>()
  yield* listenToHours(all, hours).pipe(Effect.provideContext(services))

  const deliveries = new Map<string, string>()
  let askedAt = 0
  /** Writing the same title makes dsh look at all of them again, and keeps the hour that came. */
  const askLate = Effect.fnUntraced(function*(tasks: ReadonlyArray<ScheduleCatalogEntry>) {
    const now = yield* Clock.currentTimeMillis
    const late = tasks.find(({ scheduledAt, status }) => status === "active" && now - Date.parse(scheduledAt) > lateAfter)
    if (late === undefined || now - askedAt < lateAfter) return
    askedAt = now
    yield* calls("a task that is late", (schedule) => schedule.edit({ id: late.id, action: "update", patch: { title: late.title } }))
  })

  return Schedules.of({
    set: (tasks) =>
      Effect.gen(function*() {
        const known = yield* all
        for (const { id } of known.filter((one) => one.kind === "cron" && !tasks.some((task) => isOf(one, task)))) {
          yield* calls("taking a task away", (schedule) => schedule.edit({ id, action: "delete" }))
        }
        // One whose session does not open takes the hour of no other one
        const [, faults] = yield* Effect.partition(tasks, Effect.fnUntraced(function*(task) {
          const session = yield* sessionOf(task.address, yield* choiceOf(task.address))
          const target = { kind: "session", sessionId: SessionId(session) } as const
          const one = known.find((its) => isOf(its, task))
          if (one !== undefined && isSame(one, task, session)) return
          yield* calls("a task", (schedule) =>
            one === undefined
              ? schedule.create({
                title: task.runbook,
                prompt: promptOf(task),
                target,
                timing: { kind: "cron", cron: { expression: task.cron, time_zone: task.time_zone } }
              })
              : schedule.edit({ id: one.id, action: "update", patch: { prompt: promptOf(task), target } }))
        }, (effect, task) => Effect.mapError(effect, ({ message }) => `${task.runbook}: ${message}`)))
        if (faults.length > 0) return yield* Effect.fail(new Error(faults.join("; ")))
      }).pipe(
        Effect.provideContext(services),
        Effect.mapError((error) => new Unavailable({ needs: "the runbooks that have an hour", says: error.message }))
      ),
    setDays: (days, session) =>
      Effect.gen(function*() {
        const known = (yield* all).filter(({ kind }) => kind === "at")
        const wanted = new Set<string>(days.map(startOf))
        const isThere = (at: string) => known.some(({ scheduledAt, status }) => status === "active" && Date.parse(scheduledAt) === Date.parse(at))
        for (const { id } of known.filter(({ scheduledAt, status }) => status !== "active" || !wanted.has(new Date(scheduledAt).toISOString()))) {
          yield* calls("taking a day away", (schedule) => schedule.edit({ id, action: "delete" }))
        }
        for (const day of new Set(days)) {
          if (isThere(startOf(day))) continue
          yield* calls("a day", (schedule) =>
            schedule.create({ title: day, prompt: promptOfDay(day), target: { kind: "session", sessionId: SessionId(session) }, timing: { kind: "at", at: startOf(day) } }))
        }
      }),
    due: Stream.merge(
      Stream.fromQueue(hours),
      // The last ones are said again after a start, and for a turn that did not begin. One that is behind another turn waits for its own
      Stream.fromSchedule(Schedule.spaced("5 seconds")).pipe(
        Stream.mapEffect(() => Effect.catch(Effect.tap(all, askLate), () => Effect.succeed([]))),
        Stream.flatMap((tasks) =>
          Stream.fromIterable(tasks.flatMap((one) => {
            const { id, lastDelivery } = one
            if (lastDelivery === undefined || deliveries.get(id) === lastDelivery.scheduledAt) return []
            if ((dsh.agents.get(lastDelivery.targetSessionId)?.status ?? "idle") !== "idle") return []
            deliveries.set(id, lastDelivery.scheduledAt)
            return hourOf(one) ?? []
          })))
      )
    )
  })
})

/** The tasks of dsh: the ones with an hour, each for the session of its address, and the days of the infrastructure. */
export const layerSchedules = Layer.effect(Schedules, make)
