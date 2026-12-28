import { Clock, Cron, Effect, Result } from "effect"
import { flagToRaise } from "../duties/state/raise-flag.ts"
import { Place } from "../program/place.ts"
import { recordsRef } from "../records/places.ts"
import type { Uuid } from "../schema/ids.ts"
import { canonical } from "../schema/hash.ts"
import type { Trigger } from "../schema/records/architecture-stage.ts"
import type { StageId } from "../schema/records/architecture-stage.ts"
import { stagesOf } from "../schema/records/architecture-target.ts"
import type { Target } from "../schema/records/architecture-target.ts"
import { recordKinds } from "../schema/records/index.ts"
import type { Measure } from "../schema/records/measure.ts"
import { Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import type { InfraEventRow } from "../schema/tables/index.ts"
import type { ProjectWrites } from "../services/store.ts"
import { answerTriggers, didMove, eventId, eventMessage, readEvent, subjectOfTrigger } from "./events.ts"
import type { TriggerFacts } from "./events.ts"
import { infrastructureCto } from "./route.ts"
import { answeredSoFar, enter } from "./state.ts"

// Each trigger of the current stage against the last value of its measure.

/** How many values who answers gets to see where it goes. */
const mostValues = 5
/** In how many of the hours of reading in a row a value may be missing, before nobody is reading it. */
const mostMissed = 2

export type Reached = "nothing yet" | "not near" | "near" | "full"

export interface TriggerNow {
  readonly stage: StageId
  readonly trigger: Trigger
  readonly subject: string
  /** The oldest first, and the last one is the one that counts. */
  readonly values: ReadonlyArray<Measure>
  readonly reached: Reached
}

const isPast = (value: number, limit: number | null, side: Trigger["when"]) => limit !== null && (side === "over" ? value >= limit : value <= limit)

const reachedBy = ({ full, near, when }: Trigger, last: Measure | undefined): Reached =>
  last === undefined ? "nothing yet" : isPast(last.value, full, when) ? "full" : isPast(last.value, near, when) ? "near" : "not near"

/** The ones of the stage where the project is. None, when there is no stage. */
export const triggersNow = Effect.gen(function*() {
  const records = yield* Records
  const target = (yield* records.find("architecture-target"))?.value.header
  const stage = target?.stage ?? null
  if (target === undefined || stage === null) return undefined
  const its = (yield* records.find("architecture-stage", stage))?.value.header
  const measures = its === undefined || its.triggers.length === 0 ? [] : yield* records.measures
  const inOrder = measures.toSorted((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  const triggers = (its?.triggers ?? []).map((trigger): TriggerNow => {
    const values = inOrder.filter(({ measure, unit }) => measure === trigger.measure && unit === trigger.unit)
    return { stage, trigger, subject: subjectOfTrigger(stage, trigger.id), values, reached: reachedBy(trigger, values.at(-1)) }
  })
  return { target, stage, triggers, measures: inOrder }
})
export type StageTriggers = NonNullable<Effect.Success<typeof triggersNow>>

/** The last hours of a schedule until now, the newest first. */
export const lastTimes = ({ cron, time_zone }: Target["read_at"], now: number, count: number): ReadonlyArray<number> => {
  const parsed = Cron.parse(cron, time_zone)
  if (Result.isFailure(parsed)) return []
  const times: Array<number> = []
  // `prev` is the one before a time, so the one of this same minute is asked for a moment later
  let from = now + 1000
  try {
    while (times.length < count) {
      from = Cron.prev(parsed.success, new Date(from)).getTime()
      times.push(from)
    }
  } catch {
    // The 30th of February never comes, and that is how it says so
  }
  return times
}

const lineOfNext = ({ stage, target }: StageTriggers): string | null => {
  const at = stagesOf(target).indexOf(stage) + 1
  const next = target.stages[at]
  return at === 0 || next === undefined ? null : `${stagesOf(target)[at]!}: ${next.line}`
}

const factsOf = (now: StageTriggers, { reached, trigger: { full, lead, measure, near, unit, when }, values }: TriggerNow): TriggerFacts | undefined => {
  const [first, ...rest] = values.slice(-mostValues).map(({ at, value }) => ({ at, value }))
  if (first === undefined || near === null || full === null || (reached !== "near" && reached !== "full")) return undefined
  return { measure, unit, when, near, full, lead, values: [first, ...rest], reached, next: lineOfNext(now) }
}

const definition = ({ full, measure, near, unit, when }: TriggerFacts) => canonical([measure, unit, when, near, full])

const eventOf = (id: Uuid, subject: string, facts: TriggerFacts) => ({ kind: "trigger.near", id, subject, facts }) as const
const readTrigger = (row: InfraEventRow) => Effect.map(readEvent(row), ({ facts }) => facts as TriggerFacts)

/**
 * One row while nobody answered it, and one message for each of `near` and `full`. Once `near` was answered only `full` says
 * more, and once `full` was, nothing does. A trigger that another architecture defined again is another one.
 */
const tell = Effect.fnUntraced(function*(tx: ProjectWrites, subject: string, facts: TriggerFacts, before: ReadonlyMap<string, string>) {
  const rows = yield* Effect.forEach(yield* tx.rows("infra_event", { kind: "trigger.near", subject }, { order: ["at"] }), (row) =>
    Effect.map(readTrigger(row), (was) => ({ row, was })))
  const open = rows.find(({ row }) => row.answered_at === null)
  if (open !== undefined) {
    if (open.was.reached === facts.reached || open.was.reached === "full") return false
    yield* tx.update("infra_event", { id: open.row.id }, { facts, at: tx.at })
    yield* tx.send(eventMessage(eventOf(open.row.id, subject, facts)))
    return true
  }
  const answered = rows.filter(({ was }) => definition(was) === definition(facts))
  if (answered.some(({ was }) => was.reached === facts.reached || was.reached === "full")) return false
  // The store may have been made again: what `infrastructure/state.md` answered is not told again
  const idAs = (reached: TriggerFacts["reached"]) => eventId("trigger.near", subject, [definition(facts), reached])
  return yield* enter(tx, eventOf(idAs(facts.reached), subject, facts), before.get(idAs(facts.reached)) ?? before.get(idAs("full")))
})

/** When the file of the stage was written last: before that nobody measured for it. */
const writtenAt = Effect.fnUntraced(function*(stage: StageId) {
  const { path } = yield* (yield* Place).project
  const [last] = yield* (yield* Git).log(path, recordsRef, { paths: [recordKinds["architecture-stage"].path(stage)], limit: 1 })
  return last === undefined ? undefined : Date.parse(last.at)
})

/** The flag of a trigger that nobody measures. One for each time that its values stop. */
const missedOf = Effect.fnUntraced(function*({ measures, stage, target }: StageTriggers, { subject, trigger, values }: TriggerNow, now: number) {
  const last = values.at(-1)
  const since = last === undefined ? yield* writtenAt(stage) : Date.parse(last.at)
  if (since === undefined) return undefined
  // The first reading after a value is the one that finds it
  const most = last === undefined ? mostMissed : mostMissed + 1
  const times = lastTimes(target.read_at, now, most)
  if (times.length < most || times.at(-1)! <= since) return undefined
  const other = measures.filter(({ measure }) => measure === trigger.measure).at(-1)
  return {
    facts: ["infrastructure", subject, "not measured", trigger.measure, trigger.unit, new Date(since).toISOString()],
    subject,
    to: infrastructureCto,
    text: `Nobody measures \`${trigger.measure}\` in \`${trigger.unit}\`, for the trigger \`${trigger.id}\` of the stage \`${stage}\`: ` +
      `${last === undefined ? "no value came" : `the last value is of ${last.at}, and no other one came`} in ${mostMissed} of the hours of \`read_at\` in a row. ` +
      `A trigger that nobody reads is not a trigger, and the next stage would be asked for too late.\n\n` +
      (other === undefined || other.unit === trigger.unit ? "" : `The last value of that name came in \`${other.unit}\`.\n\n`) +
      `Look whether the job that writes \`measures.ndjson\` in the branch \`mstack/evidence\` still runs, and what it writes.`
  }
})

/** One stage was the goal when it was decided, and another target put stages after it. Nothing would say when the next one is needed. */
const noTriggerOf = ({ stage, target, triggers }: StageTriggers) =>
  triggers.length > 0 || stagesOf(target).at(-1) === stage ? undefined : {
    facts: ["infrastructure", stage, "no trigger", target.from],
    subject: stage,
    to: infrastructureCto,
    text: `The project is in the stage \`${stage}\`, that is not the goal, and it has no trigger. It was decided before the target \`${target.from}\` put stages after it, and nothing says when the next one is needed.\n\n` +
      `Ask for its architecture again, with \`architecture ask <slug> --kind stage\` and \`stage: ${stage}\`, so that it has at least one.`
  }

export interface TriggersRead {
  readonly triggers: ReadonlyArray<TriggerNow>
  /** The ones that somebody was told of now. */
  readonly told: ReadonlyArray<string>
  readonly missing: ReadonlyArray<string>
}

export const readTriggers = Effect.gen(function*() {
  const now = yield* triggersNow
  if (now === undefined) return { triggers: [], told: [], missing: [] } satisfies TriggersRead
  const store = yield* Store
  const at = yield* Clock.currentTimeMillis
  const told: Array<string> = []
  const missing: Array<string> = []
  const reached = now.triggers.flatMap((one) => {
    const facts = factsOf(now, one)
    return facts === undefined ? [] : [{ subject: one.subject, facts }]
  })
  const before = reached.length === 0 ? new Map<string, string>() : yield* answeredSoFar
  for (const { facts, subject } of reached) if (yield* store.transaction((tx) => tell(tx, subject, facts, before))) told.push(subject)
  for (const one of now.triggers) {
    const missed = yield* missedOf(now, one, at)
    if (missed === undefined) continue
    missing.push(one.subject)
    yield* store.transaction(yield* flagToRaise(store, missed))
  }
  const without = noTriggerOf(now)
  if (without !== undefined) yield* store.transaction(yield* flagToRaise(store, without))
  // The records may have moved to another stage meanwhile, after what that move had to answer. A move that comes later answers it
  const entered = (yield* (yield* Records).find("architecture-target"))?.value.header.stage ?? null
  if (told.length > 0 && entered !== null && entered !== now.stage) yield* store.transaction((tx) => answerTriggers(tx, now.stage, didMove(entered)))
  return { triggers: now.triggers, told, missing } satisfies TriggersRead
})
