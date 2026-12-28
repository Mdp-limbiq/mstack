import { Schema } from "effect"
import { constants, zstdDecompressSync } from "node:zlib"
import { Effect } from "effect"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { Files } from "../services/platform.ts"

// dsh's own log of a session, read to count. Its folder is `host/sessions/<folder of the work>/<session>/`, with a file for
// each version of its format, and dsh goes on with the highest.

/** The events that count. Any other one, of this version of dsh or of another, is passed over. */
const Call = Schema.Struct({
  type: Schema.Literal("tool/call"),
  time: Schema.Number,
  data: Schema.Struct({ name: Schema.String, arguments: Schema.String })
})
const readCall = Schema.decodeUnknownOption(Schema.fromJsonString(Call))
const Skill = Schema.fromJsonString(Schema.Struct({ name: Schema.String }))
const readSkill = Schema.decodeUnknownOption(Skill)

export interface ToolCall {
  /** In milliseconds. */
  readonly at: number
  readonly tool: string
  /** The guide that it opened, when it is that tool. */
  readonly skill: string | undefined
  /** How many researchers it asked for. */
  readonly researchers: number
}

/** `research_ask` has a researcher for each question. */
const Questions = Schema.fromJsonString(Schema.Struct({ questions: Schema.Array(Schema.Unknown) }))
const readQuestions = Schema.decodeUnknownOption(Questions)

const fileOf = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/

/** What was written before a crash is read, also when its last part is not whole. */
const textOf = (bytes: Uint8Array, isShort: boolean) =>
  (isShort ? zstdDecompressSync(bytes, { finishFlush: constants.ZSTD_e_flush }) : Buffer.from(bytes)).toString("utf8")

/** Where the log of each session is, by its id. */
export const logsOf = Effect.gen(function*() {
  const files = yield* Files
  const { path } = yield* (yield* Place).project
  const root = join(path, ".mstack", "host", "sessions")
  if ((yield* files.info(root)) === undefined) return new Map<string, string>()
  const folders = yield* Effect.forEach(yield* files.list(root), (folder) =>
    Effect.map(files.list(join(root, folder)), (ids) => ids.map((id) => [id, join(root, folder, id)] as const)), { concurrency: 8 })
  return new Map(folders.flat())
})

/** Read the same generation that dsh would resume. Skip logs older than the count needs. */
export const logLines = Effect.fnUntraced(function*(folder: string, since = 0) {
  const files = yield* Files
  const names = (yield* files.list(folder)).map((name) => fileOf.exec(name)).filter((one) => one !== null)
  const last = names.toSorted((a, b) => Number(a[1] ?? 0) - Number(b[1] ?? 0)).at(-1)
  if (last === undefined) return []
  const path = join(folder, last[0])
  const info = yield* files.info(path)
  if (info === undefined || Date.parse(info.modifiedAt) < since) return []
  const bytes = yield* files.readBytes(path)
  const text = yield* Effect.try({
    try: () => textOf(bytes, last[2] !== undefined),
    catch: (error) => new Unavailable({ needs: path, says: `it cannot be read: ${String(error)}` })
  })
  return text.split("\n")
})

/** The tools that it called, from the first one on. `since`: a log with nothing after it is not opened. */
export const callsOf = Effect.fnUntraced(function*(folder: string, since: number) {
  return (yield* logLines(folder, since)).flatMap((line): ReadonlyArray<ToolCall> => {
    // Most lines are of the model and are long, and reading each one as JSON would take minutes
    if (!line.includes("\"tool/call\"")) return []
    const call = readCall(line)
    if (call._tag === "None" || call.value.time < since) return []
    const { data: { arguments: given, name }, time } = call.value
    const skill = name === "skill" ? readSkill(given) : undefined
    const asked = name === "research_ask" ? readQuestions(given) : undefined
    return [{
      at: time,
      tool: name,
      skill: skill?._tag === "Some" ? skill.value.name : undefined,
      researchers: asked?._tag === "Some" ? asked.value.questions.length : 0
    }]
  })
})
