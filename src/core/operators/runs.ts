import { Effect } from "effect"
import type { Address } from "../schema/address.ts"
import { dutyId, dutyMessageId, dutyRevision } from "../schema/duties.ts"
import type { DutyFacts } from "../schema/duties.ts"
import type { Slug, Time } from "../schema/ids.ts"
import type { RunbookRunRow } from "../schema/tables/index.ts"
import type { ProjectTables, ProjectWrites, Reads } from "../services/store.ts"
import type { KnownRunbook } from "./runbooks.ts"

// The runs of the runbooks. One goes on until it has a report, or until another one of the same runbook begins.

const goesOn = { in: ["due", "running"] } as const

/** The runs with no report: at most one of each runbook. */
export const openRuns = (reads: Reads<ProjectTables>) => reads.rows("runbook_run", { state: goesOn }, { order: ["due_at", "runbook"] })

export const openRun = (reads: Reads<ProjectTables>, runbook: Slug) => reads.row("runbook_run", { runbook, state: goesOn }, { order: ["-due_at"] })

/** What is owed, after "You owe". */
export const saysRun = ({ due_at, runbook }: DutyFacts<"operate">) =>
  `the run of the runbook \`${runbook}\` that was due at ${due_at}: follow it, and report it with \`runbook_report\``

/** One that did not report is over when the next one begins: a report is of the last one. */
const insertRun = Effect.fnUntraced(function*(tx: ProjectWrites, run: Pick<RunbookRunRow, "runbook" | "due_at" | "session" | "state">) {
  yield* tx.update("runbook_run", { runbook: run.runbook, state: goesOn }, { state: "stopped" })
  yield* tx.insert("runbook_run", { ...run, report_path: null, report_sha256: null, at: tx.at })
})

/** The id of the first message of its duty. The ones after it are of a run that has a session already. */
const firstMessage = (address: Address, facts: DutyFacts<"operate">) =>
  dutyMessageId({ duty: dutyId({ kind: "operate", subject: facts.runbook, address }), revision: dutyRevision("operate", facts), given: 0, attempt: 0 })

/** The first message of its duty. dsh said it already, so it is written as one that was given and nobody gives it twice. */
const keepAsGiven = Effect.fnUntraced(function*(tx: ProjectWrites, { address, facts, session }: { readonly address: Address; readonly facts: DutyFacts<"operate">; readonly session: RunbookRunRow["session"] }) {
  const { runbook } = facts
  const message = yield* tx.send({
    kind: "duty",
    id: firstMessage(address, facts),
    from: "supervisor",
    to: address,
    subject: runbook,
    body: { text: `You owe ${saysRun(facts)}.` }
  })
  const row = (yield* tx.row("outbox", { message }))!
  yield* tx.insert("inbox", {
    message,
    address,
    kind: row.kind,
    subject: row.subject,
    from_address: row.from_address,
    reply_to: row.reply_to,
    wakes: row.wakes,
    // Its turn is over, or it was cut before this: it is given again, as something that was tried
    ...(session === null ? { state: "waiting", given_to: null, attempts: 1 } as const : { state: "given", given_to: session, attempts: 0 } as const),
    body_path: row.body_path,
    body_sha256: row.body_sha256,
    at: tx.at
  })
})

/**
 * dsh began a turn because its hour came. dsh says the last hour of each runbook again after a start, so one that is known
 * changes nothing. Gives whether it was new.
 */
export const beganAtItsHour = Effect.fnUntraced(function*(tx: ProjectWrites, address: Address, facts: DutyFacts<"operate">) {
  if ((yield* tx.row("runbook_run", facts)) !== undefined) return false
  const atWork = yield* tx.row("session", { address, state: { in: ["busy", "waiting"] } })
  const session = atWork?.id ?? null
  yield* insertRun(tx, { ...facts, session, state: session === null ? "due" : "running" })
  yield* keepAsGiven(tx, { address, facts, session })
  return true
})

/** A flag asks for it, at the hour of the flag. One that is at work goes first, and a flag asks once. */
export const askedByFlag = Effect.fnUntraced(function*(tx: ProjectWrites, runbook: Slug, due_at: Time) {
  if ((yield* tx.row("runbook_run", { runbook, due_at })) !== undefined || (yield* openRun(tx, runbook)) !== undefined) return false
  yield* insertRun(tx, { runbook, due_at, session: null, state: "due" })
  return true
})

/** The runs that the loop gave to a session, with which one. */
export const givenRuns = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, runbooks: ReadonlyArray<KnownRunbook>) {
  const due = (yield* reads.rows("runbook_run", { state: "due" })).flatMap(({ due_at, runbook }) => {
    const its = runbooks.find(({ name }) => name === runbook)
    return its === undefined ? [] : [{ runbook, due_at, message: firstMessage(its.address, { runbook, due_at }) }]
  })
  if (due.length === 0) return []
  const given = yield* reads.rows("inbox", { state: "given", message: { in: due.map(({ message }) => message) } })
  return due.flatMap(({ due_at, message, runbook }) => {
    const session = given.find((one) => one.message === message)?.given_to
    return session == null ? [] : [{ runbook, due_at, session }]
  })
})
