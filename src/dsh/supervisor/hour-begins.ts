import type { ScheduleCatalogEntry } from "@deepseek-ai/dsh-schedule"
import type { UserMessage } from "@deepseek-ai/dsh-llm"
import { Effect, Queue, Schedule, Stream, SubscriptionRef } from "effect"
import type { Unavailable } from "../../core/schema/errors.ts"
import { Slug, Time, Uuid } from "../../core/schema/ids.ts"
import type { Schedules } from "../../core/services/host.ts"
import { Store } from "../../core/services/store.ts"
import { Dsh } from "../roles/dsh.ts"
import { messageOf } from "../roles/message.ts"
import { AtWork } from "./at-work.ts"
import { newsFor } from "./give.ts"
import type { Host } from "./host.ts"
import { bringFolder } from "./session-of.ts"

// A turn that dsh begins by itself, because an hour came. It has all that the loop gives to a turn: its folder as the base
// is now, its run in the store, and what is now. dsh may keep it behind another turn, so nothing of it is done before.

export type Hour = Stream.Success<Schedules["Service"]["due"]>

const itIsTheHour = "It is the hour of the runbook"
/** How the text of its task begins. dsh also says to a session that a task changed, with its name and without its text. */
export const saysItsHour = (runbook: string) => `${itIsTheHour} \`${runbook}\`.`

/** How long a turn waits for its run to be written. Then it begins anyway, and the run is known at its end. */
const patience = "30 seconds"

export const hourOf = ({ lastDelivery, title }: ScheduleCatalogEntry): Hour | undefined =>
  lastDelivery === undefined
    ? undefined
    : { runbook: Slug.make(title), due_at: Time.make(new Date(lastDelivery.scheduledAt).toISOString()) }

const textIn = ({ content }: UserMessage) => content.map((part) => part.type === "text" ? part.text : "").join("\n")

/** dsh wakes the session first, and then writes of which hour it was, one task after another. */
const hoursOf = Effect.fnUntraced(function*(tasks: Effect.Effect<ReadonlyArray<ScheduleCatalogEntry>, Unavailable>, asks: ReadonlyArray<UserMessage>) {
  const ids = new Set<string>(asks.map(({ id }) => id))
  const its = Effect.map(tasks, (all) => all.filter(({ title }) => asks.some((one) => textIn(one).includes(saysItsHour(title)))))
  const written = yield* its.pipe(Effect.repeat({
    schedule: Schedule.spaced("50 millis"),
    until: (all) => all.every(({ lastDelivery }) => lastDelivery !== undefined && ids.has(lastDelivery.messageId))
  }))
  return written.flatMap((one) => hourOf(one) ?? [])
})

/** The run before it is over now, and not when its hour came: until this turn, a report is of that one. */
const writeRuns = Effect.fnUntraced(function*(hours: Queue.Queue<Hour>, its: ReadonlyArray<Hour>) {
  const store = yield* Store
  yield* Queue.offerAll(hours, its)
  yield* Effect.forEach(its, ({ due_at, runbook }) => store.waitFor(store.row("runbook_run", { runbook, due_at })), { discard: true })
})

/** What it is told besides its hour. Undefined: it does not begin. */
const prepare = Effect.fnUntraced(function*(
  { asks, hours, session, tasks, turn }: {
    readonly asks: ReadonlyArray<UserMessage>
    readonly hours: Queue.Queue<Hour>
    readonly session: Uuid
    readonly tasks: Effect.Effect<ReadonlyArray<ScheduleCatalogEntry>, Unavailable>
    readonly turn: number
  }
) {
  const { logger } = yield* Dsh
  const { mode, reached } = yield* AtWork
  const goesOn = Effect.map(SubscriptionRef.get(mode), (now) => now === "run")
  if (!(yield* goesOn)) return undefined
  const row = yield* (yield* Store).row("session", { id: session })
  if (row === undefined) return undefined
  yield* bringFolder(row.address, row.role)
  yield* reached(session, turn).pipe(
    Effect.andThen(hoursOf(tasks, asks)),
    Effect.flatMap((its) => writeRuns(hours, its)),
    Effect.timeout(patience),
    Effect.catch((error) => Effect.sync(() => logger.warn(`a turn of ${row.address} begins and its run is not written: ${error.message}`)))
  )
  // A pause that came meanwhile stopped who writes the run
  if (!(yield* goesOn)) return undefined
  return yield* newsFor(row.address, session).pipe(
    Effect.catch((error) => Effect.as(Effect.sync(() => logger.warn(`a turn of ${row.address} begins with no word of now: ${error.message}`)), []))
  )
})

/** One that does not begin is known as an hour with no turn, and the loop gives its run when it can. */
export const listenToHours = Effect.fnUntraced(function*(
  tasks: Effect.Effect<ReadonlyArray<ScheduleCatalogEntry>, Unavailable>,
  hours: Queue.Queue<Hour>
) {
  const dsh = yield* Dsh
  const { refused } = yield* AtWork
  const services = yield* Effect.context<Exclude<Host, Schedules>>()
  dsh.on("agent/pre-step", async ({ agent, messages, turn }, next) => {
    // The types that dsh publishes do not name this source
    const asks = messages.filter((one) => (one.source.kind as string) === "schedule" && textIn(one).includes(itIsTheHour))
    if (asks.length === 0) return next()
    const session = Uuid.make(agent.id)
    const news = await Effect.runPromiseWith(services)(prepare({ asks, hours, session, tasks, turn }).pipe(
      Effect.catch((error) => Effect.sync(() => void dsh.logger.error(`a turn of ${session} did not begin at its hour: ${error.message}`)))
    ))
    if (news === undefined) {
      refused.add(session)
      return { kind: "reject" }
    }
    const decision = await next()
    return decision.kind === "reject" ? decision : { ...decision, messages: [...decision.messages, ...news.map(messageOf)] }
  })
})
