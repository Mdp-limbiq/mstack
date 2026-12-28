import { Effect, Option, Schema, Stream } from "effect"
import { join } from "node:path"
import { markOf, notRegistered, readMark, refuseIfNotYours, textChanged } from "../core/owner/index.ts"
import type { Caller } from "../core/program/caller.ts"
import type { InboxItem } from "../core/program/contracts/inbox.ts"
import { progress } from "../core/program/contracts/progress.ts"
import { Place } from "../core/program/place.ts"
import type { Project } from "../core/program/place.ts"
import { canonical, sha256 } from "../core/schema/hash.ts"
import { Text, Time } from "../core/schema/ids.ts"
import { Files } from "../core/services/platform.ts"
import { Ask } from "./ask.ts"
import { textsOf } from "./texts.ts"

// What a server refused of the commands that were kept while there was no connection. The files are of this computer, and
// the server knows nothing of them, so they are read and closed here.

const Refusal = Schema.Struct({
  request_id: Text,
  program: Text,
  arguments: Schema.Array(Schema.String),
  /** What was on its standard input, such as the words of the owner. */
  input: Schema.NullOr(Schema.String),
  says: Schema.String,
  at: Time
})
type Refusal = typeof Refusal.Type
const RefusalFile = Schema.fromJsonString(Refusal)

export const refusedFolder = (mstackHome: string, project: string): string => join(mstackHome, "remote", project, "refused")
const pathOf = (mstackHome: string, project: string, id: string) => join(refusedFolder(mstackHome, project), `${id}.json`)

export const writeRefused = Effect.fnUntraced(function*(project: string, one: Refusal) {
  const { mstackHome } = yield* Place
  const text = yield* Effect.orDie(Schema.encodeEffect(RefusalFile)(one))
  yield* (yield* Files).write(pathOf(mstackHome, project, one.request_id), `${text}\n`)
})

const mark = (one: Refusal) => markOf("refused", one.request_id, sha256(canonical([one.program, one.arguments, one.input, one.says])))

/** The ones that nobody closed. A file that cannot be read is said and hides no other one. */
const readRefused = Effect.fnUntraced(function*(project: string) {
  const { mstackHome } = yield* Place
  const files = yield* Files
  const folder = refusedFolder(mstackHome, project)
  if ((yield* files.info(folder)) === undefined) return []
  const names = (yield* files.list(folder)).filter((name) => name.endsWith(".json"))
  const all = yield* Effect.forEach(names, (name) =>
    files.read(join(folder, name)).pipe(
      Effect.flatMap(Schema.decodeEffect(RefusalFile)),
      Effect.map(Option.some),
      Effect.catch((error) => Effect.as(Effect.logWarning(`${join(folder, name)} cannot be read: ${error.message}`), Option.none<Refusal>()))
    ))
  return all.flatMap(Option.toArray).sort((a, b) => (a.at < b.at ? -1 : 1))
})

/** The record that the command was about, and the option that it chose. The title is on the server, that may not answer. */
const aboutOf = ({ arguments: given }: Refusal) => {
  const id = given.map((one) => /^(?:[a-z]+\/)?(\d{4}-\d{2}-\d{2}-[a-z0-9-]+)(?:@|$)/.exec(one)?.[1]).find((one) => one !== undefined)
  const at = given.findIndex((one) => /^--option(=|$)/.test(one))
  return { about: id, option: at === -1 ? undefined : given[at]!.split("=")[1] ?? given[at + 1] }
}

/** The rule that said no, as the frame prints it, or undefined when it ended in another way. */
const ruleOf = ({ says }: Refusal) => /(?:^|\s)refused: ([a-z-]+)/.exec(says)?.[1]

export const refusedItems = Effect.fnUntraced(function*({ host, name }: Project) {
  const all = yield* readRefused(name)
  if (all.length === 0) return []
  const text = yield* textsOf("inbox", undefined)
  return all.map((one): typeof InboxItem.Type => ({
    project: name,
    mark: mark(one),
    class: "team",
    text: text.refused({ host: host ?? name, program: one.program, ...aboutOf(one), rule: ruleOf(one), said: one.says.trim(), words: one.input?.trim() || undefined }),
    since: one.at,
    next: `mstack inbox --shown ${mark(one)}`
  }))
})

export const isRefusedMark = (given: string): boolean => readMark(given)?.kind === "refused"

/** The owner read it, so it is closed: nothing else would. Gives the line of progress, as every `--shown` does. */
export const showRefused = Effect.fnUntraced(function*(given: string, caller: Caller) {
  const { mstackHome, project: ofCall } = yield* Place
  const project = yield* ofCall
  if (caller._tag !== "Owner" && caller._tag !== "Controller") return yield* notRegistered
  yield* refuseIfNotYours(caller)
  const found = (yield* readRefused(project.name)).find((one) => mark(one) === given)
  if (found === undefined) return yield* textChanged(given.split("@")[0]!)
  const { ask } = yield* Ask
  const [first] = yield* Stream.runCollect(ask(progress, "only", {}, { caller, project })).pipe(Effect.orElseSucceed(() => []))
  yield* (yield* Files).remove(pathOf(mstackHome, project.name, found.request_id))
  return first?.line ?? (yield* textsOf("hooks", project)).notReadIn(project.name)
})
