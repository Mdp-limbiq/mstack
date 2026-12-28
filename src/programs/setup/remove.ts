import { Effect } from "effect"
import { join } from "node:path"
import { Place } from "../../core/program/place.ts"
import { Files, Platform } from "../../core/services/platform.ts"
import { removeIfEmpty } from "./folders.ts"
import { removeHooks, tools } from "./hooks.ts"
import { keyFolders, row, texts, toolsPath, whichProjects } from "./look.ts"
import type { Row } from "./look.ts"
import { readReceipt, receiptPath } from "./receipt.ts"
import type { Receipt } from "./receipt.ts"
import { releasesFolder } from "./releases.ts"
import { letEnd, removeService, serviceName } from "./services.ts"

/** Also one without its file, that somebody deleted: launchd still has it, and the receipt too. */
export const isThere = Effect.fnUntraced(function*(name: string, receipt: Receipt | undefined) {
  const { installed, running } = yield* (yield* Platform).serviceState(name)
  return installed || running || receipt?.services.some((one) => one.name === name) === true
})

/** `mstack setup --remove`: in a project, its service. The rest goes with the last one, or where there is no project. */
export const remove = Effect.gen(function*() {
  const { held, hooks, receipt: its, service, what } = yield* texts
  const files = yield* Files
  const which = yield* whichProjects
  const receipt = yield* readReceipt
  const rows: Array<Row> = []

  const installed = (receipt?.services ?? []).flatMap(({ name, project }) => project === null ? [] : [{ name, project }])
  const leaving = which._tag === "None" ? installed : which.projects.flatMap((one) => {
    const known = installed.find(({ project }) => project === one.path)
    return known !== undefined ? [known] : one.host === null ? [{ name: serviceName(one), project: one.path }] : []
  })
  for (const { name, project } of leaving) {
    if (!(yield* isThere(name, receipt))) continue
    yield* letEnd(name, project)
    yield* removeService(name)
    rows.push(row(what.service(name), "removed", service.removed))
  }

  const others = installed.filter(({ name }) => !leaving.some((one) => one.name === name))
  if (others.length > 0) return [...rows, row(what.receipt, "note", held.keepsProjects(others.map(({ name }) => name)))]

  if (yield* isThere(serviceName(null), receipt)) {
    yield* removeService(serviceName(null))
    rows.push(row(what.service(null), "removed", service.removed))
  }
  for (const tool of tools) {
    const at = yield* removeHooks(tool)
    rows.push(at === undefined ? row(what.hooks(tool), "note", hooks.absent) : row(what.hooks(tool), "removed", hooks.removed(at)))
  }
  // Read again: to stop a service that it did not have makes one
  const last = yield* readReceipt
  if (last !== undefined) {
    yield* files.remove(yield* toolsPath)
    yield* files.remove(yield* releasesFolder)
    // What has a key in it is of the owner
    for (const folder of yield* keyFolders) {
      if ((yield* files.list(folder).pipe(Effect.orElseSucceed(() => [""]))).length === 0) yield* files.remove(folder)
    }
    yield* removeIfEmpty(join((yield* Place).mstackHome, "logs"))
    yield* Effect.forEach([...last.folders].reverse(), removeIfEmpty, { discard: true })
    yield* files.remove(yield* receiptPath)
    rows.push(row(what.receipt, "removed", its.removed))
  }
  return rows
})
