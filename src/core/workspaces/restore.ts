import { Effect } from "effect"
import { basename, join } from "node:path"
import { Commit } from "../schema/ids.ts"
import type { ChangeRow } from "../schema/tables/index.ts"
import { Files, Git } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { Tree } from "../services/tree.ts"
import { giveGit } from "./clone.ts"
import { branchOf, changeRef, nameOf, saveRef } from "./names.ts"

/** The last one of two: the one that has the other in it, or else the one that was made after. In doubt, what was handed over. */
const newest = Effect.fnUntraced(function*(project: string, save: string, handed: string) {
  const git = yield* Git
  if (yield* git.isAncestor(project, save, handed)) return handed
  if (yield* git.isAncestor(project, handed, save)) return save
  const [saved, given] = [yield* git.commit(project, save), yield* git.commit(project, handed)]
  return saved.at > given.at ? save : handed
})

/** The last work of a change that the project has, with no look at its folder. Undefined when there is none. */
export const lastWork = Effect.fnUntraced(function*(project: string, { name, opened_base, writer }: ChangeRow) {
  const git = yield* Git
  const there = (ref: string) => git.resolve(project, `${ref}^{commit}`)
  const [save, handed] = [yield* there(saveRef(nameOf(writer), "saves")), yield* there(changeRef(name))]
  // The save of a role's own folder may be older than its change
  const own = save !== undefined && (yield* git.isAncestor(project, opened_base, save)) ? save : undefined
  const last = own === undefined || handed === undefined ? own ?? handed : yield* newest(project, own, handed)
  return last === undefined ? undefined : Commit.make(last)
})

const commitOf = Effect.fnUntraced(function*(project: string, name: string) {
  const save = yield* (yield* Git).resolve(project, `${saveRef(name, "saves")}^{commit}`)
  return save === undefined ? yield* (yield* Tree).base : Commit.make(save)
})

/** A role can take away the `.git` of its own folder. It gets another one, at its last work, and its files are saved over it. */
export const restoreGit = Effect.fnUntraced(function*(project: string, folder: string) {
  const files = yield* Files
  if ((yield* files.info(folder))?.kind !== "folder" || (yield* files.info(join(folder, ".git"))) !== undefined) return
  const name = basename(folder)
  const live = yield* (yield* Store).rows("change", { state: { in: ["opening", "open"] } })
  const change = live.find(({ writer }) => nameOf(writer) === name)
  yield* giveGit(project, folder, change === undefined
    ? { commit: yield* commitOf(project, name) }
    : { commit: (yield* lastWork(project, change)) ?? change.opened_base, branch: branchOf(change.name) })
})
