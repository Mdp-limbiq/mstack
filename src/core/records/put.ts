import { Effect, Result } from "effect"
import type { Caller } from "../program/caller.ts"
import { Place } from "../program/place.ts"
import { editHeader, editYaml, parseMarkdown, parseYaml } from "../schema/codec.ts"
import { Address } from "../schema/address.ts"
import { Misused, Refused } from "../schema/errors.ts"
import { Commit } from "../schema/ids.ts"
import { printRecord, readRecord, refuseSecretOf } from "../schema/records/index.ts"
import type { BacklogItem, RecordKindName } from "../schema/records/index.ts"
import { Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { MachineStore, Store } from "../services/store.ts"
import type { NewRecord, ValueOf } from "../services/records.ts"
import { heldOfPoint } from "../architectures/points.ts"
import { writeHeld } from "../architectures/write.ts"
import { closeTools, refuseToolPaths } from "../infrastructure/credentials.ts"
import { bringEvents, closeAnswered, eventsOfGoal, eventsOfNow } from "../infrastructure/state.ts"
import { finishOther, leftWith } from "../owner/intents.ts"
import { infrastructureLine } from "../schema/records/project.ts"
import { anyKind, wrongId } from "./kinds.ts"
import { readOpened } from "./machine-files.ts"
import { refuseWriter } from "./may-put.ts"
import { accountOf } from "./opened.ts"
import { refuseLevel } from "./owner-said.ts"
import { isFaulty, together } from "./refusals.ts"
import { rowChanges, tableFaults } from "./roles-table.ts"
import type { RowChange } from "./roles-table.ts"
import { theMachineStore, theStore } from "./stores.ts"

// `record put`: what it asks besides what every write of a record is held to.

const withStore = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.scoped(Effect.flatMap(theStore, (store) => Effect.provideService(work, Store, store)))

type AnyValue = ValueOf<RecordKindName>

export interface PutOrder {
  readonly kind: RecordKindName
  readonly id: string
  readonly rev: number
  readonly text: string
  readonly caller: Caller
}

/** The value of what was given. Its own `rev` is not looked at: a new one may have none. `held`: what a program says of it, and not who writes. */
const readGiven = Effect.fnUntraced(function*({ kind, text }: PutOrder, held: object) {
  const its = anyKind(kind)
  const [edit, header] = its.form === "markdown"
    ? [editHeader, (yield* Effect.fromResult(parseMarkdown(text))).header]
    : [editYaml, yield* Effect.fromResult(parseYaml(text))]
  // Words that are not a header have no `rev` to change, and the schema says what is wrong with them
  const isHeader = header !== null && typeof header === "object" && !Array.isArray(header)
  const whole = isHeader ? yield* Effect.fromResult(edit(text, { rev: 1, ...held })) : text
  return (yield* Effect.fromResult(readRecord(its, whole))) as unknown as AnyValue
})

const marks = ["kind", "goal", "left_out", "proof", "touches"] as const satisfies ReadonlyArray<keyof BacklogItem>

/** The base when it was marked. Nobody writes it: what was given is taken out. */
const withMark = Effect.fnUntraced(function*(before: ValueOf<"backlog"> | undefined, after: ValueOf<"backlog">) {
  const { marked_at: _, ...header } = after.header
  if (header.opens !== "itself") return { ...after, header }
  const was = before?.header
  const isSame = was?.opens === "itself" && marks.every((one) => JSON.stringify(was[one]) === JSON.stringify(header[one]))
  if (isSame && was.marked_at !== undefined) return { ...after, header: { ...header, marked_at: was.marked_at } }
  const { path } = yield* (yield* Place).project
  const { base } = yield* (yield* Records).mstackYaml()
  const now = yield* (yield* Git).resolve(path, `refs/heads/${base}`)
  return { ...after, header: { ...header, marked_at: now === undefined ? null : Commit.make(now) } }
})

/** The account of a role ended, and it waits. To give it another model would be to go around that. */
const refuseForQuota = Effect.fnUntraced(function*(
  changes: ReadonlyArray<RowChange>,
  accountIdOf: (pool: string) => string | undefined
) {
  const before = changes.flatMap((change) => {
    const account = change.before === undefined ? undefined : accountIdOf(change.before.pool)
    return account === undefined ? [] : [{ account, change }]
  })
  if (before.length === 0) return
  const rows = yield* (yield* theMachineStore).rows("account_state", { state: "spent" })
  const spent = before.filter(({ account }) => rows.some((row) => row.account === account))
  if (spent.length === 0) return
  const roles = spent.map(({ change: { role } }) => role)
  return yield* new Refused({
    rule: "quota-is-no-reason",
    says: `the account ${[...new Set(spent.map(({ account }) => account))].join(", ")} is spent, and ${roles.join(", ")} waits for it as it is`,
    satisfy: "It goes on by itself when the quota is back."
  })
})

/** Only `init` says it. It is what says that a project has a product sheet, and one that began without it has none. */
const refuseStartedOn = (before: ValueOf<"project"> | undefined, after: ValueOf<"project">): Refused | undefined => {
  const was = before?.header.started_on
  if (was === after.header.started_on) return undefined
  return new Refused({
    rule: "started-on",
    says: was === undefined ? "`started_on` is not something that this project has" : "`started_on` is missing or is another one",
    satisfy: was === undefined ? "Leave it out: only `init` writes it, in a new project" : `Write it as it is: \`started_on: "${was}"\``
  })
}

export const refuseProject = Effect.fnUntraced(function*(before: ValueOf<"project"> | undefined, after: ValueOf<"project">) {
  yield* refuseLevel(before?.header, after.header)
  const changes = rowChanges(before?.header, after.header)
  if (changes.length === 0) return
  const { name } = yield* (yield* Place).project
  const opened = yield* readOpened
  const faults = yield* Effect.fromResult(tableFaults(opened, name, before?.header, after.header))
  if (isFaulty(faults)) return yield* together(faults)
  yield* refuseForQuota(changes, (pool) => accountOf(opened, name, pool)?.id)
  return { opened, name }
})

/** Every project has somebody who answers for where it runs. */
const refuseLineOut = (before: ValueOf<"project"> | undefined, after: ValueOf<"project">): Refused | undefined =>
  before?.header.lines.includes(infrastructureLine) !== true || after.header.lines.includes(infrastructureLine) ? undefined : new Refused({
    rule: "infrastructure-line",
    says: "`lines` has no `infrastructure`, and the project has it",
    satisfy: "Leave it in `lines`. It is of `infrastructure-cto`, and it does not count as a line of the product"
  })

/** What follows from one that is written, also when the first call was cut before it. */
const settle = (kind: RecordKindName) =>
  kind === "infrastructure-state"
    ? closeAnswered
    : kind === "project"
    ? Effect.flatMap(eventsOfGoal, bringEvents)
    : kind === "credentials" || kind === "runbook"
    ? eventsOfNow
    : Effect.void

const textOf = (kind: RecordKindName, value: AnyValue, rev: number, more: object = {}) =>
  Result.getOrUndefined(printRecord(anyKind(kind), { ...value, header: { ...value.header, ...more, rev } } as never))

/** Before it is written, because from then on the program that has the token may be used. */
const closeItsTools = Effect.fnUntraced(function*({ header }: ValueOf<"credentials">) {
  const refused = yield* refuseToolPaths(header)
  if (refused !== undefined) return yield* refused
  yield* closeTools([header])
})

/** Somebody asked twice for the same write, and the first one was done though its answer did not arrive. */
const isDone = (order: PutOrder, before: AnyValue | undefined, after: AnyValue): boolean => {
  if (before === undefined || before.header.rev !== order.rev + 1) return false
  const marked_at = order.kind === "backlog" ? (before as ValueOf<"backlog">).header.marked_at : undefined
  return textOf(order.kind, before, 1) === textOf(order.kind, after, 1, marked_at === undefined ? {} : { marked_at })
}

/** What it writes, or undefined when it is written already. */
const writeOf = Effect.fnUntraced(function*(order: PutOrder) {
  const { caller, id, kind, rev } = order
  const before = (yield* (yield* Records).find(kind, id))?.value as AnyValue | undefined
  const held = kind === "architecture-point" && caller._tag === "Role" && caller.role === "architect"
    ? yield* withStore(heldOfPoint(Address.make(caller.address), before as ValueOf<"architecture-point"> | undefined))
    : {}
  const after = yield* readGiven(order, held)
  const refused = refuseWriter(caller, kind, before, after)
  if (refused !== undefined) return yield* refused
  if (kind === "credentials") yield* closeItsTools(after as ValueOf<"credentials">)
  if (isDone(order, before, after)) return undefined
  if (kind === "project") {
    const [was, is] = [before as ValueOf<"project"> | undefined, after as ValueOf<"project">]
    const fault = refuseStartedOn(was, is) ?? refuseLineOut(was, is)
    if (fault !== undefined) return yield* fault
  }
  // The write looks again. Here it is so that no other fault is said of a text that has to be made again
  if ((before?.header.rev ?? 0) === rev && kind === "project") {
    yield* Effect.scoped(refuseProject(before as ValueOf<"project"> | undefined, after as ValueOf<"project">))
  }
  const value = kind === "backlog" ? yield* withMark(before as ValueOf<"backlog"> | undefined, after as ValueOf<"backlog">) : after
  return {
    records: [{ kind, id, rev, value, whole: true } as NewRecord],
    message: `Write ${id === "" ? kind : `${kind} ${id}`}`,
    by: caller._tag === "Role" ? caller.address : "supervisor"
  }
})

/** What a program of the general CTO left halfway with this record goes first: written later, it would find it moved. */
const finishLeft = Effect.fnUntraced(function*(kind: RecordKindName, id: string) {
  const left = yield* leftWith({ kind, id })
  if (left.length === 0) return
  yield* Effect.provideServiceEffect(Effect.forEach(left, finishOther, { discard: true }), MachineStore, theMachineStore)
})

export const beforePut = (kind: RecordKindName, id: string) => withStore(finishLeft(kind, id))

export const putRecord = Effect.fnUntraced(function*(order: PutOrder) {
  const { id, kind, rev } = order
  const secret = refuseSecretOf(anyKind(kind), order.text)
  if (secret !== undefined) return yield* secret
  const wrong = wrongId(kind, id)
  if (wrong !== undefined) return yield* new Misused({ says: wrong })
  yield* beforePut(kind, id)

  const records = yield* Records
  const make = writeOf(order)
  // Whose turn it is to write a point is in other records
  yield* kind === "architecture-point" ? writeHeld(make) : Effect.flatMap(make, (one) => one === undefined ? Effect.void : records.write(one))
  yield* withStore(settle(kind))
  return { kind, id, rev: rev + 1 }
})
