import { Clock, Effect, Result } from "effect"
import { join } from "node:path"
import type { Place } from "../../core/program/place.ts"
import { canonical } from "../../core/schema/hash.ts"
import type { Sha256 } from "../../core/schema/ids.ts"
import { Files, Git } from "../../core/services/platform.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { holdPrepared, preparedHash, preparedLease, preparedName, preparedState, preparing } from "../../core/tree/prepared.ts"
import { baseNow } from "../../core/tree/publish.ts"
import { toolVersions } from "../../core/tree/tree.ts"
import { namesIn } from "./old.ts"
import type { Ages, Old } from "./old.ts"

/** The contents never change. Looking at the folder's own date avoids walking every installed package. */
export const oldPrepared = Effect.fnUntraced(function*(project: string, { isPreparedOld }: Ages) {
  const files = yield* Files
  const store = yield* Store
  const records = yield* Records
  const where = { project, files, git: yield* Git }
  const folder = join(project, ".mstack", "prepared")
  const hashes = new Map<string, Sha256>()

  /** Look up the live refs again at take time. Only the hash of immutable inputs can be reused. */
  const needed = Effect.fnUntraced(function*(hash: string) {
    const yaml = yield* records.mstackYaml()
    if (yaml.prepare === undefined) return false
    const versions = yield* toolVersions
    const hashOf = preparedHash(where, yaml, versions)
    const trees = new Set<string>([yield* baseNow(where, yaml.base)])
    for (const { name, opened_base } of yield* store.rows("change", { state: { in: ["opening", "open"] } })) {
      trees.add(opened_base)
      const last = yield* store.row("submission", { change: name }, { order: ["-number"] })
      if (last !== undefined) trees.add(last.tree)
    }
    for (const batch of yield* store.rows("batch", { state: { in: ["building", "checking", "publishing", "one_by_one"] } })) {
      trees.add(batch.base_commit)
      if (batch.tip_tree !== null) trees.add(batch.tip_tree)
    }
    for (const tree of trees) {
      const key = canonical([tree, yaml.prepare, yaml.prepare_inputs, versions])
      const known = hashes.get(key) ?? (yield* hashOf(tree))
      hashes.set(key, known)
      if (known === hash) return true
    }
    return false
  })

  const found: Array<Old<Files | Place>> = []
  for (const name of yield* namesIn(folder)) {
    const [, hash, owner] = preparedName.exec(name) ?? []
    if (!hash) continue
    const path = join(folder, name)
    const loose = Effect.fnUntraced(function*(held: boolean) {
      if ((yield* files.info(folder))?.kind !== "folder") return false
      const info = yield* files.info(path)
      if (info?.kind !== "folder" || !isPreparedOld(Date.parse(info.modifiedAt))) return false
      if (!held) {
        const lease = yield* store.row("lease", { name: preparedLease(path) })
        if (lease !== undefined && Date.parse(lease.expires_at) > (yield* Clock.currentTimeMillis)) return false
      }
      if (owner === undefined) {
        if (yield* needed(hash)) return false
      } else {
        const state = yield* preparedState(store, owner)
        if (state !== undefined && state !== "merged" && state !== "abandoned" && state !== "failed" && state !== "joined") return false
        // An older project may still have the base's only copy under the name that folderOf will promote.
        if (state === "merged" && (yield* files.info(join(folder, hash)))?.kind !== "folder" && (yield* needed(hash))) return false
        // An abandon can still be rolled back, and a lost store can have an open record.
        if (!owner.startsWith("batch.") && (yield* records.find("change", owner))?.value.header.outcome === "open") return false
      }
      return !(yield* preparing(store))
    })
    const check = yield* Effect.result(loose(false))
    const what = "prepared copy"
    if (Result.isFailure(check)) {
      found.push({ what, path, why_left: check.failure.message, take: Effect.succeed(false) })
      continue
    }
    if (!check.success) continue
    const take = Effect.scoped(Effect.gen(function*() {
      yield* holdPrepared(store, path)
      if (!(yield* loose(true))) return false
      yield* files.remove(path)
      return true
    })).pipe(Effect.catchTag("LeaseTaken", () => Effect.succeed(false)))
    found.push({ what, path, take })
  }
  return found
})
