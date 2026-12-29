import { Console, Effect } from "effect"
import { chmod } from "node:fs/promises"
import { closeToolsHere } from "../../core/infrastructure/credentials.ts"
import { Place } from "../../core/program/place.ts"
import type { Project } from "../../core/program/place.ts"
import { Misused, Refused, Unavailable } from "../../core/schema/errors.ts"
import { Files, Platform } from "../../core/services/platform.ts"
import { inNpx } from "./here.ts"
import { hooksNow, tools, writeHooks } from "./hooks.ts"
import type { FileToWrite } from "./hooks.ts"
import { Installed } from "./installed.ts"
import { Isolation } from "./isolation.ts"
import { checkName, hooksRow, isLocal, isolationRow, keyFolders, nodeServes, openFolders, projectRows, row, servedHere, texts, toolsNow, toolsPath, whichProjects } from "./look.ts"
import type { Row } from "./look.ts"
import { environmentRows, makeKeys, printsHere } from "./production.ts"
import { changeReceipt, readReceipt } from "./receipt.ts"
import { keepRelease, tarballOf } from "./releases.ts"
import { giveBack, installService, isAlive, isAskedToStop, leftStopping, letEnd, serviceName, serviceNow, wantedOf } from "./services.ts"
import { writeWanted } from "../../dsh/supervisor/wanted.ts"
import type { Served } from "./services.ts"
import { printTools } from "./tools.ts"

// ---------------------------------------------------------------- what it refuses

/** Before anything is written: a Node that dsh does not take, and a disk where SQLite cannot be trusted. */
export const holdComputer = Effect.fnUntraced(function*(folders: ReadonlyArray<string>) {
  const { nodeVersion } = yield* Installed
  if (!nodeServes(nodeVersion)) {
    return yield* new Refused({ rule: "other-node", says: `This is Node ${nodeVersion}, and dsh asks for ^24.22.3 || >=26.13.1`, satisfy: "Install Node 26.13.1 or a later one, and repeat this with it" })
  }
  const far = yield* Effect.filter(folders, (path) => Effect.map(isLocal(path), (its) => !its))
  if (far.length > 0) {
    return yield* new Refused({
      rule: "network-folder",
      says: `${far.join(", ")} is on another computer, or in a folder that is kept the same in several. SQLite cannot be trusted there`,
      satisfy: "Move it to a disk of this computer"
    })
  }
})

export const holdIsolation = Effect.gen(function*() {
  // The files of tokens go in the list first, so that they are tried as they will be
  yield* closeToolsHere
  const prints = yield* printsHere
  const tried = yield* Effect.flatMap(Isolation, (one) => one.attempt("own", prints))
  if (tried.broken !== undefined || tried.open.length > 0) {
    return yield* new Refused({
      rule: "sandbox-does-not-hold",
      says: tried.broken === undefined ? `A role could reach a made-up key, or write outside, by: ${tried.open.join(", ")}` : `The sandbox did not start: ${tried.broken}`,
      satisfy: "Nobody works with mstack on this computer until it holds. Update the system, and see `mstack setup`"
    })
  }
  return yield* isolationRow(tried)
})

// ---------------------------------------------------------------- each thing

const sayBefore = Effect.fnUntraced(function*(files: ReadonlyArray<FileToWrite>) {
  if (files.length > 0) yield* Console.error((yield* texts).willWrite(files))
})

export const makeKeyFolders = Effect.gen(function*() {
  const { keys, what } = yield* texts
  const files = yield* Files
  const open = yield* openFolders
  if (open.length === 0) return row(what.keys, "there", keys.there, { needed: true })
  yield* files.makeFolder((yield* Place).mstackHome, 0o700)
  for (const path of open) {
    const info = yield* files.info(path)
    // A link would lead the keys to where nobody looked
    if (info !== undefined && info.kind !== "folder") return yield* new Unavailable({ needs: path, says: "it is there and it is not a folder. Move it, and repeat this" })
    yield* files.makeFolder(path, 0o700)
    // One that was there keeps its mode
    yield* Effect.tryPromise({ try: () => chmod(path, 0o700), catch: (error) => new Unavailable({ needs: path, says: (error as Error).message }) })
  }
  return row(what.keys, "written", keys.written(open), { needed: true })
})

export const recordTools = Effect.gen(function*() {
  const { tools: its, what } = yield* texts
  const { changed, versions } = yield* toolsNow
  if (changed?.length === 0) return row(what.tools, "there", its.there, { needed: true })
  yield* (yield* Files).write(yield* toolsPath, printTools(versions))
  return row(what.tools, "written", its.written(versions), { needed: true })
})

export const putHooks = Effect.gen(function*() {
  const { hooks, what } = yield* texts
  return yield* Effect.forEach(tools, (tool) =>
    Effect.gen(function*() {
      const now = yield* hooksNow[tool]
      if (now._tag !== "Missing") return yield* hooksRow(tool, now)
      yield* writeHooks(tool, now)
      return row(what.hooks(tool), "written", hooks.written(tool, now.at))
    }))
})

