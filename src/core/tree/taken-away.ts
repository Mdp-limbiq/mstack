import { Effect, Schema } from "effect"
import { join } from "node:path"
import { Commit } from "../schema/ids.ts"
import type { Where } from "./folder.ts"

// The files that a move of the base takes out of the folder before git goes forward. It is written before, so that if
// the move is cut there nobody takes them for files that a person deleted.

const Taken = Schema.fromJsonString(Schema.Struct({ from: Commit, to: Commit, paths: Schema.Array(Schema.String) }))
const pathOf = ({ project }: Where) => join(project, ".mstack", "state", "taken-away.json")

export const noteTaken = (where: Where, taken: typeof Taken.Type) =>
  where.files.write(pathOf(where), `${JSON.stringify(taken)}\n`)

export const forgetTaken = (where: Where) => where.files.remove(pathOf(where))

/** What that same move had taken away. */
export const takenBy = Effect.fnUntraced(function*(where: Where, from: Commit, to: Commit) {
  const text = yield* where.files.readIfThere(pathOf(where))
  const taken = text === undefined ? undefined : yield* Schema.decodeEffect(Taken)(text).pipe(Effect.catch(() => Effect.undefined))
  return new Set(taken?.from === from && taken.to === to ? taken.paths : [])
})
