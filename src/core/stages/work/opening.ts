import { Effect, Schema } from "effect"
import { printAddress, Sender } from "../../schema/address.ts"
import { ChangeName, Uuid } from "../../schema/ids.ts"
import { printMessageBody, refuseMessageText } from "../../schema/message-text.ts"
import { Change } from "../../schema/records/change.ts"
import type { ChangeRow } from "../../schema/tables/index.ts"
import type { Call } from "../../program/contract.ts"
import { Place } from "../../program/place.ts"
import { Git } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import type { NewRecord } from "../../services/records.ts"
import { Store } from "../../services/store.ts"
import type { NewMessageOf } from "../../services/store.ts"
import { Workspaces } from "../../services/workspaces.ts"
import { finishPrepared } from "../../tree/prepared.ts"
import { reposIn } from "../../workspaces/carry.ts"
import { beforeName, nameOf, saveRef } from "../../workspaces/names.ts"
import { fit, isTooLong } from "../say/fit.ts"
import { ctoOf } from "../say/who.ts"
import { keepAnswer } from "./caller.ts"
import { closeRows, GivenUp, putBack, recordsOf, saysWithout } from "./giving-up.ts"
import { overlapsOf } from "./overlaps.ts"
import type { Shares } from "./overlaps.ts"
import { askedOf } from "./plan.ts"
import { holdNoKey } from "./refuse.ts"
import { writeFresh } from "./write.ts"

// The change that is being opened. Its intent has all that finishing it needs, so whoever finds it cut goes on from there.

export const Opening = Schema.Struct({
  header: Change,
  /** Goes with it, in the same commit of the records. */
  gives_up: Schema.NullOr(GivenUp),
  /** The merged change that it takes out. That goes back, and rests on nothing that has to be measured. */
  undoes: Schema.optionalKey(ChangeName)
})
export type Opening = typeof Opening.Type

export const writerOf = ({ name, writer }: Change) => writer ?? printAddress({ role: "writer", change: name })
const isItsOwn = ({ opened, writer }: Change) => writer !== undefined && writer === opened.by

export const rowOf = (header: Change): ChangeRow => ({
  name: header.name,
  item: header.item,
  line: header.line,
  kind: header.kind,
  writer: writerOf(header),
  opened_base: header.opened.base,
  into: null,
  swarm: false,
  state: "opening",
  touches: header.touches,
  opened_at: header.opened.at,
  ended_at: null
})

/**
 * What its writer gets. A CTO or the documenter that writes it itself is the one that asked. `holdTexts` said that the
 * fields fit, so only the overlaps are made shorter: by now the record is written, and a refusal would leave it half open.
 */
export const assignment = (header: Change, workspace: string, overlaps: ReadonlyArray<Shares>): NewMessageOf<"change.assigned"> => {
  const { name } = header
  const body = { ...askedOf(header), workspace, overlaps: overlaps.map(({ change, files }) => ({ change, files })) }
  const from = Schema.decodeUnknownSync(Sender)(header.opened.by)
  const message: NewMessageOf<"change.assigned"> = { kind: "change.assigned", from, to: writerOf(header), subject: name, change: name, body }
  const short = fit(message, { all: "`mstack record get change <name>` says what each one touches", onlyLists: true })
  return isTooLong(short) ? { ...message, body: { ...body, overlaps: [] } } : short
}

/** A text that a record or the board does not take, before anything is written. */
export const holdTexts = Effect.fnUntraced(function*(header: Change) {
  yield* holdNoKey([header.goal, header.left_out ?? "", header.proof ?? "", header.no_architecture ?? ""].join("\n"))
  const { body, kind } = assignment(header, (yield* Workspaces).folderOf(writerOf(header)), [])
  const refused = refuseMessageText(yield* Effect.fromResult(printMessageBody(kind, body)))
  if (refused !== undefined) return yield* refused
})

