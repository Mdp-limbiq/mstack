import { Clock, Context, Effect, Layer, Result, Semaphore } from "effect"
import { decodeWith, printRow } from "../../src/core/schema/codec.ts"
import { Refused } from "../../src/core/schema/errors.ts"
import { sha256 } from "../../src/core/schema/hash.ts"
import { Commit, Day } from "../../src/core/schema/ids.ts"
import {
  acceptRecord,
  addedTo,
  broughtFiles,
  decisionLogColumns,
  decisionLogPath,
  MstackYaml,
  printRecord,
  readDecisionLog,
  readRecord,
  recordKinds,
  splitHeader
} from "../../src/core/schema/records/index.ts"
import type { RecordKindName, RecordKinds, RowsFile } from "../../src/core/schema/records/index.ts"
import type { RecordKind } from "../../src/core/schema/records/record.ts"
import { refuseSecrets } from "../../src/core/schema/secrets.ts"
import { Records } from "../../src/core/services/records.ts"
import type { KeptRecord, NewRecord, RecordProblem, Removal, ValueOf } from "../../src/core/services/records.ts"
import { settingsOf } from "../../src/core/settings.ts"
import { defaultMstackYaml, startingRecords } from "./world.ts"

// The records in memory, for the pieces that are not `src/core/records`: the real formats and the rules of each record,
// with no git. It does not hold a record to the others, nor the project's code to its rules.

/** What a test looks at. */
export class RecordFiles extends Context.Service<RecordFiles, {
  /** What is there, by path. */
  readonly files: ReadonlyMap<string, string>
  /** One for each write. */
  readonly commits: ReadonlyArray<{ readonly message: string; readonly by: string; readonly paths: ReadonlyArray<string> }>
}>()("test/RecordFiles") {}

export interface RecordsOptions {
  /** By path, over `project.yaml` and `milestones.yaml`. */
  readonly files?: Readonly<Record<string, string>>
  readonly mstackYaml?: Partial<typeof MstackYaml.Encoded>
}

const anyKind = (kind: RecordKindName) => recordKinds[kind] as unknown as RecordKind
const refuse = (rule: string, says: string, satisfy: string) => new Refused({ rule, says, satisfy })

/** Several faults of one record are one refusal, that says all of them. */
const together = ([first, ...rest]: readonly [Refused, ...Array<Refused>]) =>
  rest.length === 0 ? first : refuse(first.rule, [first, ...rest].map(({ says }) => says).join("; "), first.satisfy)

const today = Effect.map(Clock.currentTimeMillis, (millis) => Day.make(new Date(millis).toISOString().slice(0, 10)))