export const nowText = Effect.sync(() => new Date().toISOString())

/** The row of a service that was just installed. Only a project gives a sign of life. */
export const startedRow = Effect.fnUntraced(function*(served: Served, since: string) {
  const { service, what } = yield* texts
  const { file, unit } = yield* serviceNow(served)
  const { system } = yield* Platform
  const name = what.service(served?.name ?? null)
  if (served === null) return row(name, "written", service.written(file.path, system), { needed: true })
  const wanted = yield* wantedOf(served.path)
  if (wanted === "stop") return row(name, "written", service.asked("stop"), { fix: service.stoppedFix(served.path) })
  if (!(yield* isAlive(served.path, since))) return row(name, "missing", service.silent(unit.logPath), { needed: true, fix: `tail -40 ${JSON.stringify(unit.logPath)}` })
  return row(name, "written", wanted === "pause" ? service.paused(file.path) : service.written(file.path, system), { needed: true })
})

const putService = Effect.fnUntraced(function*(served: Served) {
  const { service, what } = yield* texts
  const { isSame, running } = yield* serviceNow(served)
  // Somebody stopped it, and asks for it again. A pause stays: that is for who paused it
  const isStopped = served !== null && (yield* isAskedToStop(served.path))
  if (isStopped) {
    if ((yield* wantedOf(served.path)) === "stop") yield* writeWanted(served.path, "run")
    else yield* giveBack(served.path)
  }
  if (isSame && running && !isStopped) return row(what.service(served?.name ?? null), "there", service.there, { needed: true })
  // launchd ends the one that is there at once, and its turns have to end first
  if (served !== null) yield* letEnd(serviceName(served), served.path)
  const since = yield* nowText
  yield* installService(served, (yield* Installed).release.program)
  return yield* startedRow(served, since)
})

/** What the next upgrade goes back to. Without npm there is no upgrade either. */
export const keepThisRelease = Effect.gen(function*() {
  const { release } = yield* Installed
  yield* changeReceipt((receipt) => ({ ...receipt, release: release.version }))
  if ((yield* (yield* Files).info(yield* tarballOf(release.version))) !== undefined) return
  yield* keepRelease(release).pipe(
    Effect.catch((error) => Effect.logWarning(`the way back to this release was not kept, and the next upgrade will need it: ${error.message}`))
  )
})

// ---------------------------------------------------------------- all of it

/** `mstack setup --install`: what is there already is not touched. `hostKey`: the host of a remote that the owner said yes to. */
export const install = Effect.fnUntraced(function*(hostKey?: string) {
  const { mstackHome } = yield* Place
  const { release } = yield* Installed
  if (inNpx(release.program)) return yield* new Misused({ says: (yield* texts).mstack.npx(release.version) })
  const receipt = yield* readReceipt
  const before = receipt?.release ?? ""
  // It would bring the stores to another version with no copy of them, and only for this project
  if (before !== "" && before !== release.version) {
    return yield* new Misused({ says: `mstack ${before} is installed here, and this is ${release.version}. All the projects change together: \`mstack setup --upgrade\`` })
  }
  if (receipt?.upgrade != null) {
    return yield* new Misused({ says: `the upgrade from ${before} to ${receipt.upgrade.to} did not end, and the stores may be of any of the two. \`mstack setup --upgrade\` with ${receipt.upgrade.to} ends it, and with ${before} goes back if nobody worked since` })
  }
  const which = yield* whichProjects
  const here: ReadonlyArray<Project> = yield* servedHere(which)
  yield* Effect.forEach(here, checkName, { discard: true })
  // The ones that a `setup` that was cut left stopped, wherever this is called
  const cut = (yield* leftStopping).filter(({ project }) => !here.some(({ path }) => path === project)).map(({ name, project }) => ({ name, path: project }))
  const served: ReadonlyArray<Served> = [null, ...here, ...cut]
  yield* holdComputer([mstackHome, ...served.flatMap((one) => one === null ? [] : [one.path])])

  const units = yield* Effect.forEach(served, serviceNow)
  const hooks = yield* Effect.forEach(tools, (tool) => hooksNow[tool])
  yield* sayBefore([
    ...units.filter(({ isSame }) => !isSame).map(({ file }) => file),
    ...hooks.flatMap((one) => one._tag === "Missing" ? one.writes : [])
  ])

  const rows: Array<Row> = [yield* makeKeyFolders]
  rows.push(yield* holdIsolation)
  rows.push(yield* recordTools)
  yield* keepThisRelease
  rows.push(...yield* projectRows(which))
  rows.push(...yield* makeKeys(here, hostKey))
  rows.push(...yield* environmentRows(here))
  rows.push(...yield* putHooks)
  for (const one of served) rows.push(yield* putService(one))
  return rows
})
