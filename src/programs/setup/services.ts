import { Context, Effect, Schedule } from "effect"
import type { Duration } from "effect"
import { dirname, join } from "node:path"
import { Place } from "../../core/program/place.ts"
import type { Project } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files, Platform } from "../../core/services/platform.ts"
import type { ServiceUnit } from "../../core/services/platform.ts"
import { modeIn, pauseOfRetire, readWanted, wantedPath, writePauseOfRetire, writeWanted } from "../../dsh/supervisor/wanted.ts"
import { ifAlone } from "./alone.ts"
import { openStore, storeOf } from "./copies.ts"
import { hasFolder } from "./folders.ts"
import { foldersOfPath, shellFolder } from "./here.ts"
import { Installed } from "./installed.ts"
import { changeReceipt, noteFolders, readReceipt } from "./receipt.ts"
import type { Receipt, RunsWith, Wanted } from "./receipt.ts"

// The programs that the computer starts by itself: one `supervise` for each project of it, and the notifier.

/** Null: the notifier. */
export type Served = Pick<Project, "name" | "path"> | null

const notifier = "notifier"
/** The name of a project has no dot, so no project has the one of the notifier. */
export const serviceName = (served: Served): string => served === null ? notifier : served.name === notifier ? `${notifier}.project` : served.name

const ofSystem = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]

/**
 * The folders that are the owner's for longer than a shell. The one of Node goes first: `mstack` in a hook looks for it
 * there. What the services had stays, before what this shell adds: a chat may have less than a terminal.
 */
const servicePath = Effect.fnUntraced(function*(node: string, had: ReadonlyArray<string>) {
  const files = yield* Files
  const { env } = yield* Place
  const temporary = ["/tmp/", "/private/tmp/", "/var/folders/", "/private/var/folders/", ...(env["TMPDIR"] === undefined ? [] : [join(env["TMPDIR"], "/")])]
  const here = yield* foldersOfPath
  const all = had.length === 0 ? here : [...had, ...here].filter((folder) => !ofSystem.includes(folder))
  const kept = yield* Effect.filter(all, (folder) =>
    !shellFolder(folder) || temporary.some((one) => `${folder}/`.startsWith(one))
      ? Effect.succeed(false)
      : files.info(folder).pipe(Effect.map((info) => info !== undefined), Effect.orElseSucceed(() => false)))
  return [...new Set([dirname(node), ...kept, ...ofSystem])].join(":")
})

/** What an install or an upgrade from this shell would give to the services. */
export const runsWithNow = Effect.gen(function*() {
  const { env } = yield* Place
  const { node } = yield* Installed
  const had = (yield* readReceipt)?.runsWith?.env ?? {}
  const lang = env["LANG"] ?? had["LANG"]
  const path = yield* servicePath(node, had["PATH"]?.split(":") ?? [])
  return { node, env: { PATH: path, ...(lang === undefined ? {} : { LANG: lang }) } } satisfies RunsWith
})

/** What they have, while their Node is there: that this shell has another PATH is not a fault of the install. */
export const runsWith = Effect.gen(function*() {
  const had = (yield* readReceipt)?.runsWith
  if (had == null) return yield* runsWithNow
  const isThere = yield* (yield* Files).real(had.node).pipe(Effect.as(true), Effect.orElseSucceed(() => false))
  return isThere ? had : yield* runsWithNow
})

/** Where the programs of the services, and so the checks, are looked for. */
export const foldersOfServices = Effect.map(runsWith, ({ env }) => (env["PATH"] ?? "").split(":"))

/** `program`: `mstack.mjs` of the release that has to run. */
export const unitOf = Effect.fnUntraced(function*(served: Served, program: string) {
  const { mstackHome } = yield* Place
  const { env, node } = yield* runsWith
  const name = serviceName(served)
  return {
    name,
    program: node,
    args: served === null ? [program, "notifier"] : [program, "supervise", "--project", served.path],
    // Not the folder of the project: a Mac asks the owner before a program of launchd starts in Documents or in the Desktop
    cwd: dirname(mstackHome),
    env,
    logPath: join(mstackHome, "logs", `${name}.log`)
  } satisfies ServiceUnit
})

/** Whether it is installed as `--install` would do it now, and the file that it would write. */
export const serviceNow = Effect.fnUntraced(function*(served: Served) {
  const platform = yield* Platform
  const { release } = yield* Installed
  const unit = yield* unitOf(served, release.program)
  const file = yield* platform.serviceFile(unit)
  const { installed, running } = yield* platform.serviceState(unit.name)
  const isSame = installed && (yield* (yield* Files).readIfThere(file.path)) === file.content
  return { unit, file, installed, running, isSame }
})

export const installService = Effect.fnUntraced(function*(served: Served, program: string) {
  const platform = yield* Platform
  const its = yield* runsWith
  const unit = yield* unitOf(served, program)
  const row = { name: unit.name, project: served?.path ?? null }
  yield* noteFolders(dirname((yield* platform.serviceFile(unit)).path))
  yield* changeReceipt((receipt) => ({ ...receipt, runsWith: its, services: [...receipt.services.filter(({ name }) => name !== row.name), row] }))
  yield* platform.installService(unit)
})

export const removeService = Effect.fnUntraced(function*(name: string) {
  yield* (yield* Platform).removeService(name)
  yield* changeReceipt((receipt) => ({ ...receipt, services: receipt.services.filter((one) => one.name !== name) }))
})

// ---------------------------------------------------------------- the work of a project

/** Its folder may be deleted, or in a disk that is not connected. */
export const isHere = Effect.fnUntraced(function*(project: string) {
  return (yield* hasFolder(dirname(storeOf(project)))) || (yield* (yield* Files).info(join(project, "mstack.yaml"))) !== undefined
})

