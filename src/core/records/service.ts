import { Duration, Effect, Exit, Layer, Result } from "effect"
import { settingsOf } from "../settings.ts"
import { Place } from "../program/place.ts"
import { Refused } from "../schema/errors.ts"
import {
  broughtFiles,
  decisionLogPath,
  readDecisionLog,
  readRecord,
  recordKinds
} from "../schema/records/index.ts"
import type { DecisionLogRow, RecordKindName, RowsFile } from "../schema/records/index.ts"
import { Files, Git, Locks, Processes } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, ValueOf } from "../services/records.ts"
import { openBranch, textAt } from "./branch.ts"
import { checkAll, readFilesOf } from "./check.ts"
import { anyKind, idAt } from "./kinds.ts"
import { readBase, readMstackYaml } from "./product.ts"
import { makePush } from "./push.ts"
import { makeWrite } from "./write.ts"

const read = <K extends RecordKindName>(kind: K, id: string, text: string): Result.Result<KeptRecord<K>, Refused> => {
  const path = recordKinds[kind].path(id)
  return readRecord(anyKind(kind), text).pipe(
    Result.map((value) => ({ kind, id, path, text, value: value as unknown as ValueOf<K> })),
    Result.mapError(({ rule, satisfy, says }) => new Refused({ rule, says: `${path}: ${says}`, satisfy }))
  )
}

const make = Effect.gen(function*() {
  const project = (yield* (yield* Place).project).path
  const services = yield* Effect.context<Git | Files | Locks | Processes>()
  const git = yield* Git
  const branch = yield* openBranch(project)
  const mstackYaml = (commit?: string) => readMstackYaml(project, commit).pipe(Effect.provideContext(services))
  const settings = readBase(project).pipe(
    Effect.provideContext(services),
    Effect.map(({ yaml, ignored }) => ({ ...settingsOf(yaml), ...(ignored.length === 0 ? {} : { ignored }) }))
  )
  const inBase = readFilesOf(project).pipe(Effect.provideContext(services))
  const write = yield* makeWrite(project, branch, inBase)
  const push = yield* makePush(project)

  const find = <K extends RecordKindName>(kind: K, id = "") =>
    Effect.gen(function*() {
      const text = yield* textAt(yield* branch.now, recordKinds[kind].path(id))
      return text === undefined ? undefined : yield* Effect.fromResult(read(kind, id, text))
    })

  const atCommit = <K extends RecordKindName>(commit: string, kind: K, id: string) => Effect.gen(function*() {
    const text = yield* git.readFile(project, commit, recordKinds[kind].path(id))
    return text === undefined ? undefined : yield* Effect.fromResult(read(kind, id, text))
  })

  const brought = <A>({ path, read }: RowsFile<A>) =>
    Effect.gen(function*() {
      const text = yield* textAt(yield* branch.now, path)
      return text === undefined ? [] : yield* Effect.fromResult(read(text))
    })

  return Records.of({
    commit: branch.commit,
    find,
    get: <K extends RecordKindName>(kind: K, id = "") =>
      Effect.flatMap(find(kind, id), (found) =>
        found === undefined
          ? Effect.fail(
            new Refused({
              rule: "no-such-record",
              says: `there is no ${recordKinds[kind].path(id)}`,
              satisfy: `Look at \`mstack record list ${kind}\``
            })
          )
          : Effect.succeed(found)),
    list: <K extends RecordKindName>(kind: K) =>
      Effect.gen(function*() {
        const now = yield* branch.now
        const ids = [...now.paths].flatMap((path) => idAt(kind, path) ?? []).sort()
        const texts = yield* now.texts(ids.map((id) => recordKinds[kind].path(id)))
        return ids.flatMap((id) => {
          const one = read(kind, id, texts.get(recordKinds[kind].path(id))!)
          return Result.isSuccess(one) ? [one.success] : []
        })
      }),
    history: <K extends RecordKindName>(kind: K, id = "") =>
      Effect.gen(function*() {
        const path = recordKinds[kind].path(id)
        const commits = yield* git.log(project, yield* branch.commit, { paths: [path] })
        const texts = yield* Effect.forEach(commits, ({ commit }) => git.readFile(project, commit, path), { concurrency: 8 })
        return texts.flatMap((text) => {
          const one = text === undefined ? undefined : read(kind, id, text)
          return one !== undefined && Result.isSuccess(one) ? [one.success] : []
        })
      }),
    atRevision: <K extends RecordKindName>(kind: K, id: string, rev: number) => Effect.gen(function*() {
      const history = yield* git.log(project, yield* branch.commit, { paths: [recordKinds[kind].path(id)] })
      const versions = yield* Effect.forEach(history, ({ commit }) => Effect.map(atCommit(commit, kind, id), (record) => ({ commit, record })), { concurrency: 8 })
      const matches = versions.filter(({ record }) => record !== undefined && "rev" in record.value.header && record.value.header.rev === rev)
      if (matches.length !== 1) return undefined
      const { commit, record } = matches[0]!
      return { record: record!, find: <P extends RecordKindName>(name: P, key: string) => atCommit(commit, name, key) }
    }),
    writtenSince: Effect.fnUntraced(function*(last, others) {
      if (others.length === 0) return []
      const now = yield* branch.commit
      const [since] = yield* git.log(project, now, { paths: [recordKinds[last.kind].path(last.id)], limit: 1 })
      if (since === undefined) return []
      const byPath = new Map(others.map((one) => [recordKinds[one.kind].path(one.id), one]))
      // `-m`: a merge says its files too. Each commit is a mark with its author, and then its paths
      const lines = yield* git.run(project, ["log", "-m", "--format=%x01%an", "--name-only", "--no-renames", "-z", `${since.commit}..${now}`, "--", ...byPath.keys()])
      return lines.split("\u0001").slice(1).flatMap((part) => {
        const [by = "", ...paths] = part.split(/[\0\n]+/)
        return paths.flatMap((path) => {
          const one = byPath.get(path)
          return one === undefined ? [] : [{ ...one, by }]
        })
      })
    }),
    decisionLog: Effect.gen(function*() {
      const text = yield* textAt(yield* branch.now, decisionLogPath)
      return text === undefined ? [] as ReadonlyArray<DecisionLogRow> : yield* Effect.fromResult(readDecisionLog(text))
    }),
    measures: brought(broughtFiles.measures),
    bills: brought(broughtFiles.bills),
    notices: brought(broughtFiles.notices),
    write: (order) => Effect.tap(Effect.map(Effect.provideContext(write(Effect.succeed(order)), services), (its) => its!), () => push),
    writeFrom: (make) => Effect.tap(Effect.provideContext(write(make), services), (its) => its === undefined ? Effect.void : push),
    check: (code) => Effect.flatMap(branch.now, (now) => checkAll(project, now, code)).pipe(Effect.provideContext(services)),
    settings: yield* Effect.cachedWithTTL(settings, (exit) => Exit.isSuccess(exit) && !exit.value.ignored ? Duration.infinity : 0),
    mstackYaml
  })
})

/** The records of the project of this call. */
export const layerRecords = Layer.effect(Records, make)
