import { Clock, Effect } from "effect"
import { flagIdOf, raiseFlag } from "../../core/duties/state/raise-flag.ts"
import { settings } from "../../core/settings.ts"
import { markWhatWasCut } from "../../core/state/recover.ts"
import type { Address } from "../../core/schema/address.ts"
import type { EventData } from "../../core/schema/events.ts"
import type { Uuid } from "../../core/schema/ids.ts"
import type { EventRow, SessionRow } from "../../core/schema/tables/index.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import type { ProjectWrites } from "../../core/services/store.ts"
import { Workspaces } from "../../core/services/workspaces.ts"
import { rebuild } from "../../core/program/contracts/rebuild.ts"
import { Dsh } from "../roles/dsh.ts"
import { Finish } from "./finish.ts"
import { endSession } from "./over.ts"
import { tellOwner } from "../../core/duties/state/tell-owner.ts"
import { textsForOwner } from "./owner.ts"
import { giveUp } from "./pass-up.ts"
import { crashReasons } from "./passed-to.ts"
import { withDefaults } from "./settings.ts"
import { putBack } from "./put-back.ts"
import { tasksNow } from "./settle.ts"
import { ctoAbove, passedUp } from "./task.ts"

// What was going on when dsh ended is not going on now: steps 3 to 6 of the recovery in 02-state.md. `supervise` did the
// first two. A step that fails does not hold the others: it is said, and what it left is found again at the next start.

const orSaid = Effect.fnUntraced(function*<A, E extends { readonly message: string }, R>(what: string, work: Effect.Effect<A, E, R>) {
  const { logger } = yield* Dsh
  return yield* work.pipe(Effect.catch((error) => Effect.as(Effect.sync(() => logger.error(`${what}: ${error.message}`)), undefined)))
})

const finishIntents = Effect.gen(function*() {
  const store = yield* Store
  const finish = yield* Finish
  const { logger } = yield* Dsh
  for (const intent of yield* store.rows("intent", { done_at: null }, { order: ["at"] })) {
    const its = finish[intent.kind]
    if (its === undefined) continue
    const what = `the ${intent.kind} of ${intent.subject}`
    yield* its(intent).pipe(
      Effect.andThen(Effect.sync(() => logger.warn(`${what} was cut halfway, and it is finished`))),
      Effect.catch((error) =>
        Effect.andThen(
          Effect.sync(() => logger.error(`${what} was cut halfway, and it cannot be finished: ${error.message}`)),
          raiseFlag(store, {
            facts: ["intent", intent.id, error.message],
            subject: intent.subject,
            text: `${what[0]!.toUpperCase()}${what.slice(1)} was cut halfway on ${intent.at}, and mstack cannot finish it: ${error.message}\n\nIt is tried again at the next start.`
          })
        ))
    )
  }
})

const sessionIn = ({ data }: EventRow) => (data as EventData["session.resumed" | "session.fell"]).session

/** `seen`: when the last dsh was seen for the last time. */
const isShort = (cameBack: EventRow, seen: number, seconds: number) => seen - Date.parse(cameBack.at) < seconds * 1000

/** The ones that were coming back when dsh ended: none of them got to a turn since, and it was a moment before. */
const comingBack = Effect.fnUntraced(function*(seen: number, seconds: number) {
  const store = yield* Store
  return yield* Effect.filter(yield* store.rows("session", { state: "idle" }), ({ address, id, last_seen_at }) =>
    Effect.map(store.row("event", { subject: address, kind: { in: ["session.resumed", "session.fell"] } }, { order: ["-seq"] }), (last) =>
      last?.kind === "session.resumed" && sessionIn(last) === id && isShort(last, seen, seconds) && (last_seen_at === null || last_seen_at <= last.at)))
})

