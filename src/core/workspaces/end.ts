import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { basename, dirname, join } from "node:path"
import { Refused, Unavailable } from "../schema/errors.ts"
import { Files, Git } from "../services/platform.ts"
import { known, lines, look, reposIn, snapshot } from "./carry.ts"
import { gitInside } from "./inside.ts"
import { isOfReview, makingPrefix, saveRef, workspacesIn } from "./names.ts"

const notSaved = (folder: string, says: string) =>
  new Refused({ rule: "not-saved", says: `${folder} ${says}`, satisfy: "Save it first. A workspace is never taken away with work that is nowhere else" })

/** A ref of the project reaches it, so git keeps it. */
const isKept = Effect.fnUntraced(function*(project: string, commit: string) {
  if ((yield* known(project, commit)) === undefined) return false
  return (yield* (yield* Git).run(project, ["for-each-ref", "--count=1", `--contains=${commit}`, "--format=%(refname)"])).trim() !== ""
})

/** Whether the last save of this folder has what is there now, and not only the same commit. */
const isSaved = Effect.fnUntraced(function*(project: string, folder: string, tree: string) {
  const git = yield* Git
  for (const under of ["saves", "abandoned"] as const) {
    const save = yield* git.resolve(project, `${saveRef(basename(folder), under)}^{commit}`)
    if (save !== undefined && (yield* git.treeOf(project, save)) === tree) return true
  }
  return false
})

/** The ones that the role put in the index: git keeps only the name of their commit. */
const linkedIn = Effect.fnUntraced(function*(folder: string, tree: string) {
  const all = lines((yield* gitInside(folder, ["ls-tree", "-r", "-z", tree])).replaceAll("\0", "\n"))
  return all.filter((line) => line.startsWith("160000 "))
})

const refuseUnsaved = Effect.fnUntraced(function*(project: string, folder: string) {
  const files = yield* Files
  if ((yield* files.info(join(folder, ".git"))) === undefined) {
    if ((yield* files.list(folder)).length === 0) return
    return yield* notSaved(folder, "has files and no git, so nothing says whether they were saved")
  }
  const state = yield* look(folder)
  // Any branch of the role counts, and what it put away with `stash`
  const heads = lines(yield* gitInside(folder, ["for-each-ref", "--format=%(objectname)", "refs/heads", "refs/stash"]))
  for (const commit of new Set([state.head, ...heads])) {
    if (!(yield* isKept(project, commit))) return yield* notSaved(folder, `has the commit ${commit}, that the project does not have`)
  }
  if (state.uncommitted.length === 0) return
  const inside = (path: string) => notSaved(folder, `has a repository of its own in ${path}, and no save has what is in it`)
  const [own] = reposIn(state)
  if (own !== undefined) return yield* inside(own)
  const tree = (yield* gitInside(folder, ["rev-parse", `${yield* snapshot(state)}^{tree}`])).trim()
  const before = yield* linkedIn(folder, state.head)
  const [repo] = (yield* linkedIn(folder, tree)).filter((line) => !before.includes(line))
  if (repo !== undefined) return yield* inside(repo.split("\t")[1]!)
  if (!(yield* isSaved(project, folder, tree))) return yield* notSaved(folder, `has files with no commit: ${state.uncommitted.join(", ")}`)
})

export const remove = Effect.fnUntraced(function*(project: string, folder: string) {
  const files = yield* Files
  if (dirname(folder) !== workspacesIn(project)) return yield* new Unavailable({ needs: folder, says: "it is not a workspace of this project" })
  if ((yield* files.info(folder)) === undefined) return
  if (!isOfReview(basename(folder))) yield* refuseUnsaved(project, folder)
  // Under the name of one that is not finished: who is killed in the middle would leave files with no git, that nobody can take away
  const leaving = join(dirname(folder), `${makingPrefix}${basename(folder)}-${randomUUID().slice(0, 8)}`)
  yield* files.rename(folder, leaving)
  yield* files.remove(leaving)
})
