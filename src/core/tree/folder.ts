import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { Files, Git } from "../services/platform.ts"

// What a folder has against a tree, asked with the repository and the settings of the project and with an index of its own.
// So it says the truth of a folder where a program of a role has written: git never reads what that folder has in `.git`.

export interface Where {
  readonly git: Git["Service"]
  readonly files: Files["Service"]
  /** The project's folder. */
  readonly project: string
}

export const whereNow = Effect.gen(function*() {
  const { path } = yield* (yield* Place).project
  return { git: yield* Git, files: yield* Files, project: path } satisfies Where
})

const parts = (text: string) => text.split("\0").filter((one) => one !== "")

const looking = <A, E>(
  { files, git, project }: Where,
  folder: string,
  tree: string,
  ask: (run: (args: ReadonlyArray<string>) => ReturnType<Git["Service"]["run"]>) => Effect.Effect<A, E>
) => {
  // Not in a temporary folder of the system: every role can write there
  const index = join(project, ".mstack", "state", `index-${randomUUID()}`)
  const run = (args: ReadonlyArray<string>) => git.run(project, args, { env: { GIT_INDEX_FILE: index, GIT_WORK_TREE: folder } })
  return files.makeFolder(join(project, ".mstack", "state")).pipe(
    Effect.andThen(run(["read-tree", tree])),
    Effect.andThen(ask(run)),
    Effect.ensuring(Effect.ignore(Effect.all([files.remove(index), files.remove(`${index}.lock`)])))
  )
}

/** The files of the tree that are not the same in the folder, or not there. A new file is not one. */
export const differences = (where: Where, folder: string, tree: string) =>
  looking(where, folder, tree, (run) =>
    Effect.map(run(["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all"]), parts))

/** What is in the folder and not in the tree, also what git ignores. A folder that is all new is one, and ends in `/`. */
export const additions = (where: Where, folder: string, tree: string) =>
  looking(where, folder, tree, (run) => Effect.map(run(["ls-files", "--others", "--directory", "-z"]), parts))
