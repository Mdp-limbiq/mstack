import { Effect, Result, Schema } from "effect"
import { join } from "node:path"
import type { setup } from "../../core/program/contracts/setup.ts"
import { findPlace } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import type { Project } from "../../core/program/place.ts"
import { recordsRef } from "../../core/records/places.ts"
import { parseYaml } from "../../core/schema/codec.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { ProjectName } from "../../core/schema/ids.ts"
import { keepAwake, readYamlFile, yamlFiles } from "../../core/schema/machine/index.ts"
import { unknownKeys } from "../../core/schema/records/mstack-yaml.ts"
import { retiredKeys } from "../../core/schema/records/record.ts"
import { Files, Git, Platform } from "../../core/services/platform.ts"
import { isAnotherAtWork } from "./alone.ts"
import { runHere, whichHere } from "./here.ts"
import { hooksNow, tools } from "./hooks.ts"
import type { HooksNow, Tool } from "./hooks.ts"
import { Installed, releaseOfPath } from "./installed.ts"
import { Isolation } from "./isolation.ts"
import type { Tried } from "./isolation.ts"
import { environmentRows, printsHere, pushRows } from "./production.ts"
import { readReceipt } from "./receipt.ts"
import { leftStopping, serviceNow, wantedOf } from "./services.ts"
import type { Served } from "./services.ts"
import { texts } from "./texts.ts"
import { changedTools, recordedTools, toolVersions } from "./tools.ts"
import type { ToolVersions } from "./tools.ts"

export type Row = (typeof setup)["forms"]["only"]["output"]["Type"]

export { texts }
export const row = (what: string, state: Row["state"], says: string, more: { readonly needed?: boolean; readonly fix?: string } = {}): Row => ({
  what,
  state,
  needed: more.needed ?? false,
  says,
  ...(more.fix === undefined ? {} : { fix: more.fix })
})
const install = "mstack setup --install"

// ---------------------------------------------------------------- what the computer has to have

/** `^24.22.3 || >=26.13.1`, what dsh asks. */
export const nodeServes = (version: string): boolean => {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map((one) => Number.parseInt(one, 10))
  return major > 26 || (major === 26 && (minor > 13 || (minor === 13 && patch >= 1))) || (major === 24 && (minor > 22 || (minor === 22 && patch >= 3)))
}

export const nodeRow = Effect.gen(function*() {
  const { node, what } = yield* texts
  const { nodeVersion } = yield* Installed
  return nodeServes(nodeVersion)
    ? row(what.node, "there", node.there(nodeVersion), { needed: true })
    : row(what.node, "missing", node.missing(nodeVersion), { needed: true, fix: node.fix })
})

/** The first with `merge-tree --write-tree`. */
export const gitServes = (version: string): boolean => {
  const [major = 0, minor = 0] = version.split(".").map((one) => Number.parseInt(one, 10))
  return major > 2 || (major === 2 && minor >= 38)
}

const gitRow = Effect.gen(function*() {
  const { git, what } = yield* texts
  const fix = git.fix[(yield* Platform).system]
  const program = yield* whichHere("git")
  const said = program === undefined ? "" : yield* runHere(program, ["--version"], { timeout: "20 seconds" }).pipe(
    Effect.map(({ stdout }) => stdout),
    Effect.orElseSucceed(() => "")
  )
  const version = /(\d+\.\d+(\.\d+)?)/.exec(said)?.[1]
  if (version === undefined) return row(what.git, "missing", git.missing, { needed: true, fix })
  return gitServes(version)
    ? row(what.git, "there", git.there(version), { needed: true })
    : row(what.git, "missing", git.old(version), { needed: true, fix })
})

const mstackRow = Effect.gen(function*() {
  const { mstack, what } = yield* texts
  const files = yield* Files
  const { release } = yield* Installed
  const found = yield* releaseOfPath
  if (found === undefined) return row(what.mstack, "missing", mstack.missing, { needed: true, fix: mstack.install(release.version) })
  return found.root === (yield* files.real(release.root))
    ? row(what.mstack, "there", mstack.there(release.version), { needed: true })
    : row(what.mstack, "missing", mstack.other(found.root), { needed: true, fix: mstack.upgrade })
})

/** What closes them to the other users of the computer, before dsh or a sign-in put anything in them. */
export const keyFolders = Effect.map(Place, ({ mstackHome }) => ["credentials", "keys"].map((name) => join(mstackHome, name)))
export const openFolders = Effect.gen(function*() {
  const files = yield* Files
  return yield* Effect.filter(yield* keyFolders, (path) =>
    Effect.map(files.info(path), (info) => info?.kind !== "folder" || (info.mode & 0o777) !== 0o700))
})
const keysRow = Effect.gen(function*() {
  const { keys, what } = yield* texts
  const open = yield* openFolders
  return open.length === 0
    ? row(what.keys, "there", keys.there, { needed: true })
    : row(what.keys, "missing", keys.missing(open), { needed: true, fix: install })
})

