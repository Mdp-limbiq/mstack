import { Clock, Effect, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { basename, join } from "node:path"
import { Place } from "../core/program/place.ts"
import { ProjectName, Text, Time, Uuid } from "../core/schema/ids.ts"
import type { PendingRow } from "../core/schema/tables/index.ts"
import { Files } from "../core/services/platform.ts"
import { MachineStore } from "../core/services/store.ts"
import { remoteFolder } from "./folder.ts"

// The table `pending`: the commands for a server that could not be sent, in the order in which the owner gave them. Beside
// the row, `~/.mstack/remote/<project>/kept` has what was on the standard input of each one and who gave it.

/** What the row does not have. */
const Beside = Schema.fromJsonString(Schema.Struct({
  /** As it travels. It was looked at when the command was given. */
  caller: Text,
  /** Since when the server says that it cannot do it, although there is a connection. */
  failing_since: Schema.NullOr(Time)
}))
export type Beside = typeof Beside.Type

type Kept = Pick<PendingRow, "input_path">

const keptFolder = (project: string) => Effect.map(Place, ({ mstackHome }) => join(remoteFolder(mstackHome, project), "kept"))
const besideOf = (input: string) => input.replace(/\.input$/, ".json")

const encodeBeside = (one: Beside) => Effect.map(Effect.orDie(Schema.encodeEffect(Beside)(one)), (text) => `${text}\n`)

export const writeBeside = Effect.fnUntraced(function*({ input_path }: Kept, one: Beside) {
  if (input_path !== null) yield* (yield* Files).write(besideOf(input_path), yield* encodeBeside(one))
})

export const readInput = Effect.fnUntraced(function*({ input_path }: Kept) {
  return input_path === null ? undefined : yield* (yield* Files).readBytes(input_path)
})

/** All that its row does not have. */
export const readKept = Effect.fnUntraced(function*(row: Kept) {
  const input = yield* readInput(row)
  const beside = yield* Schema.decodeEffect(Beside)(yield* (yield* Files).read(besideOf(row.input_path ?? "")))
  return { input, beside }
})

/** The one that has this id, of any project of this computer. */
export const keptWith = Effect.fnUntraced(function*(requestId: string) {
  return yield* (yield* MachineStore).row("pending", { request_id: Uuid.make(requestId) })
})

/** In their order. */
export const keptFor = Effect.fnUntraced(function*(project: string) {
  if (!Schema.is(ProjectName)(project)) return []
  return yield* (yield* MachineStore).rows("pending", { project }, { order: ["at"] })
})

export interface ToKeep {
  readonly project: string
  readonly requestId: string
  readonly program: string
  readonly args: ReadonlyArray<string>
  readonly caller: string
  readonly input: Uint8Array | undefined
}

/**
 * Says whether it was kept: not when there is a row with that id, that is of this command or of another one. The files
 * go first, because a row whose input is not there would be another command, and each time has its own ones, so that
 * nobody writes over what somebody else kept.
 */
export const keep = Effect.fnUntraced(function*({ args, caller, input, program, project, requestId }: ToKeep) {
  const files = yield* Files
  const input_path = join(yield* keptFolder(project), `${requestId}.${randomUUID().slice(0, 8)}.input`)
  yield* writeBeside({ input_path: Text.make(input_path) }, { caller, failing_since: null })
  yield* files.write(input_path, input ?? "")
  const isKept = yield* (yield* MachineStore).transaction((tx) =>
    Effect.gen(function*() {
      if ((yield* tx.row("pending", { request_id: Uuid.make(requestId) })) !== undefined) return false
      const last = yield* tx.row("pending", {}, { order: ["-at"] })
      // The hour is their order, and two of the same millisecond would have none
      const at = last === undefined || last.at < tx.at ? tx.at : Time.make(new Date(Date.parse(last.at) + 1).toISOString())
      yield* tx.insert("pending", {
        project: ProjectName.make(project),
        request_id: Uuid.make(requestId),
        program: Text.make(program),
        arguments: args,
        input_path: Text.make(input_path),
        at,
        tried_at: null
      })
      return true
    })
  )
  if (!isKept) yield* forget({ input_path: Text.make(input_path) })
  return isKept
})

/** What is beside a row that is no longer there. */
export const forget = Effect.fnUntraced(function*({ input_path }: Kept) {
  if (input_path === null) return
  const files = yield* Files
  yield* files.remove(input_path)
  yield* files.remove(besideOf(input_path))
}, (work) => Effect.ignore(work))

const aDay = 86_400_000

/** What a program left that was killed between a file and its row. One that is writing them now is not that old. */
export const sweep = Effect.fnUntraced(function*(project: string) {
  const files = yield* Files
  const folder = yield* keptFolder(project)
  if ((yield* files.info(folder)) === undefined) return
  const known = new Set((yield* keptFor(project)).map(({ input_path }) => basename(input_path ?? "", ".input")))
  const oldest = (yield* Clock.currentTimeMillis) - aDay
  for (const name of yield* files.list(folder)) {
    if (known.has(name.replace(/\.(input|json)$/, ""))) continue
    const its = yield* files.info(join(folder, name))
    if (its !== undefined && Date.parse(its.modifiedAt) < oldest) yield* files.remove(join(folder, name))
  }
}, (work) => Effect.ignore(work))

/** The server has it, or said its last word about it. */
export const takeOut = Effect.fnUntraced(function*(row: PendingRow) {
  yield* (yield* MachineStore).transaction((tx) => tx.remove("pending", { request_id: row.request_id }))
  yield* forget(row)
})
