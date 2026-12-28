import { Effect } from "effect"
import type { Address } from "../schema/address.ts"
import type { ChangeName, Commit } from "../schema/ids.ts"
import { Files, Git } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { Tree } from "../services/tree.ts"
import { carry, look, snapshot } from "./carry.ts"
import { cloneAt } from "./clone.ts"
import { askInside, gitInside } from "./inside.ts"
import { beforeName, branchOf, saveRef } from "./names.ts"
import { restoreGit } from "./restore.ts"

// The folder of a role that has no change of its own: a CTO, the documenter, an architect.

/** The change that an address writes in its own folder. */
export const ownChange = Effect.fnUntraced(function*(address: Address) {
  return yield* (yield* Store).row("change", { writer: address, state: { in: ["opening", "open"] } })
})

const isInBase = Effect.fnUntraced(function*(project: string, commit: Commit, base: Commit) {
  const git = yield* Git
  return (yield* git.resolve(project, `${commit}^{commit}`)) !== undefined && (yield* git.isAncestor(project, commit, base))
})

/** Before the folder leaves a commit that only it has. */
const keepWhatIsThere = Effect.fnUntraced(function*(project: string, folder: string, name: string, base: Commit) {
  const state = yield* look(folder)
  if (!(yield* isInBase(project, state.head, base))) yield* carry(project, folder, yield* snapshot(state), saveRef(name, "saves"))
  return state.head
})

/** Leaves the folder at the base of now. What the role left there is saved, and what git would write over stays as it is. */
export const atBase = Effect.fnUntraced(function*(project: string, folder: string, { name, address }: { readonly name: string; readonly address: Address }) {
  const files = yield* Files
  const base = yield* (yield* Tree).base
  if ((yield* files.info(folder)) === undefined) return yield* cloneAt(project, folder, { commit: base })
  yield* restoreGit(project, folder)
  if ((yield* ownChange(address)) !== undefined) return folder
  if ((yield* keepWhatIsThere(project, folder, name, base)) === base) return folder
  yield* gitInside(folder, ["fetch", "--quiet", "--no-tags", "origin", base])
  // With no force: it ends with another code when a file that was not committed is in the way
  yield* askInside(folder, ["checkout", "--quiet", "--detach", base, "--"])
  return folder
})

/**
 * What is there is of before, and goes to a ref. The folder stays at the commit that has all of it, so a cut in the middle
 * finds it again, and the next save is made over this one.
 */
const setAside = Effect.fnUntraced(function*(project: string, folder: string, from: Commit, to: string) {
  const state = yield* look(folder)
  if (state.uncommitted.length === 0 && (yield* isInBase(project, state.head, from))) return
  const kept = yield* carry(project, folder, yield* snapshot(state), to)
  yield* gitInside(folder, ["checkout", "--quiet", "--force", "--detach", kept, "--"])
})

/** The save of the work of before would be taken for the one of the new change. */
const renameSave = Effect.fnUntraced(function*(project: string, name: string, from: Commit, to: string) {
  const git = yield* Git
  const ref = saveRef(name, "saves")
  const save = yield* git.resolve(project, `${ref}^{commit}`)
  if (save === undefined) return
  if (!(yield* git.isAncestor(project, save, from))) yield* git.run(project, ["update-ref", to, save])
  yield* git.updateRef(project, ref, null, save)
})

/**
 * The branch of a change in that folder, with new code and nothing of before. One that is there is left as it is: this
 * made it before a cut, or the role made it itself.
 */
export const branchInFolder = Effect.fnUntraced(function*(
  project: string,
  folder: string,
  { change, from, name }: { readonly change: ChangeName; readonly from: Commit; readonly name: string }
) {
  const branch = branchOf(change)
  const there = yield* askInside(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])
  if (there.exitCode === 0 && (yield* askInside(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() === branch) return folder
  const before = saveRef(beforeName(name, change), "saves")
  yield* setAside(project, folder, from, before)
  yield* renameSave(project, name, from, `${before}.earlier`)
  if (there.exitCode === 0) {
    yield* gitInside(folder, ["checkout", "--quiet", branch, "--"])
    return folder
  }
  yield* gitInside(folder, ["fetch", "--quiet", "--no-tags", "origin", from])
  yield* gitInside(folder, ["checkout", "--quiet", "--no-track", "-b", branch, from, "--"])
  return folder
})
