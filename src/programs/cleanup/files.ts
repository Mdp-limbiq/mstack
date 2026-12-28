import { Effect } from "effect"
import { join } from "node:path"
import { oldLogs } from "../../bus/server.ts"
import { logsOf } from "../../core/capabilities/log.ts"
import type { Sha256 } from "../../core/schema/ids.ts"
import { Files } from "../../core/services/platform.ts"
import { Store } from "../../core/services/store.ts"
import { stateFolder } from "../../core/state/index.ts"
import { hostFolder } from "../../dsh/supervisor/wanted.ts"
import { logOf } from "../../dsh/supervisor/outside/one-life.ts"
import { beforeFolder } from "../rebuild/old-store.ts"
import { hourOf, lastWrite, namesIn } from "./old.ts"
import type { Ages, Old } from "./old.ts"

// The files and folders that only mstack writes, and that hold no work of anybody.

type Needs = Files | Store

const remove = (path: string) => Effect.flatMap(Files, (files) => Effect.as(files.remove(path), true))

/** One that was written meanwhile stays. */
const stillOld = (path: string, isOld: (at: number) => boolean) =>
  Effect.flatMap(lastWrite(path), (at) => at !== undefined && isOld(at) ? remove(path) : Effect.succeed(false))

/** What was moved aside: each folder has the hour in its name. */
const aside = Effect.fnUntraced(function*(what: string, folder: string, { isOld }: Ages) {
  return (yield* namesIn(folder)).filter((name) => isOld(hourOf(name))).map((name): Old<Needs> => ({
    what,
    path: join(folder, name),
    take: remove(join(folder, name))
  }))
})
export const oldBusLogs = (project: string, ages: Ages) => aside("log of the bus", oldLogs(project), ages)
export const oldStores = (project: string, ages: Ages) => aside("store of before a rebuild", beforeFolder(stateFolder(project)), ages)

const filesUnder = (folder: string): Effect.Effect<ReadonlyArray<string>, Effect.Error<ReturnType<typeof namesIn>>, Files> =>
  Effect.gen(function*() {
    const files = yield* Files
    const inside = yield* Effect.forEach(yield* namesIn(folder), (name) =>
      Effect.flatMap(files.info(join(folder, name)), (info) =>
        info?.kind === "folder" ? filesUnder(join(folder, name)) : Effect.succeed(info === undefined ? [] : [join(folder, name)])))
    return inside.flat()
  })

/** Each text is read once. One that cannot be read names nothing to anybody. */
const readerOf = (store: Store["Service"]) => {
  const read = new Map<string, string>()
  return Effect.fnUntraced(function*(path: string, sha256: Sha256) {
    const known = read.get(sha256) ?? (yield* store.readText({ path, sha256 }).pipe(Effect.orElseSucceed(() => "")))
    read.set(sha256, known)
    return known
  })
}

export const oldRunLogs = Effect.fnUntraced(function*(project: string, { isOld }: Ages) {
  const store = yield* Store
  const read = readerOf(store)
  /** What somebody still has to read, that names the log of a run which failed. */
  const isNamed = Effect.fnUntraced(function*(path: string) {
    const messages = [...yield* store.rows("inbox", { state: { in: ["waiting", "given"] } }), ...yield* store.rows("outbox", { posted_at: null })]
    const flags = yield* store.rows("flag", { state: "open" })
    const all = [
      ...messages.map((one) => read(one.body_path, one.body_sha256)),
      ...flags.map((one) => read(one.text_path, one.text_sha256))
    ]
    return (yield* Effect.all(all)).some((text) => text.includes(path))
  })
  /** Something writes there, and it may have said nothing for months, or somebody was told to read it. */
  const isUsed = Effect.fnUntraced(function*(path: string) {
    if (path === logOf(project)) return true
    if ((yield* store.row("check_result", { log_path: path, state: "running" })) !== undefined) return true
    if ((yield* store.row("serve", { log_path: path, state: { in: ["wanted", "starting", "ready", "stopping"] } })) !== undefined) return true
    return yield* isNamed(path)
  })
  const all = yield* filesUnder(join(project, ".mstack", "logs"))
  return yield* oldOnes("log", all, isOld, isUsed)
})