export const isLocal = Effect.fnUntraced(function*(path: string) {
  return yield* (yield* Platform).isLocalDisk(path)
})
const diskRow = Effect.fnUntraced(function*(path: string) {
  const { disk, what } = yield* texts
  return (yield* isLocal(path))
    ? row(what.disk, "there", disk.there(path), { needed: true })
    : row(what.disk, "missing", disk.missing(path), { needed: true, fix: disk.fix })
})

export const isolationRow = Effect.fnUntraced(function*({ broken, open, writer }: Tried) {
  const { isolation, what } = yield* texts
  const { sandbox, system } = yield* Platform
  if (broken === undefined && open.length === 0) return row(what.isolation, "there", writer ? isolation.there : isolation.onlyReader, { needed: true })
  // A Linux may lack something that has a command. What it is, is known only by asking for it again
  const lack = yield* Effect.orElseSucceed(sandbox, () => undefined)
  return row(what.isolation, "missing", broken === undefined ? isolation.open(open) : isolation.broken(broken), { needed: true, fix: lack?.fix ?? isolation.fix[system] })
})

const machineRow = Effect.gen(function*() {
  const { machine: its, what } = yield* texts
  const { system } = yield* Platform
  const machine = { ...its, ...its.of[system] }
  const text = yield* (yield* Files).readIfThere(join((yield* Place).mstackHome, yamlFiles.machine.name))
  if (text === undefined) return row(what.machine, "there", machine.awake)
  return yield* Effect.fromResult(readYamlFile(yamlFiles.machine, text)).pipe(
    Effect.match({
      onFailure: ({ says }) => row(what.machine, "missing", machine.wrong(says), { needed: true, fix: machine.fix }),
      onSuccess: (file) => row(what.machine, "there", keepAwake(file) ? machine.awake : machine.asleep)
    })
  )
})

export const toolsPath = Effect.map(Place, ({ mstackHome }) => join(mstackHome, "tools.json"))
/** The versions of now, and which are not the ones that were recorded. Undefined: none were. */
export const toolsNow = Effect.gen(function*() {
  const versions: ToolVersions = yield* toolVersions
  const recorded = yield* recordedTools(yield* toolsPath)
  return { versions, changed: recorded === undefined ? undefined : changedTools(recorded, versions) }
})
const toolsRow = Effect.gen(function*() {
  const { tools: its, what } = yield* texts
  const { changed } = yield* toolsNow
  if (changed?.length === 0) return row(what.tools, "there", its.there, { needed: true })
  return row(what.tools, "missing", changed === undefined ? its.missing : its.changed(changed), { needed: true, fix: install })
})

// ---------------------------------------------------------------- the project

export type WhichProjects =
  | { readonly _tag: "None" }
  /** One, or the ones of a portfolio. */
  | { readonly _tag: "Some"; readonly projects: ReadonlyArray<Project> }

/** Without a project there is still the computer. One that was named and is not there is a wrong use. */
export const whichProjects = Effect.gen(function*() {
  const place = yield* Place
  return yield* place.project.pipe(
    Effect.map((project): WhichProjects => ({ _tag: "Some", projects: [project] })),
    Effect.catchTag("Misused", (error) =>
      Effect.gen(function*() {
        const { folder, env } = place
        // Where nobody named one, the folder alone says the same
        const alone = yield* Effect.flatMap(findPlace({ folder, env, project: undefined }), ({ project }) => Effect.result(project))
        if (alone._tag === "Success" || alone.failure.message !== error.message) return yield* error
        const controller = yield* place.controller
        return (controller === undefined ? { _tag: "None" } : { _tag: "Some", projects: controller.projects }) satisfies WhichProjects
      }))
  )
})

/** The ones that can have a service here: of this computer, and known by it. */
export const servedHere = Effect.fnUntraced(function*(which: WhichProjects) {
  const known = yield* (yield* Place).projects
  const all = which._tag === "None" ? [] : which.projects
  return all.filter(({ host, path }) => host === null && known.some((one) => one.host === null && one.path === path))
})
export const checkName = ({ name }: Project) =>
  Schema.is(ProjectName)(name)
    ? Effect.void
    : Effect.fail(new Unavailable({ needs: "projects.yaml", says: `\`${name}\` is not a name for a project: lower case letters, digits and single hyphens` }))

export const projectRows = Effect.fnUntraced(function*(which: WhichProjects) {
  const { project, what } = yield* texts
  if (which._tag === "None") return [row(what.project, "note", project.none)]
  const here = yield* servedHere(which)
  return which.projects.filter((one) => !here.includes(one)).map(({ host, name, path }) =>
    host === null
      ? row(what.project, "missing", project.unknown(path), { needed: true, fix: project.unknownFix })
      : row(what.project, "note", project.elsewhere(name, host), { fix: project.elsewhereFix(path, host) }))
})