/** The ones that repeatedly crashed soon after resuming, of those that dsh was at when it ended. */
const fell = Effect.fnUntraced(function*(suspects: ReadonlyArray<SessionRow>, seen: number) {
  const store = yield* Store
  const { resume_seconds, resume_failures: mostFalls } = (yield* settings).duties
  const found: Array<SessionRow> = []
  for (const row of suspects) {
    const events = yield* store.rows("event", { subject: row.address, kind: { in: ["session.resumed", "session.fell"] } }, { order: ["-seq"], limit: mostFalls * 2 - 1 })
    const [last, ...before] = events.filter((event) => sessionIn(event) === row.id)
    if (last?.kind !== "session.resumed" || !isShort(last, seen, resume_seconds)) continue
    // A resume without a fall starts a new streak.
    if (Array.from({ length: mostFalls - 1 }, (_, at) => before[at * 2]).every((one) => one?.kind === "session.fell")) found.push(row)
    yield* store.transaction((tx) =>
      tx.event({ actor: "supervisor", kind: "session.fell", subject: row.address, data: { session: row.id, address: row.address } }))
  }
  return found
})

/** What an address owes goes to the role above. */
const giveUpDuties = Effect.fnUntraced(function*<E, R>(address: Address, why: "fell" | "opening", body: (tx: ProjectWrites) => Effect.Effect<unknown, E, R>) {
  const store = yield* Store
  const { logger } = yield* Dsh
  const tasks = (yield* tasksNow).filter(({ who, waits }) => who === address && waits === null)
  const its = yield* Effect.forEach(tasks, (task) => Effect.map(passedUp(task, why), (up) => ({ task, up })))
  yield* store.transaction((tx) =>
    Effect.andThen(
      body(tx),
      Effect.forEach(its, ({ task, up }) => up === undefined ? Effect.void : giveUp(tx, task, up), { discard: true })
    ))
  logger.error(`${address}: ${crashReasons((yield* settings).duties)[why]}`)
})

const giveUpSessions = (rows: ReadonlyArray<SessionRow>, reason: string) =>
  Effect.forEach(rows, (row) => giveUpDuties(row.address, "fell", (tx) => endSession(tx, row, reason)), { discard: true })

const cutOpening = "dsh ended while it was opened"

/** An address whose new session takes dsh down each time. Nothing opens another one until somebody gives it something. */
const giveUpOpening = Effect.fnUntraced(function*({ address, id }: SessionRow) {
  const store = yield* Store
  const to = yield* ctoAbove(address)
  // Without the general CTO nobody works, so it is tried again, and the owner has what it owed
  if (to === undefined) return yield* giveUpDuties(address, "opening", () => Effect.void)
  const waiting = yield* store.rows("inbox", { address, state: "waiting" })
  yield* giveUpDuties(address, "opening", (tx) =>
    Effect.forEach(waiting, ({ message }) => tx.update("inbox", { address, message, state: "waiting" }, { state: "dropped" }), { discard: true }))
  yield* raiseFlag(store, {
    facts: ["opening", id],
    subject: address,
    text: `${crashReasons((yield* settings).duties).opening} for ${address}, so mstack does not open it for what it had. ` +
      `What it owed is with the role above it. These messages were taken from it, and \`mstack send\` or \`mstack direct\` tries again:\n\n` +
      (waiting.map(({ from_address, kind, message, subject }) => `- ${kind} from ${from_address}, about ${subject}, id ${message}`).join("\n") || "- none"),
    to
  })
})

/** The sessions that were opening end. dsh may have made them, but nobody knows which ones they are. */
const endOpenings = Effect.fnUntraced(function*(tx: ProjectWrites, limit: number, reason: string) {
  const starting = yield* tx.rows("session", { state: "starting" })
  return yield* Effect.forEach(starting, Effect.fnUntraced(function*(row) {
    const last = yield* tx.rows("event", { subject: row.address, kind: { in: ["session.started", "session.ended"] } }, { order: ["-seq"], limit: limit - 1 })
    const isAgain = last.length === limit - 1 && last.every(({ kind, data }) => kind === "session.ended" && (data as { readonly reason: string }).reason === cutOpening)
    yield* endSession(tx, row, isAgain ? reason : cutOpening)
    return { row, isAgain }
  }))
})

