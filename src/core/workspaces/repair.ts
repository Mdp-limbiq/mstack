import { Effect } from "effect"
import { join } from "node:path"
import type { Address } from "../schema/address.ts"
import type { ChangeRow } from "../schema/tables/index.ts"
import { Files } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { cloneAt } from "./clone.ts"
import { branchOf, makingPrefix, workspacesIn } from "./names.ts"
import { lastWork, restoreGit } from "./restore.ts"

const locks = ["index.lock", "HEAD.lock", "config.lock"]

/** Only in a clone: `.git` can also be a link that a role made, to somewhere else. */
const unlock = Effect.fnUntraced(function*(folder: string) {
  const files = yield* Files
  if ((yield* files.info(join(folder, ".git")))?.kind !== "folder") return
  yield* Effect.forEach(locks, (name) => files.remove(join(folder, ".git", name)), { discard: true })
})

const remake = Effect.fnUntraced(function*(project: string, change: ChangeRow, folderOf: (address: Address) => string) {
  const folder = folderOf(change.writer)
  if ((yield* (yield* Files).info(folder)) !== undefined) return yield* restoreGit(project, folder)
  yield* cloneAt(project, folder, { commit: (yield* lastWork(project, change)) ?? change.opened_base, branch: branchOf(change.name) })
})

/**
 * After a cut, when nothing that a role left is running: a lock of git has nobody any more, what was half made goes, and
 * an open change gets a folder again if it has none.
 */
export const repair = Effect.fnUntraced(function*(project: string, folderOf: (address: Address) => string) {
  const files = yield* Files
  const all = workspacesIn(project)
  if ((yield* files.info(all)) !== undefined) {
    for (const name of yield* files.list(all)) {
      const folder = join(all, name)
      if (name.startsWith(makingPrefix)) yield* files.remove(folder)
      else yield* Effect.forEach([folder, join(folder, "base"), join(folder, "branch")], unlock, { discard: true })
    }
  }
  const open = yield* (yield* Store).rows("change", { state: "open" }, { order: ["name"] })
  yield* Effect.forEach(open, (change) => remake(project, change, folderOf), { discard: true })
})
