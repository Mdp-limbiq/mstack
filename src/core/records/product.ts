import { Effect, Result } from "effect"
import { decodeWith, parseYaml } from "../schema/codec.ts"
import { withoutLooseSettings } from "../schema/settings.ts"
import { Refused } from "../schema/errors.ts"
import { Commit } from "../schema/ids.ts"
import { yamlFiles } from "../schema/machine/index.ts"
import { Git } from "../services/platform.ts"
import { defaults } from "../settings.ts"

// What the records need of the product: `mstack.yaml` and the commit of its base.

const wrong = (says: string, satisfy: string) => new Refused({ rule: "mstack-yaml", says, satisfy })

const readAt = Effect.fnUntraced(function*(project: string, commit: string, ignored?: Set<string>) {
  const text = yield* (yield* Git).readFile(project, commit, yamlFiles.mstack.name)
  if (text === undefined) return yield* wrong(`there is no mstack.yaml in ${commit}`, "`mstack init` writes it")
  const file = Result.flatMap(parseYaml(text), (raw) => {
    const decode = decodeWith(yamlFiles.mstack.schema, "file-schema")
    const read = decode(raw)
    return ignored !== undefined && Result.isFailure(read) ? decode(withoutLooseSettings(raw, ignored, defaults)) : read
  })
  return yield* Effect.fromResult(Result.mapError(file, ({ satisfy, says }) => wrong(`mstack.yaml: ${says}`, satisfy)))
})

/** The base is the branch that `mstack.yaml` names. The project's folder has it checked out, and that is where it is read first. */
export const readBase = Effect.fnUntraced(function*(project: string) {
  const git = yield* Git
  const ignored = new Set<string>()
  const here = yield* readAt(project, "HEAD", ignored)
  const commit = yield* git.resolve(project, `refs/heads/${here.base}`)
  if (commit === undefined) {
    return yield* wrong(`mstack.yaml says that the base is ${here.base}, and there is no such branch`, "Correct `base`")
  }
  const same = commit === (yield* git.resolve(project, "HEAD"))
  const yaml = same ? here : yield* readAt(project, commit, ignored)
  return { commit: Commit.make(commit), yaml, ignored: [...ignored] }
})

export const readMstackYaml = (project: string, commit?: string) =>
  commit === undefined ? Effect.map(readBase(project), ({ yaml }) => yaml) : readAt(project, commit)
