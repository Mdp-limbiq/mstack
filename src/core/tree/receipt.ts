import { Effect, Schema } from "effect"
import { Address, parseAddress, Sender } from "../schema/address.ts"
import { BatchId, ChangeName, Commit, ItemId, Line, Positive, Slug, TreeKey } from "../schema/ids.ts"
import { aroundNow } from "../duties/items/around.ts"
import { holdOf } from "../duties/items/hold-of.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import type { MessageBody } from "../schema/messages.ts"
import { Records } from "../services/records.ts"
import { historyOf } from "../stages/index.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import type { TreeError } from "../services/tree.ts"
import type { Where } from "./folder.ts"
import { finishPrepared } from "./prepared.ts"
import { endTurn } from "./turns.ts"

// What is left to write once the base moved: the records, the rows and the messages. Doing it again changes nothing.

export const Member = Schema.Struct({
  change: ChangeName,
  item: Schema.NullOr(ItemId),
  line: Line,
  writer: Address,
  submission: Positive,
  reviewed: Commit,
  /** Its merge commit. */
  link: Commit,
  rounds: Positive,
  approved_by: Sender
})
export type Member = typeof Member.Type

/** All that finishing a cut `publish` needs. It is the `data` of its intent. */
export const Publishing = Schema.Struct({
  batch: BatchId,
  from: Commit,
  to: Commit,
  key: TreeKey,
  members: Schema.NonEmptyArray(Member)
})
export type Publishing = typeof Publishing.Type

export const encodePublishing = (one: Publishing): Schema.Json => Schema.encodeSync(Publishing)(one) as unknown as Schema.Json
export const decodePublishing = (row: IntentRow) => Schema.decodeUnknownEffect(Publishing)(row.data).pipe(Effect.orDie)

const triesOnARecord = 5

/** The changes and their items, in one commit of the records. */
const writeRecords = Effect.fnUntraced(function*({ batch, key, members }: Publishing) {
  const records = yield* Records
  const store = yield* Store
  const at = (yield* store.row("batch", { id: batch }))?.at
  const write = Effect.gen(function*() {
    const changes = yield* Effect.forEach(members, (one) => Effect.map(records.get("change", one.change), (record) => ({ one, record })))
    const open = changes.filter(({ record }) => record.value.header.outcome !== "merged")
    if (open.length === 0) return
    const left = yield* Effect.forEach(open, (each) => Effect.map(historyOf(each.one.change), (sections) => ({ ...each, sections })))
    const now = yield* store.transaction((tx) => Effect.succeed(tx.at))
    const items = yield* Effect.forEach(
      left.flatMap(({ one }) => one.item === null ? [] : [one.item]),
      (item) => records.find("backlog", item)
    )
    yield* records.write({
      records: [
        ...left.map(({ one, record, sections }) => ({
          kind: "change" as const,
          id: one.change,
          rev: record.value.header.rev,
          value: {
            ...record.value,
            sections,
            header: {
              ...record.value.header,
              outcome: "merged" as const,
              abandoned: null,
              merged: { at: now, commit: one.link, reviewed_commit: one.reviewed, rounds: one.rounds, batch }
            }
          }
        })),
        ...items.flatMap((item) =>
          item === undefined || item.value.header.state === "done" ? [] : [{
            kind: "backlog" as const,
            id: item.id,
            rev: item.value.header.rev,
            value: { ...item.value, header: { ...item.value.header, state: "done" as const, blocked_by: null } }
          }]
        )
      ],
      log: left.map(({ one, record }) => ({
        at: now,
        actor: one.approved_by === "supervisor" ? Slug.make("supervisor") : one.approved_by,
        subject: one.change,
        decision: `Merged at ${one.link}`,
        why: record.value.header.goal,
        evidence: `The review of ${one.reviewed} passed in round ${one.rounds}. Its checks passed: ${key}, in ${batch} of ${at ?? now}`
      })),
      message: `Merge ${left.map(({ one }) => one.change).join(", ")}`,
      by: "merge"
    })
  })
  // Somebody wrote one of these records meanwhile. It is read again, and nothing of theirs is lost
  yield* write.pipe(Effect.retry({ times: triesOnARecord, while: (error) => error._tag === "Refused" && error.rule === "other-rev" }))
})

