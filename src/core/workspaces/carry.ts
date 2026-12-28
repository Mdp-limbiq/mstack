import { Effect } from "effect"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { Unavailable } from "../schema/errors.ts"
import { Commit } from "../schema/ids.ts"
import { Files, Git } from "../services/platform.ts"
import type { WorkspaceState } from "../services/workspaces.ts"
import { gitInside, ownFolder } from "./inside.ts"

// What is in a workspace, and how it gets to the project's repository: as a file of git, written inside the sandbox.

export const lines = (text: string) => text.split("\n").filter((line) => line !== "")

export const look = Effect.fnUntraced(function*(folder: string) {
  const head = Commit.make((yield* gitInside(folder, ["rev-parse", "--verify", "HEAD^{commit}"])).trim())
  const status = yield* gitInside(folder, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"])
  const uncommitted = status.split("\0").filter((line) => line !== "").map((line) => line.slice(3))
  return { folder, head, uncommitted } satisfies WorkspaceState
})

/** The repositories that a role made inside its folder. Git gives them with a `/` at the end, and never what is in them. */
export const reposIn = ({ uncommitted }: Pick<WorkspaceState, "uncommitted">): ReadonlyArray<string> => uncommitted.filter((path) => path.endsWith("/"))

const prepareOwn = Effect.fnUntraced(function*(folder: string) {
  const files = yield* Files
  const own = ownFolder(folder)
  yield* files.makeFolder(own)
  return own
})

/**
 * The commit as it is, or one more over it with what was not committed, except the repositories inside it: git keeps nothing
 * of them, and refuses the rest with one that has no commit. The index and the branch of the role stay as they are.
 */
export const snapshot = Effect.fnUntraced(function*({ folder, head, uncommitted }: WorkspaceState) {
  if (uncommitted.length === 0) return head
  const files = yield* Files
  const without = reposIn({ uncommitted }).map((path) => `:(exclude,top,literal)${path.slice(0, -1)}`)
  const index = join(yield* prepareOwn(folder), `index-${randomUUID()}`)
  return yield* Effect.gen(function*() {
    const env = { GIT_INDEX_FILE: index }
    yield* gitInside(folder, ["read-tree", head], env)
    yield* gitInside(folder, ["add", "--all", "--", ".", ...without], env)
    const tree = (yield* gitInside(folder, ["write-tree"], env)).trim()
    return Commit.make((yield* gitInside(folder, ["commit-tree", tree, "-p", head, "-m", "What was not committed, saved by mstack"])).trim())
  }).pipe(Effect.ensuring(Effect.ignore(files.remove(index))))
})

/** The object of a commit in the project, or undefined when it does not have it. */
export const known = (project: string, commit: string) =>
  Effect.flatMap(Git, (git) => git.resolve(project, `${commit}^{commit}`))

/** Puts a commit of a workspace in a ref of the project. */
export const carry = Effect.fnUntraced(function*(project: string, folder: string, commit: Commit, to: string) {
  const git = yield* Git
  const files = yield* Files
  if ((yield* known(project, commit)) !== undefined) {
    yield* git.run(project, ["update-ref", to, commit])
    return commit
  }
  const bundle = join(yield* prepareOwn(folder), `${randomUUID()}.bundle`)
  const ref = `refs/mstack/carried/${randomUUID()}`
  yield* Effect.gen(function*() {
    // The role could have moved these, so only the ones that the project has count as sent
    const remote = lines(yield* gitInside(folder, ["for-each-ref", "--format=%(objectname)", "refs/remotes"]))
    const sent = yield* Effect.filter([...new Set(remote)], (one) => Effect.map(known(project, one), (it) => it !== undefined))
    yield* gitInside(folder, ["update-ref", ref, commit])
    yield* gitInside(folder, ["bundle", "create", "--quiet", bundle, ref, ...sent.map((one) => `^${one}`)])
    yield* git.fetch(project, bundle, [`+${ref}:${to}`])
  }).pipe(
    Effect.ensuring(Effect.ignore(gitInside(folder, ["update-ref", "-d", ref]))),
    Effect.ensuring(Effect.ignore(files.remove(bundle)))
  )
  const arrived = yield* git.resolve(project, to)
  return arrived === commit ? commit : yield* new Unavailable({ needs: `${commit} of ${folder}`, says: "another commit arrived in its place. Try again" })
})
