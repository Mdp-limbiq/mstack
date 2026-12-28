import { Clock, Effect, Result, Semaphore } from "effect"
import { Refused } from "../schema/errors.ts"
import { Commit, Day } from "../schema/ids.ts"
import {
  acceptRecord,
  addedTo,
  decisionLogColumns,
  decisionLogPath,
  printDecisionLogRow,
  printRecord,
  readRecord,
  recordKinds,
  splitHeader
} from "../schema/records/index.ts"
import type { RecordKindName } from "../schema/records/index.ts"
import type { Header, RecordOf } from "../schema/records/record.ts"
import { refuseSecrets } from "../schema/secrets.ts"
import { Git } from "../services/platform.ts"
import type { NewRecord, ReadAt, Removal, ValueOf, WriteOrder, Written } from "../services/records.ts"
import { textAt, withFiles } from "./branch.ts"
import type { Branch, Snapshot } from "./branch.ts"
import { bringCheckout } from "./checkout.ts"
import { crossFaults } from "./cross.ts"
import type { Look } from "./cross.ts"
import { anyKind, idAt, wrongId } from "./kinds.ts"
import { holdLock } from "./lock.ts"
import { authorOf, recordsRef, writeLock } from "./places.ts"
import { isFaulty, together } from "./refusals.ts"

export const today = Effect.map(Clock.currentTimeMillis, (millis) => Day.make(new Date(millis).toISOString().slice(0, 10)))

type AnyValue = RecordOf<Header["Type"] & { readonly rev?: number }>

/** The path of one record and what it says now, for who read that `rev` of it. */
const whatIsThere = Effect.fnUntraced(function*(now: Snapshot, { id, kind, rev }: Removal) {
  const wrong = wrongId(kind, id)
  if (wrong !== undefined) return yield* new Refused({ rule: "record-schema", says: wrong, satisfy: "Give the id of its kind" })
  const path = recordKinds[kind].path(id)
  const before = yield* textAt(now, path)
  const old = before === undefined ? undefined : yield* Effect.fromResult(readRecord(anyKind(kind), before))
  const is = (old as AnyValue | undefined)?.header.rev ?? 0
  if (is !== rev) {
    return yield* new Refused({
      rule: "other-rev",
      says: is === 0 ? `there is no ${path}, and you read ${rev}` : `${path} is at rev ${is}, and you read ${rev}`,
      satisfy: is === 0 ? "Give 0 for a new one" : "Read it again, and make your change on it"
    })
  }
  return { path, old }
})

/** The text of the next one, over what is there now. */
const nextText = Effect.fnUntraced(function*(now: Snapshot, one: NewRecord) {
  const { kind, rev, value, whole } = one
  const { old, path } = yield* whatIsThere(now, one)
  // Some programs rebuild the known fields from scratch. Keep the rest even on those writes.
  const { more } = splitHeader(anyKind(kind), whole === true ? undefined : old?.header)
  const next = { ...value, header: { ...more, ...value.header, rev: rev + 1 } } as never
  const text = yield* Effect.fromResult(printRecord(anyKind(kind), next))
  const accepted = acceptRecord(anyKind(kind), text, yield* today)
  if (Result.isFailure(accepted)) return yield* together(accepted.failure)
  return { path, text, old: old as ValueOf<RecordKindName> | undefined, value: accepted.success as unknown as ValueOf<RecordKindName> }
})

/** A fault that was there before does not stop who corrects something else. `check` goes on saying it. */
const newFaults = Effect.fnUntraced(function*(
  look: Look,
  before: Snapshot,
  { id, kind }: NewRecord,
  { old, value }: { readonly old: ValueOf<RecordKindName> | undefined; readonly value: ValueOf<RecordKindName> }
) {
  const faults = yield* crossFaults(look, kind, id, value)
  if (faults.length === 0 || old === undefined) return faults
  const known = new Set((yield* crossFaults({ ...look, after: before }, kind, id, old)).map(({ message }) => message))
  return faults.filter(({ message }) => !known.has(message))
})