const cutSessions = Effect.gen(function*() {
  const store = yield* Store
  const { logger } = yield* Dsh
  // When the last dsh was seen for the last time. The fiber that writes it starts after this
  const seen = yield* store.row("service", { name: "dsh" })
  const { checks, sessions } = yield* markWhatWasCut
  const { duties } = yield* settings
  const reasons = crashReasons(duties)
  const opening = yield* store.transaction((tx) =>
    Effect.gen(function*() {
      // Also the ones of a cut between marking them and this line: nothing is given to a session of a dsh that ended
      const given = yield* tx.rows("inbox", { state: "given" })
      for (const session of new Set(given.flatMap(({ given_to }) => given_to ?? []))) yield* putBack(tx, session)
      return yield* endOpenings(tx, duties.opening_failures, reasons.opening)
    })
  )
  const cut = [
    ...sessions.map(({ address }) => `the turn of ${address}`),
    ...opening.map(({ row }) => `the opening of ${row.address}`),
    ...checks.map(({ suite, tree_key }) => `the ${suite} checks of ${tree_key}`)
  ]
  for (const what of cut) logger.warn(`${what} was cut when dsh ended, and starts again`)
  const at = seen?.seen_at == null ? yield* Clock.currentTimeMillis : Date.parse(seen.seen_at)
  // One that did not get to be there is the one that did it, and the others were only there
  const back = yield* comingBack(at, duties.resume_seconds)
  yield* giveUpSessions(yield* fell(back.length > 0 ? back : sessions, at), reasons.fell)
  yield* Effect.forEach(opening.filter(({ isAgain }) => isAgain), ({ row }) => giveUpOpening(row), { discard: true })
})

const settler = "general-cto" as Address

/** A change that is only in one of the two is a flag: nobody knows which one is right. */
const compareChanges = Effect.gen(function*() {
  const store = yield* Store
  const inRecords = new Set((yield* (yield* Records).list("change")).flatMap(({ id, value: { header } }) => header.outcome === "open" ? [id] : []))
  const inStore = new Set((yield* store.rows("change", { state: { in: ["opening", "open"] } })).map(({ name }) => name as string))
  const cut = new Set((yield* store.rows("intent", { done_at: null })).map(({ subject }) => subject))
  const only = (some: ReadonlySet<string>, others: ReadonlySet<string>) => [...some].filter((name) => !others.has(name) && !cut.has(name))
  /** Gives when it was raised, now or before. */
  const flag = Effect.fnUntraced(function*(name: string, text: string) {
    const facts = ["change", name, text]
    yield* raiseFlag(store, { facts, subject: name, text, to: settler })
    return Date.parse((yield* store.row("flag", { id: flagIdOf(facts) }))!.at)
  })
  for (const name of only(inRecords, inStore)) {
    const since = yield* flag(name, `The records say that the change \`${name}\` is open, and the store does not have it, so nobody works on it. ` +
      "`mstack rebuild` makes the store again from the records and the branches. " +
      `Only the ${rebuild.forms.only.who.join(" or the ")} can run it, with the team stopped, and they have a notice that says so. ` +
      "Settle this flag when `mstack status` has the change.")
    // One for each flag: `rebuild` takes the flags away, so a change that is lost again is said again. And a start that was
    // cut between the two finds the flag, and says the other one
    yield* tellOwner({ kind: "stopped", name: `lost-${name}`, since, ...(yield* textsForOwner).changeLost({ change: name }) })
  }
  for (const name of only(inStore, inRecords)) {
    yield* flag(name, `The store has the change \`${name}\` open, and the records do not say so. If it ended, abandon it. If not, its record was lost: write it again.`)
  }
})

/** More rows of the same kind in the same mailbox do not make another flag. */
const flagUnknownMessages = Effect.gen(function*() {
  const store = yield* Store
  for (const { mailbox, address, kind, count } of yield* store.unknownMessages) {
    const facts = ["unknown-message", mailbox, address, kind]
    yield* raiseFlag(store, {
      facts,
      subject: `unknown-message/${flagIdOf(facts)}`,
      text: `The ${mailbox} of ${address} has ${count} ${count === 1 ? "message" : "messages"} of unknown kind \`${kind}\`. This version keeps that mail but skips delivery.`
    })
  }
})

export const recover = Effect.gen(function*() {
  yield* orSaid("unknown messages were not counted", flagUnknownMessages)
  yield* orSaid("what was cut halfway is not finished", finishIntents)
  yield* orSaid("what was going on is not marked as cut", cutSessions)
  yield* orSaid("the workspaces are not repaired", Effect.flatMap(Workspaces, ({ repair }) => repair))
  yield* orSaid("the changes of the records are not compared with the store", compareChanges)
}).pipe(withDefaults)