const make = Effect.fnUntraced(function*(options: RecordsOptions) {
  const files = new Map(Object.entries({ ...startingRecords(), ...options.files }))
  const commits: Array<{ readonly message: string; readonly by: string; readonly paths: ReadonlyArray<string> }> = []
  /** What each file was, from now back. */
  const before = new Map([...files].map(([path, text]) => [path, [text]]))
  const snapshots = [new Map(files)]
  /** The commit that was the last one before each write. */
  const parents: Array<Commit> = []
  const commitNow = () => Commit.make(sha256(JSON.stringify([...files, commits.length])).slice(0, 40))

  const read = <K extends RecordKindName>(kind: K, id: string, text: string): Result.Result<KeptRecord<K>, Refused> =>
    Result.map(readRecord(anyKind(kind), text), (value) => ({
      kind,
      id,
      path: recordKinds[kind].path(id),
      text,
      value: value as unknown as ValueOf<K>
    }))

  const find = <K extends RecordKindName>(kind: K, id = "") =>
    Effect.suspend((): Effect.Effect<KeptRecord<K> | undefined, Refused> => {
      const text = files.get(recordKinds[kind].path(id))
      return text === undefined ? Effect.succeed(undefined) : Effect.fromResult(read(kind, id, text))
    })

  const idsOf = (kind: RecordKindName) => {
    const [before = "", after] = recordKinds[kind].path("*").split("*")
    if (after === undefined) return files.has(before) ? [""] : []
    return [...files.keys()]
      .filter((path) => path.startsWith(before) && path.endsWith(after))
      .map((path) => path.slice(before.length, path.length - after.length))
      .sort()
  }

  const isThere = Effect.fnUntraced(function*({ id, kind, rev }: Removal) {
    const path = recordKinds[kind].path(id)
    const now = ((yield* find(kind, id))?.value.header as { readonly rev: number } | undefined)?.rev ?? 0
    if (now !== rev) {
      return yield* refuse("other-rev", `${path} is at rev ${now}, and you read ${rev}`, "Read it again, and make your change on it")
    }
    return path
  })

  const next = Effect.fnUntraced(function*(one: NewRecord) {
    const { id, kind, rev, value } = one
    const path = yield* isThere(one)
    const { more } = splitHeader(anyKind(kind), one.whole === true ? undefined : (yield* find(kind, id))?.value.header)
    const text = yield* Effect.fromResult(
      printRecord(anyKind(kind), { ...value, header: { ...more, ...value.header, rev: rev + 1 } } as never)
    )
    const accepted = acceptRecord(anyKind(kind), text, yield* today)
    return Result.isFailure(accepted) ? yield* together(accepted.failure) : { path, text, kind, id, rev: rev + 1 }
  })

  const brought = <A>({ path, read }: RowsFile<A>) =>
    Effect.suspend((): Effect.Effect<ReadonlyArray<A>, Refused> => {
      const text = files.get(path)
      return text === undefined ? Effect.succeed([]) : Effect.fromResult(read(text))
    })

  const mstackYaml = () => Effect.fromResult(decodeWith(MstackYaml, "mstack-yaml")({ ...defaultMstackYaml, ...options.mstackYaml }))
  const inTurn = yield* Semaphore.make(1)
  const records: Records["Service"] = Records.of({
    commit: Effect.sync(commitNow),
    find,
    get: <K extends RecordKindName>(kind: K, id = "") =>
      Effect.flatMap(find(kind, id), (found) =>
        found === undefined
          ? Effect.fail(refuse("no-such-record", `there is no ${recordKinds[kind].path(id)}`, "Look at `record list`"))
          : Effect.succeed(found)),
    list: <K extends RecordKindName>(kind: K) =>
      Effect.sync(() =>
        idsOf(kind).flatMap((id) => {
          const one = read(kind, id, files.get(recordKinds[kind].path(id))!)
          return Result.isSuccess(one) ? [one.success] : []
        })
      ),
    history: <K extends RecordKindName>(kind: K, id = "") =>
      Effect.sync(() =>
        (before.get(recordKinds[kind].path(id)) ?? []).flatMap((text) => {
          const one = read(kind, id, text)
          return Result.isSuccess(one) ? [one.success] : []
        })
      ),
    atRevision: <K extends RecordKindName>(kind: K, id: string, rev: number) => Effect.gen(function*() {
      const path = recordKinds[kind].path(id)
      for (const [index, snapshot] of snapshots.entries()) {
        const text = snapshot.get(path)
        if (text === undefined || (index > 0 && !commits[index - 1]?.paths.includes(path))) continue
        const record = yield* Effect.fromResult(read(kind, id, text))
        if (!("rev" in record.value.header) || record.value.header.rev !== rev) continue
        return { record, find: <P extends RecordKindName>(name: P, key: string) => {
          const found = snapshot.get(recordKinds[name].path(key))
          return found === undefined ? Effect.succeed(undefined) : Effect.fromResult(read(name, key, found))
        } }
      }
      return undefined
    }),
    decisionLog: Effect.suspend(() => {
      const text = files.get(decisionLogPath)
      return text === undefined ? Effect.succeed([]) : Effect.fromResult(readDecisionLog(text))
    }),
    measures: brought(broughtFiles.measures),
    bills: brought(broughtFiles.bills),
    notices: brought(broughtFiles.notices),
    writtenSince: (last, others) =>
      Effect.sync(() => {
        const at = commits.findLastIndex(({ paths }) => paths.includes(recordKinds[last.kind].path(last.id)))
        return commits.slice(at + 1).toReversed().flatMap(({ by, paths }) =>
          others.filter(({ id, kind }) => paths.includes(recordKinds[kind].path(id))).map((one) => ({ ...one, by })))
      }),
    write: ({ by, log = [], message, read: from, records: all = [], removes = [], ...rows }) =>
      Effect.gen(function*() {
        if (from !== undefined && from.commit !== commitNow()) {
          const paths = commits.slice(Math.max(0, parents.indexOf(from.commit))).flatMap((one) => one.paths)
          const moved = paths.filter((path) => from.kinds.some((kind) => recordKinds[kind].path("*").split("*").every((part, at) => (at === 0 ? path.startsWith(part) : path.endsWith(part)))))
          if (moved.length > 0) return yield* refuse("other-rev", `${moved.join(", ")} changed since you read`, "Read again, and make your change on what is there now")
        }
        const written = yield* Effect.forEach(all, next)
        const gone = yield* Effect.forEach(removes, isThere)
        const [fault] = log.flatMap((row) => refuseSecrets(Object.values(row).join("\n")) ?? [])
        if (fault !== undefined) return yield* fault
        parents.push(commitNow())
        for (const { path, text } of written) {
          files.set(path, text)
          before.set(path, [text, ...(before.get(path) ?? [])])
        }
        for (const path of gone) files.delete(path)
        if (log.length > 0) {
          const rows = files.get(decisionLogPath) ?? `${decisionLogColumns.join("\t")}\n`
          files.set(decisionLogPath, rows + log.map((row) => printRow(decisionLogColumns, row)).join(""))
        }
        const added = addedTo(rows)
        for (const one of added) files.set(one.path, one.with(files.get(one.path)))
        commits.push({
          message,
          by,
          paths: [...written.map(({ path }) => path), ...gone, ...(log.length > 0 ? [decisionLogPath] : []), ...added.map(({ path }) => path)]
        })
        snapshots.push(new Map(files))
        return { commit: commitNow(), records: written.map(({ id, kind, rev }) => ({ id, kind, rev })) }
      }),
    writeFrom: (make) => inTurn.withPermit(Effect.flatMap(make, (one) => (one === undefined ? Effect.succeed(undefined) : records.write(one)))),
    check: () => Effect.map(today, (day) =>
      (Object.keys(recordKinds) as ReadonlyArray<RecordKindName>).flatMap((kind) =>
        idsOf(kind).flatMap((id): ReadonlyArray<RecordProblem> => {
          const record = recordKinds[kind].path(id)
          const accepted = acceptRecord(anyKind(kind), files.get(record)!, day)
          return Result.isSuccess(accepted) ? [] : accepted.failure.map((refused) => ({ record, refused }))
        })
      )),
    settings: yield* Effect.cached(Effect.map(mstackYaml(), settingsOf)),
    mstackYaml
  })

  return Context.make(Records, records).pipe(Context.add(RecordFiles, { files, commits }))
})

export const layerRecords = (options: RecordsOptions = {}) => Layer.effectContext(make(options))