const writeRecords = ({ gives_up, header, undoes }: Opening) =>
  writeFresh(Effect.gen(function*() {
    const records = yield* Records
    if ((yield* records.find("change", header.name)) !== undefined) return undefined
    const sections = [{ heading: "Reports", text: "" }, { heading: "Reviews", text: "" }]
    const opened: NewRecord = { kind: "change", id: header.name, rev: 0, value: { header, before: "", sections } }
    const closed = gives_up === null ? undefined : yield* recordsOf(gives_up)
    return {
      records: [opened, ...(closed?.records ?? [])],
      ...(closed === undefined ? {} : { log: closed.log }),
      message: gives_up === null ? `Open ${header.name}` : `Open ${header.name} in place of ${gives_up.change}`,
      by: header.opened.by
    }
  }))

/** A record that cannot be written opens nothing: the name and the item are free again, and what it gave up is open. */
const forget = (intent: Uuid, { gives_up, header: { name } }: Opening) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      Effect.gen(function*() {
        yield* tx.remove("change", { name, state: "opening" })
        if (gives_up !== null) yield* putBack(tx, gives_up.change)
        yield* tx.settle(intent)
      })))

/** Whoever writes it in its own folder had something there, and it is not in the new change. */
const linesOf = Effect.fnUntraced(function*({ gives_up, header }: Opening, workspace: string) {
  const own = isItsOwn(header) ? reposIn(yield* (yield* Workspaces).look(workspace)) : []
  const left = saysWithout([...new Set([...gives_up?.saved?.without ?? [], ...own])])
  return [...(yield* beforeIt(header)), ...(left === "" ? [] : [left])]
})
const beforeIt = Effect.fnUntraced(function*(header: Change) {
  if (!isItsOwn(header)) return []
  const { path } = yield* (yield* Place).project
  const ref = saveRef(beforeName(nameOf(writerOf(header)), header.name), "saves")
  return (yield* (yield* Git).resolve(path, ref)) === undefined
    ? []
    : [`What was in that folder is not in the change. It is saved: \`git fetch origin ${ref}\` brings it`]
})

/**
 * From the intent to the end: the record, the workspace, and then the row, the message and the end of the intent in one
 * transaction. The workspace goes before the message, because whoever gets it works there. Doing it again changes nothing.
 */
export const finishOpening = Effect.fnUntraced(function*(intent: Uuid, opening: Opening, answer?: { readonly call: Call; readonly lines: ReadonlyArray<string> }) {
  const { gives_up, header } = opening
  const { name } = header
  const store = yield* Store
  const workspaces = yield* Workspaces
  yield* writeRecords(opening).pipe(
    Effect.tapError((error) => (error as { readonly _tag: string })._tag === "Refused" ? forget(intent, opening) : Effect.void)
  )
  const writer = writerOf(header)
  const { base } = header.opened
  const workspace = yield* (isItsOwn(header) ? workspaces.branchIn(writer, name, base) : workspaces.make(name, base))
  const overlaps = yield* overlapsOf(header)
  const cto = yield* ctoOf(rowOf(header))
  const output = { change: name, workspace, writer: writer as string, overlaps, lines: [...(answer?.lines ?? []), ...(yield* linesOf(opening, workspace))] }

  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const moved = yield* tx.update("change", { name, state: "opening" }, { state: "open" })
      if (moved > 0) {
        if (gives_up !== null) yield* closeRows(tx, gives_up)
        yield* tx.event({ actor: header.opened.by, kind: "change.opened", subject: name, data: { change: name, by: header.opened.by } })
        const copy = header.opened.by === "supervisor" ? { copy_to: cto } : {}
        if (!isItsOwn(header)) yield* tx.send({ ...assignment(header, workspace, overlaps), ...copy })
      }
      yield* tx.settle(intent)
      if (answer !== undefined) yield* keepAnswer(tx, answer.call, output)
    })
  )
  if (gives_up !== null) yield* finishPrepared([gives_up.change])
  return output
})
