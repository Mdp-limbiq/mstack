import { Effect, Layer } from "effect"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import type { Address } from "../schema/address.ts"
import { Files, Git, Processes } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { Checks, Tree } from "../services/tree.ts"
import { Workspaces } from "../services/workspaces.ts"
import { carry, look, snapshot } from "./carry.ts"
import { cloneAt } from "./clone.ts"
import { remove } from "./end.ts"
import { branchOf, changeRef, nameOf, saveRef, workspacesIn } from "./names.ts"
import { atBase, branchInFolder } from "./of-role.ts"
import { repair } from "./repair.ts"
import { restoreGit } from "./restore.ts"

type Needs = Store | Tree | Checks | Git | Files | Processes | Place

const make = Effect.gen(function*() {
  // With the sandbox of dsh in it when there is one: whoever builds this layer inside dsh has it
  const context = yield* Effect.context<Needs>()
  const { path: project } = yield* (yield* Place).project
  const all = workspacesIn(project)
  const folderOf = (address: Address) => join(all, nameOf(address))
  const roleFolder = (address: Address) => atBase(project, folderOf(address), { name: nameOf(address), address })

  return Workspaces.of({
    folderOf,
    make: (change, from) => cloneAt(project, join(all, change), { commit: from, branch: branchOf(change) }).pipe(Effect.provide(context)),
    branchIn: (address, change, from) =>
      Effect.flatMap(roleFolder(address), (folder) => branchInFolder(project, folder, { change, from, name: nameOf(address) })).pipe(Effect.provide(context)),
    makeForReview: (address, { base, branch }) =>
      Effect.gen(function*() {
        const folder = folderOf(address)
        yield* (yield* Files).remove(folder)
        yield* cloneAt(project, join(folder, "base"), { commit: base })
        yield* cloneAt(project, join(folder, "branch"), { commit: branch })
        return folder
      }).pipe(Effect.provide(context)),
    bringUpToDate: (address) => roleFolder(address).pipe(Effect.provide(context)),
    look: (folder) => look(folder).pipe(Effect.provide(context)),
    take: (change, folder) =>
      Effect.flatMap(look(folder), ({ head }) => carry(project, folder, head, changeRef(change))).pipe(Effect.provide(context)),
    save: (name, folder, under = "saves") =>
      Effect.gen(function*() {
        yield* restoreGit(project, folder)
        return yield* carry(project, folder, yield* snapshot(yield* look(folder)), saveRef(name, under))
      }).pipe(Effect.provide(context)),
    remove: (folder) => remove(project, folder).pipe(Effect.provide(context)),
    repair: repair(project, folderOf).pipe(Effect.provide(context))
  })
})

/** The clones where the roles work. */
export const layerWorkspaces = Layer.effect(Workspaces, make)
