import { Effect, Schema } from "effect"
import { Address, printAddress } from "../../schema/address.ts"
import { ChangeName, Slug, Text, Time } from "../../schema/ids.ts"
import type { DecisionLogRow } from "../../schema/records/logs.ts"
import { Files, Git } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import type { NewRecord } from "../../services/records.ts"
import type { ProjectTables, ProjectWrites, Reads } from "../../services/store.ts"
import { Workspaces } from "../../services/workspaces.ts"
import type { ChangeRow } from "../../schema/tables/index.ts"
import { reposIn } from "../../workspaces/carry.ts"
import { saveRef } from "../../workspaces/names.ts"
import { lastWork } from "../../workspaces/restore.ts"
import { historyOf } from "./history.ts"
import { refuse } from "./refuse.ts"

// A change that is given up: by `abandon`, and by `open --replaces`.

/** All that finishing it needs, in the intent. */
export const GivenUp = Schema.Struct({
  change: ChangeName,
  by: Address,
  at: Time,
  reason: Text,
  /** The ref with its work, or null when it had none. */
  saved: Schema.NullOr(Schema.Struct({
    ref: Text,
    commit: Text,
    /** The repositories inside its folder, that the save does not have. */
    without: Schema.optionalKey(Schema.NonEmptyArray(Text))
  }))
})
export type GivenUp = typeof GivenUp.Type

/** For who has to look at them before the folder can go. */
export const saysWithout = (folders: ReadonlyArray<string>) =>
  folders.length === 0 ? "" : `No save has ${folders.join(", ")}, with a repository of its own. It stays in the folder until somebody takes it away`

/** Its work, with what was not committed. Without its folder, the last that the project has of it. */
export const saveWork = Effect.fnUntraced(function*(project: string, change: ChangeRow) {
  const { name, writer } = change
  const workspaces = yield* Workspaces
  const git = yield* Git
  const ref = saveRef(name, "abandoned")
  const folder = workspaces.folderOf(writer)
  if ((yield* (yield* Files).info(folder)) !== undefined) {
    const commit = yield* workspaces.save(name, folder, "abandoned")
    const [first, ...rest] = reposIn(yield* workspaces.look(folder))
    return { ref, commit, ...(first === undefined ? {} : { without: [first, ...rest] as const }) }
  }
  const last = yield* lastWork(project, change)
  if (last === undefined) return null
  yield* git.run(project, ["update-ref", ref, last])
  return { ref, commit: last }
})

const running = ["building", "checking", "publishing", "one_by_one"] as const

/** While a batch that holds it is checked, what is being checked would no longer be what was approved. */
export const batchThatHolds = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, change: ChangeName) {
  const members = yield* reads.rows("batch_member", { change, result: "waiting" })
  return yield* reads.row("batch", { id: { in: members.map(({ batch }) => batch) }, state: { in: running } })
})

/** The mark is what lets an item open alone. With it, the item would open again at once with what did not work. */
const withoutMark = Effect.fnUntraced(function*(id: string | null) {
  const item = id === null ? undefined : yield* (yield* Records).find("backlog", id)
  if (item === undefined || item.value.header.opens === "cto") return []
  const { header, ...body } = item.value
  const one: NewRecord = { kind: "backlog", id: item.id, rev: header.rev, value: { ...body, header: { ...header, opens: "cto", marked_at: null } } }
  return [one]
})

/** What it writes in the records, or undefined when it is there. */
export const recordsOf = Effect.fnUntraced(function*({ at, by, change, reason, saved }: GivenUp) {
  const kept = yield* (yield* Records).get("change", change)
  const { before, header } = kept.value
  if (header.outcome === "abandoned") return undefined
  if (header.outcome === "merged") return yield* refuse("already-merged", `${change} is merged`, "Undo it with `mstack open <name> --undo`")
  const closed: NewRecord = {
    kind: "change",
    id: change,
    rev: header.rev,
    value: { before, sections: yield* historyOf(change), header: { ...header, outcome: "abandoned", abandoned: { at, by, reason } } }
  }
  const row: DecisionLogRow = {
    at,
    actor: by,
    subject: change,
    decision: header.item === null ? "Abandoned" : `Abandoned. ${header.item} opens again only when its CTO opens it`,
    why: reason,
    evidence: saved === null ? kept.path : `${saved.ref} at ${saved.commit}`
  }
  return { records: [closed, ...(yield* withoutMark(header.item))], log: [row] }
})

/**
 * In the transaction of the intent. From here the merge queue does not find it, and one that already had it in a batch looks
 * at this row again before it moves the base.
 */
export const takeOut = (tx: ProjectWrites, change: ChangeName) =>
  tx.update("change", { name: change, state: "open" }, { state: "abandoned", ended_at: tx.at })

/** Its record could not be closed, so it is open as before. */
export const putBack = (tx: ProjectWrites, change: ChangeName) =>
  tx.update("change", { name: change, state: "abandoned" }, { state: "open", ended_at: null })

/** The end of the rows and the messages, in the transaction that ends the intent. */
export const closeRows = Effect.fnUntraced(function*(tx: ProjectWrites, { by, change, reason }: GivenUp) {
  yield* takeOut(tx, change)
  const row = yield* tx.row("change", { name: change, state: "abandoned" })
  if (row === undefined) return
  yield* tx.update("review", { subject_kind: "change", subject: Slug.make(change), state: "running" }, { state: "stopped", at: tx.at })
  const reviewer = printAddress({ role: "reviewer", change })
  // A message to an address with no session would open one
  const isRead = (yield* tx.row("session", { address: reviewer, state: { not: "ended" } })) !== undefined
  const told = [...(row.writer === by ? [] : [row.writer]), ...(isRead ? [reviewer] : [])]
  yield* Effect.forEach(told, (to) => tx.send({ kind: "change.abandoned", from: by, to, subject: change, change, body: { text: reason } }), { discard: true })
})
