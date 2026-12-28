import { Effect, Schema } from "effect"
import { join } from "node:path"
import type { Call } from "../../program/contract.ts"
import { Place } from "../../program/place.ts"
import type { Address } from "../../schema/address.ts"
import { Misused } from "../../schema/errors.ts"
import { ChangeName } from "../../schema/ids.ts"
import type { Change } from "../../schema/records/change.ts"
import type { ChangeRow } from "../../schema/tables/index.ts"
import { Locks } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import { Stages } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import type { ProjectTables, Reads } from "../../services/store.ts"
import { Workspaces } from "../../services/workspaces.ts"
import { beforeName, nameOf } from "../../workspaces/names.ts"
import { noSuchChange } from "../facts/read.ts"
import { holdChange } from "./caller.ts"
import { batchThatHolds, saveWork, takeOut } from "./giving-up.ts"
import type { GivenUp } from "./giving-up.ts"
import { finishOpening, holdTexts, Opening, rowOf } from "./opening.ts"
import { nowAsTime, planNew, planUndo } from "./plan.ts"
import type { By, Given } from "./plan.ts"
import { refuse } from "./refuse.ts"

/** The one that is given up, looked at before anything is saved. */
const replacedOf = Effect.fnUntraced(function*(given: Given, old: ChangeName, by: Address) {
  const { facts: { change } } = yield* (yield* Stages).of(old)
  yield* holdChange(by, change)
  if (change.state !== "open") return yield* noSuchChange(old, `${old} is not open: it is \`${change.state}\``)
  if (change.item !== (given.item ?? null)) {
    return yield* new Misused({ says: `\`${old}\` is of ${change.item ?? "no item"}. --replaces is for another approach to the same item` })
  }
  return change
})

/** What it gives up goes with it, in one intent: with two, a cut would leave an item with no change. */
const replacement = Effect.fnUntraced(function*(name: ChangeName, change: ChangeRow, by: Address) {
  const { path } = yield* (yield* Place).project
  return {
    change: change.name,
    by,
    at: yield* nowAsTime,
    reason: `Another approach: ${name} takes its place`,
    saved: yield* saveWork(path, change)
  } satisfies GivenUp
})

/**
 * The rules about what is open now. They are looked at before anything is saved, and again inside the transaction that takes
 * the place: two calls at once do not both get it.
 */
const holdPlace = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, { item, name, writer }: Change, { limit, old }: { readonly old: ChangeName | undefined; readonly limit: "none" | number }) {
  if ((yield* reads.row("change", { name })) !== undefined) return yield* refuse("name-used", `there is a change \`${name}\``, "Give it a name that no change had")
  // One whose `abandon` has not ended still has its item: the mark is there
  const ending = (yield* reads.rows("intent", { kind: "abandon", done_at: null })).map(({ subject }) => ChangeName.make(subject))
  const all = [
    ...(yield* reads.rows("change", { state: { in: ["opening", "open"] } }, { order: ["name"] })),
    ...(yield* reads.rows("change", { state: "abandoned", name: { in: ending } }, { order: ["name"] }))
  ]
  const live = all.filter((one) => one.name !== old)
  const other = item === null ? undefined : live.find((one) => one.item === item)
  if (other !== undefined) return yield* refuse("item-has-change", `${item} has the change \`${other.name}\``, "Wait for it, or give another approach with `--replaces`")
  const own = writer === undefined ? undefined : live.find((one) => one.writer === writer)
  if (own !== undefined) return yield* refuse("one-at-a-time", `you are writing \`${own.name}\``, "End that one first, or open this one for a writer")
  if (limit !== "none" && live.length >= limit) {
    return yield* refuse("too-many-open", `there are ${live.length} open changes, and the owner's limit is ${limit}`, "Wait until one ends")
  }
  if (old === undefined) return
  if ((yield* reads.row("change", { name: old, state: "open" })) === undefined) return yield* noSuchChange(old, `${old} ended meanwhile`)
  const batch = yield* batchThatHolds(reads, old)
  if (batch !== undefined) return yield* refuse("in-a-batch", `${old} is in the batch ${batch.id}, that is being checked`, "Wait for its result")
})

/**
 * The folder of whoever writes it itself, before anything is written: one that git cannot read, or whose edits cannot be
 * saved, would leave the change half open.
 */
const prepareOwnFolder = Effect.fnUntraced(function*(writer: Address, name: ChangeName) {
  const workspaces = yield* Workspaces
  const folder = yield* workspaces.bringUpToDate(writer)
  if ((yield* workspaces.look(folder)).uncommitted.length > 0) yield* workspaces.save(beforeName(nameOf(writer), name), folder)
})

/** Until this `open` ends. Two at once would change the same folder, and it may not be there yet for either. */
const holdOwnFolder = Effect.fnUntraced(function*(writer: Address | undefined) {
  if (writer === undefined) return
  const { path } = yield* (yield* Place).project
  yield* (yield* Locks).tryHold(join(path, ".mstack", "state", `open-${nameOf(writer)}.lock`)).pipe(
    Effect.catchTag("Locked", () => refuse("one-at-a-time", "you are opening another one to write yourself", "End that one first, or open this one for a writer"))
  )
})

/** One that was cut is ended by the same one that asks for it again. */
const cutBefore = Effect.fnUntraced(function*(name: ChangeName, by: By) {
  const [intent] = yield* (yield* Store).rows("intent", { kind: "open", subject: name, done_at: null }, { limit: 1 })
  if (intent === undefined) return undefined
  const opening = yield* Schema.decodeUnknownEffect(Opening)(intent.data).pipe(Effect.option)
  return opening._tag === "Some" && opening.value.header.opened.by === (by ?? "supervisor") ? { intent: intent.id, opening: opening.value } : undefined
})

interface Planned {
  readonly header: Change
  readonly lines: ReadonlyArray<string>
}

export const startOpening = Effect.fnUntraced(function*(given: Given, by: By, call: Call) {
  const cut = yield* cutBefore(given.name, by)
  if (cut !== undefined) {
    yield* holdOwnFolder(cut.opening.header.writer)
    return yield* finishOpening(cut.intent, cut.opening, { call, lines: [`${given.name} was half opened, with what was given then. It is open now`] })
  }
  if (given.replaces !== undefined && by === null) return yield* new Misused({ says: "the supervisor replaces no change" })
  const { header, lines }: Planned = given.undo === undefined ? yield* planNew(given, by) : yield* planUndo(given, given.undo, by)
  const old = given.replaces === undefined || by === null ? undefined : yield* replacedOf(given, given.replaces, by)
  yield* holdTexts(header)
  const store = yield* Store
  const { limits } = (yield* (yield* Records).get("project")).value.header
  const place = { old: old?.name, limit: limits.open_changes }
  yield* holdPlace(store, header, place)
  yield* holdOwnFolder(header.writer)
  if (header.writer !== undefined) yield* prepareOwnFolder(header.writer, header.name)
  const gives_up = old === undefined || by === null ? null : yield* replacement(header.name, old, by)
  const opening: Opening = { header, gives_up, ...(given.undo === undefined ? {} : { undoes: given.undo }) }
  const data = yield* Schema.encodeEffect(Opening)(opening).pipe(Effect.orDie)
  const intent = yield* store.transaction((tx) =>
    Effect.gen(function*() {
      yield* holdPlace(tx, header, place)
      if (old !== undefined) yield* takeOut(tx, old.name)
      yield* tx.insert("change", rowOf(header))
      return yield* tx.intend({ kind: "open", subject: header.name, data })
    })
  )
  return yield* finishOpening(intent, opening, { call, lines })
}, Effect.scoped)
