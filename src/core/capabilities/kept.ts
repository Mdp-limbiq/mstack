import { Effect, Exit, Schema } from "effect"
import { isAbsolute, join } from "node:path"
import { Place } from "../program/place.ts"
import { sha256 } from "../schema/hash.ts"
import { Sha256, TeamRole, Text, Time } from "../schema/ids.ts"
import { Need } from "../services/capabilities.ts"
import { Files, Processes } from "../services/platform.ts"
import { keysOf } from "./room.ts"
import { ofDsh } from "./rows.ts"
import type { ToolServer } from "./servers.ts"

// What was asked, in a file for each answer: dsh and a shell write them, and none undoes what the other wrote.

const KeptServer = Schema.Struct({
  /** Of the command and the files that it runs. With another one, it is asked again. */
  key: Sha256,
  there: Schema.Boolean,
  version: Schema.optionalKey(Schema.String),
  /** The program that it drives, as it said. */
  drives: Schema.optionalKey(Text),
  says: Text,
  asked_at: Time
})
export type KeptServer = typeof KeptServer.Type

/** What dsh gives to a role with its model. */
const KeptRole = Schema.Struct({
  role: TeamRole,
  model: Text,
  version: Text,
  has: Schema.Array(Need),
  asked_at: Time
})
export type KeptRole = typeof KeptRole.Type

const folder = Effect.gen(function*() {
  const { path } = yield* (yield* Place).project
  return join(path, ".mstack", "state", "capabilities")
})

const read = Effect.fnUntraced(function*<S extends Schema.Codec<unknown, unknown>>(schema: S, name: string) {
  const text = yield* (yield* Files).readIfThere(join(yield* folder, `${name}.json`))
  if (text === undefined) return undefined
  // One of another version of mstack is asked again
  const kept = Schema.decodeUnknownExit(Schema.fromJsonString(schema))(text)
  return Exit.isSuccess(kept) ? kept.value as S["Type"] : undefined
})
const write = Effect.fnUntraced(function*(name: string, value: object) {
  yield* (yield* Files).write(join(yield* folder, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`)
})

/**
 * From when something is not there, until it is. Only the first one that finds it makes the file, so that two that ask at
 * once say the same hour.
 */
const fileOfSince = (name: string) => Effect.map(folder, (its) => join(its, `${name}.since`))
const readSince = Effect.fnUntraced(function*(name: string) {
  return yield* (yield* Files).readIfThere(yield* fileOfSince(name))
})
const keepSince = Effect.fnUntraced(function*(name: string, isThere: boolean, at: Time) {
  const files = yield* Files
  const file = yield* fileOfSince(name)
  if (isThere) return yield* files.remove(file)
  yield* files.create(file, at).pipe(Effect.catchIf(({ reason }) => reason === "Exists", () => Effect.void))
})

export const readServer = ({ name }: ToolServer) => read(KeptServer, `server-${name}`)
export const serverLacksSince = ({ name }: ToolServer) => readSince(`server-${name}`)
export const keepServer = Effect.fnUntraced(function*({ name }: ToolServer, kept: KeptServer) {
  // Before the answer: who reads that it is not there also reads from when
  yield* keepSince(`server-${name}`, kept.there, kept.asked_at)
  yield* write(`server-${name}`, kept)
})
export const readRole = (role: TeamRole) => read(KeptRole, `role-${role}`)
export const roleLacksSince = (role: TeamRole, need: Need) => readSince(`role-${role}-${need}`)
export const keepRole = Effect.fnUntraced(function*(kept: KeptRole) {
  for (const need of ofDsh) yield* keepSince(`role-${kept.role}-${need}`, kept.has.includes(need), kept.asked_at)
  yield* write(`role-${kept.role}`, kept)
})

/** A program that was updated has another size or another hour, and then nobody knows whether it still works. */
export const keyOf = Effect.fnUntraced(function*({ command: [program, ...args], name, need }: ToolServer, drives: string | undefined) {
  const files = yield* Files
  const found = isAbsolute(program) ? program : yield* (yield* Processes).which(program)
  const paths = [found ?? program, ...args, ...(drives === undefined ? [] : [drives]), ...(need === "mcp" ? [yield* keysOf(name)] : [])].filter((one) => isAbsolute(one))
  const stamps = yield* Effect.forEach(paths, (path) =>
    files.real(path).pipe(
      Effect.flatMap(files.info),
      Effect.map((info) => [path, info?.size, info?.modifiedAt]),
      Effect.catch(() => Effect.succeed([path]))
    ))
  return sha256(JSON.stringify([program, args, stamps]))
})