/** The ones that are old by their last write, and that nobody uses. */
const oldOnes = Effect.fnUntraced(function*<E, R>(
  what: string,
  paths: ReadonlyArray<string>,
  isOld: (at: number) => boolean,
  isUsed: (path: string) => Effect.Effect<boolean, E, R>
) {
  const found: Array<Old<Needs | R>> = []
  for (const path of paths) {
    const at = yield* lastWrite(path)
    if (at === undefined || !isOld(at) || (yield* isUsed(path))) continue
    const take = Effect.flatMap(isUsed(path), (its) => its ? Effect.succeed(false) : stillOld(path, isOld)) as Old<Needs | R>["take"]
    found.push({ what, path, take })
  }
  return found
})

/** What a session said, in the log of dsh. One that has not ended goes on from it. */
export const oldConversations = Effect.fnUntraced(function*(_project: string, { isOld }: Ages) {
  const store = yield* Store
  const logs = yield* logsOf
  const idOf = new Map([...logs].map(([id, path]) => [path, id]))
  return yield* oldOnes("conversation", [...logs.values()], isOld, (path) =>
    Effect.map(store.row("session", { dsh_session: idOf.get(path)!, state: { not: "ended" } }), (row) => row !== undefined))
})

/** The large texts of the store that no row, no open flag and no message of a duty names: `keepText` writes them before the transaction, and that one may not have been. */
export const oldTexts = Effect.fnUntraced(function*(project: string, { isOld }: Ages) {
  const store = yield* Store
  const folder = join(stateFolder(project), "texts")
  const read = readerOf(store)
  /** What the open flags say: they name the file where all of a long text is, or the two patches of a change. */
  const flagsSay = Effect.gen(function*() {
    const flags = yield* store.rows("flag", { state: "open" })
    return yield* Effect.forEach(flags, ({ text_path, text_sha256 }) => read(text_path, text_sha256))
  })
  /** A message of a duty stays, and a long one names the file where all of it is. One that comes meanwhile writes its file again. */
  const inDuties = yield* Effect.cached(Effect.gen(function*() {
    const named = new Set<string>()
    for (const { body_path: path, body_sha256: sha256 } of yield* store.rows("outbox", { kind: "duty" })) {
      const text = yield* read(path, sha256)
      for (const [one] of text.matchAll(/\b[0-9a-f]{64}\b/g)) named.add(one)
    }
    return named
  }))
  const isNamed = Effect.fnUntraced(function*(path: string) {
    const sha256 = path.slice(folder.length + 1) as never
    const found = yield* Effect.all([
      store.row("outbox", { body_sha256: sha256 }),
      store.row("inbox", { body_sha256: sha256 }),
      store.row("submission", { report_sha256: sha256 }),
      store.row("review", { text_sha256: sha256 }),
      store.row("direction", { text_sha256: sha256 }),
      store.row("flag", { text_sha256: sha256 }),
      store.row("session", { brief_sha256: sha256 }),
      store.row("runbook_run", { report_sha256: sha256 }),
      store.row("unwritten_text", { sha256 })
    ])
    if (found.some((row) => row !== undefined) || (yield* flagsSay).some((text) => text.includes(sha256))) return true
    if ((yield* inDuties).has(sha256)) return true
    return JSON.stringify(yield* store.rows("intent", { done_at: null })).includes(sha256)
  })
  const names = (yield* namesIn(folder)).filter((name) => /^[0-9a-f]{64}$/.test(name))
  return yield* oldOnes("text", names.map((name) => join(folder, name)), isOld, isNamed)
})

const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
/** The name that a file has while it is written, and the index of a git that only looks. */
const halfway = new RegExp(`^(?:\\..+\\.${uuid}\\.tmp|index-${uuid}(?:\\.lock)?)$`)

/** What a program that was killed was writing. */
export const leftHalfway = Effect.fnUntraced(function*(project: string, { isLeft }: Ages) {
  const state = stateFolder(project)
  const paths = yield* Effect.forEach([state, join(state, "texts"), hostFolder(project)], (folder) =>
    Effect.map(namesIn(folder), (names) => names.filter((name) => halfway.test(name)).map((name) => join(folder, name))))
  return yield* oldOnes("left halfway", paths.flat(), isLeft, () => Effect.succeed(false))
})
