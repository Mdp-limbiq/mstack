import { Effect, Result } from "effect"
import { basename, delimiter, dirname, join } from "node:path"
import { Place } from "../program/place.ts"
import type { Project } from "../program/place.ts"
import { holdLock } from "../records/lock.ts"
import { machineLock, readMachineFile } from "../records/machine-files.ts"
import { recordsRef } from "../records/places.ts"
import { Refused } from "../schema/errors.ts"
import type { Day } from "../schema/ids.ts"
import { printYamlFile, yamlFiles } from "../schema/machine/index.ts"
import { credentialsRecord, dueOf, isOfProduction, readRecord } from "../schema/records/index.ts"
import type { Credentials } from "../schema/records/index.ts"
import { Files, Git } from "../services/platform.ts"

// What mstack does with the inventory of credentials. It has names, and no program of mstack ever has a value.

// ---------------------------------------------------------------- the dates

export interface Dated {
  readonly name: string
  readonly due: Day
}

export interface CredentialDates {
  readonly count: number
  /** From the first one to the last one. */
  readonly passed: ReadonlyArray<Dated>
  /** The ones that are still to come, the nearest first. */
  readonly coming: ReadonlyArray<Dated>
}

/** The dates of the inventory seen from one day. The day itself has not passed yet. */
export const credentialDates = ({ credentials }: Credentials, today: Day): CredentialDates => {
  const dated = credentials
    .flatMap((one) => {
      const due = dueOf(one)
      return due === undefined ? [] : [{ name: one.name, due }]
    })
    .sort((a, b) => a.due < b.due ? -1 : a.due > b.due ? 1 : a.name.localeCompare(b.name))
  return { count: credentials.length, passed: dated.filter(({ due }) => due < today), coming: dated.filter(({ due }) => due >= today) }
}

/** The names that a program would read a credential of production by. */
export const productionNames = ({ credentials }: Credentials): ReadonlyArray<string> =>
  [...new Set(credentials.filter(isOfProduction).map(({ name }) => name))].filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))

// ---------------------------------------------------------------- the inventories of this computer

/** The one of a project of this computer, whichever it is. Undefined when it has none, or when it cannot be read. */
export const inventoryOf = Effect.fnUntraced(function*({ path }: Pick<Project, "path">) {
  const git = yield* Git
  const text = yield* git.readFile(path, recordsRef, credentialsRecord.path("")).pipe(
    Effect.catch(() => Effect.undefined)
  )
  if (text === undefined) return undefined
  const read = readRecord(credentialsRecord, text)
  return Result.isSuccess(read) ? read.success.header : undefined
})

export const inventoriesHere = Effect.gen(function*() {
  const projects = (yield* (yield* Place).projects).filter(({ host }) => host === null)
  const found = yield* Effect.forEach(projects, (project) => Effect.map(inventoryOf(project), (inventory) => ({ project, inventory })))
  return found.flatMap(({ inventory, project }) => inventory === undefined ? [] : [{ project, inventory }])
})

// ---------------------------------------------------------------- the files of tokens

/** With its links followed as far as it exists. */
const realOrSoon = (path: string): Effect.Effect<string, never, Files> =>
  Effect.flatMap(Files, (files) => files.real(path)).pipe(
    Effect.catch(() => dirname(path) === path ? Effect.succeed(path) : Effect.map(realOrSoon(dirname(path)), (above) => join(above, basename(path))))
  )

const whole = (home: string, path: string) => join(home, path.slice("~/".length))

/**
 * What would be closed with that path and has to stay open, one sentence for each. A closed path takes with it what begins with
 * its name, so `~/.m` has mstack inside.
 */
const whyNotClosed = Effect.fnUntraced(function*(path: string) {
  const { env, mstackHome, projects } = yield* Place
  const home = dirname(mstackHome)
  const real = (path: string) => Effect.map(realOrSoon(path), (one) => one.toLowerCase())
  const own = yield* real(whole(home, path))
  const programs = (env["PATH"] ?? "").split(delimiter).filter((one) => one.startsWith("/"))
  const folders = [
    { path: home, is: "the home", also: false },
    { path: mstackHome, is: "mstack", also: true },
    ...(yield* projects).filter(({ host }) => host === null).map((project) => ({ path: project.path, is: `the project ${project.name}`, also: true })),
    ...programs.map((path) => ({ path, is: "a folder of programs", also: true }))
  ]
  const said = yield* Effect.forEach(folders, (folder) =>
    Effect.map(real(folder.path), (its) =>
      `${its}/`.startsWith(own) ? [`${path} has ${folder.is} inside`] : folder.also && own.startsWith(`${its}/`) ? [`${path} is inside ${folder.is}`] : []))
  return [...new Set(said.flat())]
})

/** `tool-path`: that a path of the inventory may be closed to every role of this computer. */
export const refuseToolPaths = Effect.fnUntraced(function*({ tools }: Credentials) {
  const said = (yield* Effect.forEach(tools.flatMap(({ token_files }) => token_files), whyNotClosed)).flat()
  return said.length === 0 ? undefined : new Refused({
    rule: "tool-path",
    says: `${said.join("; ")}, and what is there would be closed to everybody`,
    satisfy: "Name in `token_files` only the file where the program of the provider keeps its token"
  })
})

/**
 * Adds to `~/.mstack/closed.yaml` the files of tokens of those inventories. It takes out none: the program may be there, and its
 * token with it, when the project that named it does not use it any more.
 */
export const closeTools = Effect.fnUntraced(function*(inventories: ReadonlyArray<Credentials>) {
  const { mstackHome } = yield* Place
  const asked = [...new Set(inventories.flatMap(({ tools }) => tools.flatMap(({ token_files }) => token_files)))]
  // What a project wrote by another way than `record put` is held to the same
  const may = yield* Effect.filter(asked, (path) => Effect.map(whyNotClosed(path), (why) => why.length === 0))
  if (may.length === 0) return
  const file = join(mstackHome, yamlFiles.closed.name)
  yield* holdLock(machineLock(mstackHome, yamlFiles.closed))
  const before = (yield* readMachineFile(file, yamlFiles.closed))?.files ?? []
  const added = may.filter((path) => !before.includes(path))
  if (added.length === 0) return
  const text = yield* Effect.fromResult(printYamlFile(yamlFiles.closed, { format: "2.0", files: [...before, ...added] }))
  yield* (yield* Files).write(file, text)
}, Effect.scoped)

/** The same, from all the projects of the computer. */
export const closeToolsHere = Effect.flatMap(inventoriesHere, (all) => closeTools(all.map(({ inventory }) => inventory)))
