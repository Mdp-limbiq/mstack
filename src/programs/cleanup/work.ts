import { Effect, Schema } from "effect"
import { join } from "node:path"
import { ChangeName } from "../../core/schema/ids.ts"
import { Files, Git } from "../../core/services/platform.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { Workspaces } from "../../core/services/workspaces.ts"
import { isOfReview, makingPrefix, workspacesIn } from "../../core/workspaces/names.ts"
import { namesIn } from "./old.ts"
import type { Ages, Needs, Old } from "./old.ts"

// What has the work of a role: the refs where it was saved, and the folders where it was done.

/** A folder or a ref may have any name, and the store takes only the ones that a change can have. */
const isName = Schema.is(ChangeName)

/** By the store or by its record: with a store that was lost, only the second one says it. */
const isOpen = Effect.fnUntraced(function*(name: string) {
  if (!isName(name)) return false
  if ((yield* (yield* Store).row("change", { name, state: { in: ["opening", "open"] } })) !== undefined) return true
  return (yield* (yield* Records).find("change", name))?.value.header.outcome === "open"
})

const endOf = Effect.fnUntraced(function*(name: string) {
  const row = isName(name) ? yield* (yield* Store).row("change", { name }) : undefined
  return row?.ended_at == null ? 0 : Date.parse(row.ended_at)
})

const ofWork = /^refs\/mstack\/(changes|saves|abandoned)\/(.+)$/
/** `.earlier` is of the same folder and change: `src/core/workspaces/of-role.ts` makes it. */
const ofBefore = /^(.+)\.before-(.+?)(?:\.earlier)?$/

/** The change that a ref is of. Undefined for the folder of a role that has none. */
const changeIn = (name: string) => ofBefore.exec(name)?.[2] ?? (name.startsWith("_") ? undefined : name)

export const oldRefs = Effect.fnUntraced(function*(project: string, { isOld }: Ages) {
  const git = yield* Git
  const files = yield* Files
  const isUsed = Effect.fnUntraced(function*(name: string) {
    const change = changeIn(name)
    // A folder that lost its git is made again from its last save
    return change === undefined ? (yield* files.info(join(workspacesIn(project), name))) !== undefined : yield* isOpen(change)
  })
  const found: Array<Old<Needs>> = []
  for (const { at, commit, ref } of yield* git.refs(project, "refs/mstack/")) {
    const [, under, name] = ofWork.exec(ref) ?? []
    if (under === undefined || name === undefined || !isOld(Date.parse(at))) continue
    // Its commit may be much older than the day when the change ended
    if (!isOld(yield* endOf(changeIn(name) ?? name)) || (under !== "abandoned" && (yield* isUsed(name)))) continue
    const take = Effect.gen(function*() {
      if (under !== "abandoned" && (yield* isUsed(name))) return false
      // Only from the commit that was old: a save that came meanwhile stays
      return yield* git.updateRef(project, ref, null, commit)
    })
    found.push({ what: "saved ref", path: ref, take })
  }
  return found
})

const ofCheck = /^check-[0-9a-f]{8}$/
const ofReviewer = /\.review$/

/** What it has and is not in the project goes there first. What cannot go is of a person to look at, and the folder stays. */
const closeWorkspace = Effect.fnUntraced(function*(name: string, folder: string) {
  const workspaces = yield* Workspaces
  if (!isOfReview(name) && (yield* namesIn(folder)).length > 0) yield* workspaces.save(name, folder)
  yield* workspaces.remove(folder)
})

export const oldWorkspaces = Effect.fnUntraced(function*(project: string, { isLeft, isOld }: Ages) {
  const files = yield* Files
  const store = yield* Store
  const workspaces = yield* Workspaces
  const all = workspacesIn(project)

  const isUsed = Effect.fnUntraced(function*(name: string, folder: string) {
    if ((yield* store.row("session", { workspace: folder, state: { not: "ended" } })) !== undefined) return true
    if (name.startsWith("_")) {
      const open = yield* store.rows("change", { state: { in: ["opening", "open"] } })
      return open.some(({ writer }) => workspaces.folderOf(writer) === folder)
    }
    const change = name.replace(ofReviewer, "")
    if (isName(change) && (yield* store.row("serve", { change, state: { in: ["wanted", "starting", "ready", "stopping"] } })) !== undefined) return true
    return yield* isOpen(change)
  })
  const lastUse = Effect.fnUntraced(function*(name: string, folder: string, modifiedAt: string) {
    const sessions = yield* store.rows("session", { workspace: folder })
    const ended = yield* endOf(name.replace(ofReviewer, ""))
    return Math.max(Date.parse(modifiedAt), ended, ...sessions.map(({ last_seen_at }) => last_seen_at === null ? 0 : Date.parse(last_seen_at)))
  })

  const takeHalfway = Effect.fnUntraced(function*(folder: string) {
    const info = yield* files.info(folder)
    if (info === undefined || !isLeft(Date.parse(info.modifiedAt))) return false
    yield* files.remove(folder)
    return true
  })

  const found: Array<Old<Needs>> = []
  for (const name of yield* namesIn(all)) {
    const folder = join(all, name)
    const info = yield* files.info(folder)
    // The one of a run of the checks has a lock, and the next run takes away the ones that nobody holds
    if (info?.kind !== "folder" || ofCheck.test(name)) continue
    if (name.startsWith(makingPrefix)) {
      if (isLeft(Date.parse(info.modifiedAt))) found.push({ what: "left halfway", path: folder, take: takeHalfway(folder) })
      continue
    }
    if (!isOld(yield* lastUse(name, folder, info.modifiedAt)) || (yield* isUsed(name, folder))) continue
    const take = Effect.gen(function*() {
      if (yield* isUsed(name, folder)) return false
      yield* closeWorkspace(name, folder)
      return true
    })
    found.push({ what: "workspace", path: folder, take })
  }
  return found
})
