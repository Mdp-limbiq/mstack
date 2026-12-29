import { Effect } from "effect"
import { noChecks } from "../records/new-project/product-file.ts"
import type { Commit } from "../schema/ids.ts"
import type { Git } from "../services/platform.ts"
import type { Records, RecordsError } from "../services/records.ts"
import type { CheckYaml } from "../services/tree.ts"
import { filesOf } from "../stages/facts/paths.ts"

/** Only the first checks may judge their own change. A batch must qualify both as a whole and member by member. */
export const checksFor = Effect.fnUntraced(function*(
  { git, project, records }: { git: Git["Service"]; project: string; records: Records["Service"] },
  commit: Commit,
  { own, members = [] }: { own?: boolean; members?: ReadonlyArray<Commit> } = {}
): Effect.fn.Return<CheckYaml, RecordsError> {
  const yaml = yield* records.mstackYaml()
  const base = { source: "base", yaml } as const
  if (!own && yaml.checks.full !== noChecks) return base

  const first = Effect.fnUntraced(function*(at: Commit) {
    const paths = filesOf(yield* git.changedFiles(project, `refs/heads/${yaml.base}`, at))
    if (paths.length !== 1 || paths[0] !== "mstack.yaml") return undefined
    const candidate = yield* records.mstackYaml(at).pipe(Effect.catchTag("Refused", () => Effect.undefined))
    return candidate?.checks.full === noChecks ? undefined : candidate
  })
  const candidate = own ? yield* records.mstackYaml(commit) : yield* first(commit)
  if (candidate === undefined) return base
  for (const member of members) if ((yield* first(member)) === undefined) return base

  // Danger paths, settings and where to merge still belong to the base.
  const { prepare: _, prepare_inputs: __, ...rest } = yaml
  const { checks, prepare, prepare_inputs } = candidate
  return {
    source: own ? "own" : "first",
    yaml: { ...rest, checks, ...(prepare === undefined ? {} : { prepare }), ...(prepare_inputs === undefined ? {} : { prepare_inputs }) }
  }
})
