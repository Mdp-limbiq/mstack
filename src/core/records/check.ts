import { Effect, Result } from "effect"
import { Refused } from "../schema/errors.ts"
import { checkYamlFile, readYamlFile, yamlFiles } from "../schema/machine/index.ts"
import {
  acceptRecord,
  broughtFiles,
  decisionLogPath,
  oldChangesPath,
  readDecisionLog,
  readOldChanges,
  readRecord
} from "../schema/records/index.ts"
import type { RecordKindName } from "../schema/records/index.ts"
import { Git } from "../services/platform.ts"
import type { RecordProblem, ValueOf } from "../services/records.ts"
import type { Snapshot } from "./branch.ts"
import { crossFaults } from "./cross.ts"
import { anyKind, idAt, kindNames, wrongId } from "./kinds.ts"
import { readBase, readMstackYaml } from "./product.ts"
import { today } from "./write.ts"

const said = (record: string, all: ReadonlyArray<Refused>): ReadonlyArray<RecordProblem> => all.map((refused) => ({ record, refused }))

/** What is wrong in `mstack.yaml` of that code. */
const productProblems = Effect.fnUntraced(function*(project: string, code: string | undefined) {
  const { name } = yamlFiles.mstack
  const yaml = yield* Effect.result(readMstackYaml(project, code))
  if (Result.isSuccess(yaml)) return said(name, checkYamlFile(yamlFiles.mstack, yaml.success, yield* today))
  return yaml.failure._tag === "Refused" ? said(name, [yaml.failure]) : yield* yaml.failure
})

const rowsProblems = (record: string, text: string | undefined, read: (text: string) => Result.Result<unknown, Refused>) => {
  const found = text === undefined ? undefined : read(text)
  return found !== undefined && Result.isFailure(found) ? said(record, [found.failure]) : []
}

/** Every record by itself and beside the others, and the rules over the code: the base, or the commit or tree that is given. */
export const checkAll = Effect.fnUntraced(function*(project: string, now: Snapshot, code?: string) {
  const day = yield* today
  const git = yield* Git
  const inCode = yield* Effect.cached(readFilesOf(project, code).pipe(Effect.provideService(Git, git)))
  const ones = kindNames.flatMap((kind) =>
    [...now.paths].flatMap((path) => {
      const id = idAt(kind, path)
      return id === undefined ? [] : [{ kind, id, path }]
    })
  ).sort((a, b) => (a.path < b.path ? -1 : 1))
  const texts = yield* now.texts([...ones.map(({ path }) => path), decisionLogPath, oldChangesPath, ...Object.values(broughtFiles).map(({ path }) => path)])

  const each = yield* Effect.forEach(ones, Effect.fnUntraced(function*({ id, kind, path }) {
    const text = texts.get(path)!
    const accepted = acceptRecord(anyKind(kind), text, day)
    const alone = Result.isFailure(accepted) ? said(path, accepted.failure) : []
    if (alone.some(({ refused }) => refused.rule === "no-key" || refused.rule === "secret")) return alone
    const wrong = wrongId(kind, id)
    if (wrong !== undefined) {
      return said(path, [new Refused({ rule: "record-schema", says: `its name is wrong: ${wrong}`, satisfy: "Give the file the id of its kind" })])
    }
    const read = readRecord(anyKind(kind), text)
    if (Result.isFailure(read)) return alone
    const beside = yield* crossFaults({ after: now, inCode }, kind, id, read.success as unknown as ValueOf<RecordKindName>).pipe(
      // The code could not be read, and `mstack.yaml` has the problem
      Effect.catchTag("Refused", () => Effect.succeed([]))
    )
    return [...alone, ...said(path, beside)]
  }))
  return [
    ...each.flat(),
    ...rowsProblems(decisionLogPath, texts.get(decisionLogPath), readDecisionLog),
    ...rowsProblems(oldChangesPath, texts.get(oldChangesPath), readOldChanges),
    ...Object.values(broughtFiles).flatMap(({ path, read }) => rowsProblems(path, texts.get(path), read)),
    ...(yield* productProblems(project, code))
  ]
})

/** The files of a commit or a tree, or of the base. */
export const readFilesOf = Effect.fnUntraced(function*(project: string, code?: string) {
  return new Set(yield* (yield* Git).listFiles(project, code ?? (yield* readBase(project)).commit)) as ReadonlySet<string>
})
