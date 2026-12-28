import { Effect, Result } from "effect"
import { Refused } from "../schema/errors.ts"
import { readOldChanges, oldChangesPath, readRecord, recordKinds } from "../schema/records/index.ts"
import type { RecordKindName } from "../schema/records/index.ts"
import type { GitError } from "../services/platform.ts"
import type { ValueOf } from "../services/records.ts"
import { textAt } from "./branch.ts"
import type { Snapshot } from "./branch.ts"
import { anyKind } from "./kinds.ts"

// What one record cannot say of itself: that the others which it names are there, and are as it needs. A write looks at
// the branch as it would be after it.

export interface Look {
  readonly after: Snapshot
  /** The files of the code. Read only when a rule asks for them. */
  readonly inCode: Effect.Effect<ReadonlySet<string>, GitError | Refused>
}

const valueAt = Effect.fnUntraced(function*<K extends RecordKindName>(snapshot: Snapshot, kind: K, id: string) {
  const text = yield* textAt(snapshot, recordKinds[kind].path(id))
  if (text === undefined) return undefined
  const read = readRecord(anyKind(kind), text)
  return Result.isSuccess(read) ? read.success as unknown as ValueOf<K> : undefined
})

type Faults = Effect.Effect<ReadonlyArray<Refused>, GitError | Refused>

const unknown = (says: string, satisfy: string) => new Refused({ rule: "after-unknown", says, satisfy })

/** Follows `after` from one record, and reads only the ones that it reaches. */
const afterOf = Effect.fnUntraced(function*(
  { after }: Look,
  kind: "backlog" | "change",
  id: string,
  first: ReadonlyArray<string>
) {
  const faults: Array<Refused> = []
  const isThere = (one: string) => after.paths.has(recordKinds[kind].path(one))
  let old: ReadonlySet<string> | undefined
  for (const one of first.filter((one) => !isThere(one))) {
    if (kind === "change") {
      old ??= yield* oldChanges(after)
      if (old.has(one)) continue
    }
    faults.push(unknown(`\`after\` names ${one}, and there is no such ${kind === "change" ? "change" : "item"}`, "Name one that exists, or take it out"))
  }

  /** From each one, the way to it. */
  const ways = new Map<string, ReadonlyArray<string>>(first.map((one) => [one, [id, one]]))
  for (const [one, way] of ways) {
    if (one === id) {
      faults.push(new Refused({
        rule: "after-circular",
        says: `it would wait for itself: ${way.join(" → ")}`,
        satisfy: "Take out of `after` the one that does not have to be first"
      }))
      break
    }
    const next = yield* valueAt(after, kind, one)
    // A map gives also what is added while it is gone through
    for (const further of next?.header.after ?? []) if (!ways.has(further)) ways.set(further, [...way, further])
  }
  return faults
})

/** The changes that were made before the move have no record of their own. */
const oldChanges = Effect.fnUntraced(function*(snapshot: Snapshot) {
  const text = yield* textAt(snapshot, oldChangesPath)
  const rows = text === undefined ? undefined : readOldChanges(text)
  return new Set(rows !== undefined && Result.isSuccess(rows) ? rows.success.map(({ name }) => name) : [])
})

const sameId = (id: string, inside: string, field: string): ReadonlyArray<Refused> =>
  id === inside ? [] : [
    new Refused({
      rule: "record-schema",
      says: `its \`${field}\` is ${inside}, and the record is ${id}`,
      satisfy: "Write the same one in both places"
    })
  ]

const approved: ReadonlyArray<string> = ["confirmed", "taken", "done", "accepted"]

/** Nobody works on what the owner did not confirm, so an item is open only when its request was. */
const requestOf = Effect.fnUntraced(function*({ after }: Look, { header }: ValueOf<"backlog">) {
  const { request, state } = header
  if (state !== "open" && state !== "blocked") return []
  if (request === null || request === "upkeep" || request === "not recorded") return []
  const its = (yield* valueAt(after, "request", request))?.header.state
  return its !== undefined && approved.includes(its) ? [] : [
    new Refused({
      rule: "backlog-request",
      says: its === undefined ? `there is no request ${request}` : `the request ${request} is \`${its}\``,
      satisfy: "Name a request that the owner confirmed, or `upkeep`"
    })
  ]
})

const checks: { readonly [K in RecordKindName]?: (look: Look, id: string, value: ValueOf<K>) => Faults } = {
  backlog: (look, id, value) =>
    Effect.map(
      Effect.all([afterOf(look, "backlog", id, value.header.after), requestOf(look, value)]),
      (found) => [...sameId(id, value.header.id, "id"), ...found.flat()]
    ),
  change: (look, id, value) =>
    Effect.map(afterOf(look, "change", id, value.header.after), (found) => [...sameId(id, value.header.name, "name"), ...found]),
  rules: Effect.fnUntraced(function*({ inCode }, _, { header }) {
    const held = header.rules.flatMap(({ held_by, id }) => typeof held_by === "object" ? [{ id, file: held_by.check }] : [])
    if (held.length === 0) return []
    const files = yield* inCode
    return held.filter(({ file }) => !files.has(file)).map(({ file, id }) =>
      new Refused({
        rule: "rule-holder",
        says: `${id} is held by ${file}, and the code has no such file`,
        satisfy: "Put that file in the code first, or name the one that is there"
      })
    )
  })
}

/** What is wrong with a record beside the others. The faults that it has alone are of its own schema and rules. */
export const crossFaults = (look: Look, kind: RecordKindName, id: string, value: ValueOf<RecordKindName>): Faults =>
  (checks[kind] as ((look: Look, id: string, value: unknown) => Faults) | undefined)?.(look, id, value) ?? Effect.succeed([])