/** The `stop` of a `setup`. `supervise` reads it like any other, and the space says that no person asked for it. */
const stopOfSetup = "stop \n"
const beforeSetup = (receipt: Receipt | undefined, project: string): Wanted => receipt?.stopping.find((one) => one.project === project)?.wanted ?? "run"

/** What somebody asked of it. A `stop` that a `setup` wrote and could not take back is of nobody. */
export const wantedOf = Effect.fnUntraced(function*(project: string) {
  const text = yield* readWanted(project)
  return text === stopOfSetup ? beforeSetup(yield* readReceipt, project) : modeIn(text)
})
export const isAskedToStop = (project: string) => Effect.map(readWanted(project), (text) => modeIn(text) === "stop")

/** The projects that a `setup` asked to end, and that nobody asked for anything since. */
export const leftStopping = Effect.gen(function*() {
  return yield* Effect.filter((yield* readReceipt)?.stopping ?? [], ({ project }) => Effect.map(readWanted(project), (text) => text === stopOfSetup))
})

const putBack = Effect.fnUntraced(function*(project: string) {
  const receipt = yield* readReceipt
  const isOfRetire = receipt?.stopping.find((one) => one.project === project)?.of_retire === true
  yield* isOfRetire ? writePauseOfRetire(project) : writeWanted(project, beforeSetup(receipt, project))
})

/** What was asked before a `setup` stopped it. What somebody asked since stays as it is. */
export const giveBack = Effect.fnUntraced(function*(project: string) {
  if ((yield* readWanted(project)) === stopOfSetup) yield* putBack(project)
  if ((yield* readReceipt)?.stopping.some((one) => one.project === project) !== true) return
  yield* changeReceipt((receipt) => ({ ...receipt, stopping: receipt.stopping.filter((one) => one.project !== project) }))
})

/**
 * For the `supervise` that the computer starts: a `setup` that was killed while it waited left its `stop`, and with it the
 * project would not start again. While another `setup` is at work that `stop` is of it.
 */
export const undoLeftStop = Effect.fnUntraced(function*(project: string) {
  const isLeft = Effect.map(readWanted(project), (text) => text === stopOfSetup)
  if (!(yield* isLeft)) return
  yield* ifAlone(Effect.gen(function*() {
    if (yield* isLeft) yield* putBack(project)
  }))
})

/** `supervise` gives its turns four minutes, and dsh has to end after them. */
const secondsToEnd = 6 * 60

/**
 * After its turns, as `supervise --stop`. It ends by itself with 0, and then the computer does not start it again. What was
 * asked of it before is there again as soon as nothing runs: if this `setup` dies, the project starts with the computer.
 */
export const letEnd = Effect.fnUntraced(function*(name: string, project: string) {
  const platform = yield* Platform
  // Whoever deleted its folder left it nowhere to read a `stop`, and nothing to save
  if (!(yield* isHere(project))) return yield* platform.stopService(name)
  yield* Effect.gen(function*() {
    if ((yield* platform.serviceState(name)).running) {
      const [text, wanted] = [yield* readWanted(project), yield* wantedOf(project)]
      yield* changeReceipt(({ stopping, ...receipt }) => {
        // After a `setup` that was killed, it is what that one noted
        const of_retire = text === stopOfSetup ? stopping.find((one) => one.project === project)?.of_retire === true : text === pauseOfRetire
        return { ...receipt, stopping: [...stopping.filter((one) => one.project !== project), { name, project, wanted, ...(of_retire ? { of_retire } : {}) }] }
      })
      yield* (yield* Files).write(wantedPath(project), stopOfSetup)
      const { running } = yield* platform.serviceState(name).pipe(
        Effect.repeat({ until: ({ running }) => !running, times: secondsToEnd, schedule: Schedule.spaced("1 second") })
      )
      if (running) return yield* new Unavailable({ needs: `the work of ${name}`, says: `it did not end in ${secondsToEnd / 60} minutes. Look at \`mstack status\` and repeat this` })
    }
    yield* platform.stopService(name)
  }).pipe(Effect.ensuring(Effect.ignore(giveBack(project))))
})

/** The plugin has thirty seconds to load, and `supervise` starts it again a few times. */
export const ToStart = Context.Reference<Duration.Input>("mstack/setup/ToStart", { defaultValue: () => "2 minutes" })

/**
 * Whether the dsh of a project gave a sign of life after `since`. Not through `Store`, that would bring the store to the
 * version of this release when the one that has to start in it is the one of before.
 */
export const wasAlive = Effect.fnUntraced(function*(project: string, since: string) {
  if ((yield* (yield* Files).info(storeOf(project))) === undefined) return false
  return yield* openStore(storeOf(project), true).pipe(
    Effect.flatMap((db) => Effect.try({
      try: () => db.prepare("SELECT seen_at FROM service WHERE name = 'dsh'").get()?.["seen_at"],
      catch: (error) => new Unavailable({ needs: storeOf(project), says: (error as Error).message })
    })),
    Effect.scoped,
    Effect.map((at) => typeof at === "string" && at >= since)
  )
})

export const isAlive = Effect.fnUntraced(function*(project: string, since: string) {
  return yield* wasAlive(project, since).pipe(
    // Its dsh may be making it, or have it for itself
    Effect.orElseSucceed(() => false),
    Effect.repeat({ until: (its) => its, schedule: Schedule.spaced("250 millis") }),
    Effect.timeoutOrElse({ duration: yield* ToStart, orElse: () => Effect.succeed(false) })
  )
})