/** Everything of one write as files, or the refusal. */
const filesOf = Effect.fnUntraced(function*({ log = [], message, records = [], removes = [], ...rows }: WriteOrder, now: Snapshot, inCode: Look["inCode"]) {
  const secret = refuseSecrets(message)
  if (secret !== undefined) return yield* secret
  const files = new Map<string, string | null>()
  const written: Array<{ readonly one: NewRecord; readonly next: Effect.Success<ReturnType<typeof nextText>> }> = []
  for (const one of records) {
    const next = yield* nextText(withFiles(now, files), one)
    files.set(next.path, next.text)
    written.push({ one, next })
  }
  for (const one of removes) files.set((yield* whatIsThere(withFiles(now, files), one)).path, null)
  const look = { after: withFiles(now, files), inCode }
  const faults = [
    ...(yield* Effect.forEach(written, ({ next, one }) => newFaults(look, now, one, next))).flat(),
    ...log.flatMap((row) => refuseSecrets(Object.values(row).join("\n")) ?? [])
  ]
  if (isFaulty(faults)) return yield* together(faults)
  if (log.length > 0) {
    const before = (yield* textAt(now, decisionLogPath)) ?? `${decisionLogColumns.join("\t")}\n`
    files.set(decisionLogPath, `${before}${before.endsWith("\n") ? "" : "\n"}${log.map(printDecisionLogRow).join("")}`)
  }
  for (const { path, with: add } of addedTo(rows)) {
    const text = add(yield* textAt(now, path))
    const found = refuseSecrets(text)
    if (found !== undefined) return yield* found
    files.set(path, text)
  }
  return files
})

/**
 * The only way to write in the branch. The commit is made with no checkout, and the branch moves only from the commit
 * that was read, so two writes never lose one another. The lock is there so that they wait and do not repeat the work.
 */
export const makeWrite = Effect.fnUntraced(function*(project: string, branch: Branch, inCode: Look["inCode"]) {
  const git = yield* Git
  const one = yield* Semaphore.make(1)
  const lock = writeLock(project)

  /** Who decided from several records, and wrote only some of them, may have read what is not so any more. */
  const holdRead = Effect.fnUntraced(function*({ commit, kinds }: ReadAt, now: Snapshot) {
    if (commit === now.commit) return
    const names = yield* git.run(project, ["diff-tree", "-r", "-z", "--name-only", "--no-renames", commit, now.commit])
    const moved = names.split("\0").filter((path) => kinds.some((kind) => idAt(kind, path) !== undefined))
    if (moved.length === 0) return
    return yield* new Refused({ rule: "other-rev", says: `${moved.join(", ")} changed since you read`, satisfy: "Read again, and make your change on what is there now" })
  })

  const attempt = Effect.fnUntraced(function*(order: WriteOrder) {
    const now = yield* branch.now
    if (order.read !== undefined) yield* holdRead(order.read, now)
    const made = yield* filesOf(order, now, inCode)
    const tree = yield* git.editTree(project, now.commit, [...made].map(([path, content]) => ({ path, content })))
    const commit = yield* git.commitTree(project, { tree, parents: [now.commit], message: order.message, author: authorOf(order.by) })
    // Once the branch moved it was written, and stopping here would leave only the checkout behind
    return yield* Effect.uninterruptible(Effect.gen(function*() {
      if (!(yield* git.updateRef(project, recordsRef, commit, now.commit))) return undefined
      yield* bringCheckout(project)
      return Commit.make(commit)
    }))
  })

  /** `make` runs with the lock, so what it reads is what there is when it is written. It cannot write by itself. */
  return Effect.fnUntraced(function*<E, R>(make: Effect.Effect<WriteOrder | undefined, E, R>) {
    // Who writes with git and not with mstack does not take the lock: then it is made again
    while (true) {
      const order = yield* make
      if (order === undefined) return undefined
      const { log = [], records = [], removes = [] } = order
      const written = records.map(({ id, kind, rev }) => ({ id, kind, rev: rev + 1 }))
      if (records.length === 0 && removes.length === 0 && log.length === 0 && addedTo(order).length === 0) return { commit: yield* branch.commit, records: written } satisfies Written
      const commit = yield* attempt(order)
      if (commit !== undefined) return { commit, records: written } satisfies Written
    }
  }, (work) => one.withPermit(Effect.scoped(Effect.andThen(holdLock(lock), work))))
})