/** The items that waited for these and now can start, each one with the last of these that it waited for. */
const readyAfter = Effect.fnUntraced(function*(done: ReadonlyArray<ItemId>) {
  const { around, items } = yield* aroundNow
  const open = new Set((yield* (yield* Store).rows("change", { state: { in: ["opening", "open"] } })).map(({ item }) => item))
  return items.filter((one) =>
    one.after.some((id) => done.includes(id)) && holdOf(one, around) === undefined && !open.has(one.id)
  ).map(({ after, id }) => ({ id, by: done.findLast((one) => after.includes(one)) }))
})

const isUnder = (path: string, touched: string) => path === touched || path.startsWith(touched.endsWith("/") ? touched : `${touched}/`)

/** The open changes that touch what this one changed: in their last submission, or in what they said that they would. */
const overlapsOf = Effect.fnUntraced(function*({ git, project }: Where, { change, link }: Member, merged: ReadonlyArray<ChangeName>) {
  const store = yield* Store
  const mine = (yield* git.changedFiles(project, `${link}^1`, link)).map(({ path }) => path)
  const others = (yield* store.rows("change", { state: "open" }, { order: ["name"] })).filter(({ name }) => name !== change && !merged.includes(name))
  const found = yield* Effect.forEach(others, Effect.fnUntraced(function*(other) {
    const last = yield* store.row("submission", { change: other.name }, { order: ["-number"] })
    const from = last === undefined ? undefined : yield* git.mergeBase(project, link, last.commit)
    if (last === undefined || from === undefined) {
      const { touches } = other
      return { change: other.name, files: touches === "unknown" ? [] : mine.filter((path) => touches.some((one) => isUnder(path, one))) }
    }
    const theirs = new Set((yield* git.changedFiles(project, from, last.commit)).map(({ path }) => path))
    return { change: other.name, files: mine.filter((path) => theirs.has(path)) }
  }))
  // A message has a limit, and what matters is which change it is
  return found.filter(({ files }) => files.length > 0).map((one) => ({ ...one, files: one.files.slice(0, 20) }))
})

/** The base is at `to`. Writes the records first, and then everything else in one transaction with the end of the intent. */
export const finish = Effect.fnUntraced(function*(where: Where, intent: IntentRow["id"] | undefined, publishing: Publishing) {
  const { batch, from, members, to } = publishing
  const store = yield* Store
  const stages = yield* Stages
  yield* writeRecords(publishing)
  const items = members.flatMap(({ item }) => item === null ? [] : [item])
  const ready = yield* readyAfter(items)
  const messages = yield* Effect.forEach(members, Effect.fnUntraced(function*(one) {
    const overlaps = yield* overlapsOf(where, one, members.map(({ change }) => change))
    // In one of the messages of the batch and not in all: who gets it is woken for it
    const its = ready.filter(({ by }) => by === one.item).map(({ id }) => id)
    const body: MessageBody<"change.merged"> = { commit: one.link, ready: its, overlaps }
    return { one, to: yield* stages.ctoOf(one), body }
  }))
  const ended = [batch]
  const changes = members.map(({ change }) => change)
  yield* store.transaction((tx) => {
    const rows = Effect.gen(function*() {
      for (const { change } of members) {
        yield* tx.update("change", { name: change }, { state: "merged", ended_at: tx.at })
        yield* tx.update("batch_member", { batch, change }, { result: "merged" })
      }
      yield* tx.update("batch", { id: batch }, { state: "merged" })
      yield* endTurn(tx, changes, ended)
      yield* tx.event({ actor: "merge", kind: "batch.published", subject: batch, data: { batch, from, to, items } })
      if (intent !== undefined) yield* tx.settle(intent)
    })
    const announced = members.reduce<Effect.Effect<unknown, TreeError>>((inner, { change }) => stages.announce(tx, change, inner), rows)
    return Effect.andThen(announced, Effect.forEach(messages, Effect.fnUntraced(function*({ body, one, to: cto }) {
      if ((yield* tx.row("outbox", { kind: "change.merged", subject: one.change })) !== undefined) return
      yield* tx.send({ kind: "change.merged", from: "supervisor", to: cto, subject: one.change, change: one.change, body })
    }), { discard: true }))
  })
  yield* finishPrepared(changes, ended)
})

/** Whether the folder of an address is of the change alone. A CTO or the documenter that wrote it goes on using theirs. */
export const isOfTheChange = (address: Address) => parseAddress(address).role === "writer"