/** Only note settings still written in the project. Either branch may be missing. */
export const retiredRows = Effect.fnUntraced(function*({ name, path }: Project) {
  const { project, what } = yield* texts
  const git = yield* Git
  const rows: Array<Row> = []
  for (const [file, ref] of [["mstack.yaml", "HEAD"], ["project.yaml", recordsRef]] as const) {
    const text = yield* git.readFile(path, ref, file).pipe(Effect.orElseSucceed(() => undefined))
    if (text === undefined) continue
    const parsed = parseYaml(text)
    if (Result.isFailure(parsed)) continue
    if (file === "mstack.yaml") for (const key of unknownKeys(parsed.success)) rows.push(row(what.project, "note", project.unknownKey(name, key)))
    for (const key of retiredKeys(file, parsed.success)) rows.push(row(what.project, "note", project.retired(name, file, key)))
  }
  return rows
})

// ---------------------------------------------------------------- the services and the hooks

const serviceRow = Effect.fnUntraced(function*(served: Served) {
  const { service, what } = yield* texts
  const name = what.service(served?.name ?? null)
  const { file, installed, isSame, running, unit } = yield* serviceNow(served)
  if (!installed) return row(name, "missing", service.missing(file), { needed: true, fix: install })
  if (!isSame) return row(name, "missing", service.changed(file), { needed: true, fix: install })
  const wanted = served === null ? "run" : yield* wantedOf(served.path)
  if (wanted === "stop") return row(name, "note", service.asked(wanted), { fix: service.stoppedFix(served!.path) })
  if (!running) return row(name, "missing", service.down(unit.logPath), { needed: true, fix: install })
  return row(name, "there", wanted === "pause" ? service.asked(wanted) : service.there, { needed: true })
}, (work, served) =>
  // The other lines are worth saying all the same
  Effect.catchTag(work, "Unavailable", ({ message }) =>
    Effect.map(texts, ({ service, what }) => row(what.service(served?.name ?? null), "missing", service.unknown(message), { needed: true, fix: service.unknownFix }))))

export const hooksRow = Effect.fnUntraced(function*(tool: Tool, now: HooksNow) {
  const { hooks, what } = yield* texts
  const name = what.hooks(tool)
  switch (now._tag) {
    case "NoApplication":
      return row(name, "note", hooks.noApplication(tool))
    case "There":
      return row(name, "there", hooks.there(now.at))
    case "Missing":
      return row(name, "missing", hooks.missing(now.writes), { fix: install })
    case "NotOurs":
      return row(name, "missing", hooks.notOurs(now.at, now.why), { fix: hooks.notOursFix(now.at) })
  }
})

/** Of an `--upgrade` that did not end, and of any that left projects stopped. */
const cutRows = Effect.gen(function*() {
  const { upgrade: says, what } = yield* texts
  const receipt = yield* readReceipt
  const stopped = yield* leftStopping
  if (receipt === undefined || (receipt.upgrade === null && stopped.length === 0)) return []
  if (yield* isAnotherAtWork) return [row(what.release, "note", says.working)]
  return [
    ...(receipt.upgrade === null ? [] : [row(what.release, "missing", says.cut(receipt.release, receipt.upgrade.to), { needed: true, fix: says.cutFix(receipt.upgrade.to) })]),
    ...(stopped.length === 0 ? [] : [row(what.release, "missing", says.stopped(stopped.map(({ name }) => name)), { needed: true, fix: receipt.upgrade === null ? install : says.cutFix(receipt.upgrade.to) })])
  ]
})

// ---------------------------------------------------------------- all of it

/** `mstack setup`: it changes nothing. */
export const look = Effect.gen(function*() {
  const { mstackHome } = yield* Place
  const which = yield* whichProjects
  const here = yield* servedHere(which)
  yield* Effect.forEach(here, checkName, { discard: true })
  const machine = yield* Effect.all([nodeRow, gitRow, mstackRow, keysRow, machineRow, toolsRow, diskRow(mstackHome), ...here.map(({ path }) => diskRow(path))], { concurrency: 4 })
  const prints = yield* printsHere
  const isolation = yield* Effect.flatMap(Isolation, (one) => one.attempt("made up", prints))
  return [
    ...yield* cutRows,
    ...machine,
    yield* isolationRow(isolation),
    ...(yield* projectRows(which)),
    ...(yield* Effect.forEach(here, retiredRows)).flat(),
    ...(yield* pushRows(here)),
    ...(yield* environmentRows(here)),
    ...(yield* Effect.forEach([null, ...here], serviceRow)),
    ...(yield* Effect.forEach(tools, (tool) => Effect.flatMap(hooksNow[tool], (now) => hooksRow(tool, now))))
  ]
})
