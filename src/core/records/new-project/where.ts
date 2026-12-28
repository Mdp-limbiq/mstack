import { Effect, Schema } from "effect"
import { basename, dirname, isAbsolute, join, normalize } from "node:path"
import type { Caller } from "../../program/caller.ts"
import { init } from "../../program/contracts/init.ts"
import { selectedForInit } from "../../program/find-place.ts"
import { Place } from "../../program/place.ts"
import type { Project } from "../../program/place.ts"
import { refuseTaken } from "../../program/whose.ts"
import { Misused, Refused, Unavailable } from "../../schema/errors.ts"
import { readYamlFile, yamlFiles } from "../../schema/machine/index.ts"
import { Files, Git } from "../../services/platform.ts"
import { recordsRef, takeFromRemote } from "../places.ts"

/** The subject of the first commit of the records. By it a project that was left half made is known. */
export const firstSubject = "Start the records"

const repositoryFor = Effect.fnUntraced(function*(selected: Project | undefined) {
  const place = yield* Place
  const git = yield* Git
  const files = yield* Files
  const folder = selected?.path ?? place.folder
  const root = yield* git.root(folder)
  if (root === undefined) return yield* new Misused({ says: `${folder} is not in a repository of git. Make one with \`git init\`, and call this again` })
  const repository = yield* files.real(root)
  if (selected !== undefined && repository !== normalize(selected.path)) {
    return yield* new Unavailable({ needs: folder, says: "the selected repository is no longer the root of its Git repository" })
  }
  return repository
})

export const initResultAt = Effect.fnUntraced(function*(
  selected: Project | undefined,
  saved: unknown,
  caller: Caller
) {
  const missing = new Unavailable({ needs: "the saved init result", says: "its original project cannot be verified" })
  if (selected !== undefined && selected.host !== null) return yield* missing
  const output = yield* Schema.decodeUnknownEffect(init.forms.only.output)(saved).pipe(Effect.mapError(() => missing))
  const repository = yield* repositoryFor(selected).pipe(Effect.catchTag("Misused", () => Effect.fail(missing)))
  yield* refuseTaken({ path: repository, host: null }, caller)

  const { mstackHome } = yield* Place
  const files = yield* Files
  const text = yield* files.readIfThere(join(mstackHome, yamlFiles.projects.name))
  if (text === undefined) return yield* missing
  const { projects } = yield* Effect.fromResult(readYamlFile(yamlFiles.projects, text)).pipe(Effect.mapError(() => missing))
  const [row, ...others] = projects.filter(({ name }) => name === output.project)
  if (row === undefined || others.length !== 0 || row.host !== null || !isAbsolute(row.path)) return yield* missing
  const physical = (path: string) => files.real(path).pipe(Effect.mapError(() => missing))
  const registered = yield* physical(row.path)
  if (registered !== repository) return { output, same: false }
  if (row.controller === null || !isAbsolute(row.controller) || !output.written.includes(`${row.controller}: the folder of its controller`)) return yield* missing
  const controller = yield* files.readIfThere(join(row.controller, yamlFiles.controller.name))
  if (controller === undefined) return yield* missing
  const witness = yield* Effect.fromResult(readYamlFile(yamlFiles.controller, controller)).pipe(Effect.mapError(() => missing))
  if (!("project" in witness) || witness.host != null || !isAbsolute(witness.project)) return yield* missing
  if ((yield* physical(witness.project)) !== registered) return yield* missing
  return { output, same: true }
})

/** The one of the environment, and the ones that a system has whatever the environment says. */
const temporaryFolders = ["/tmp", "/var/tmp", "/var/folders"]

/** With its links followed, also when it is not there yet: then the ones of the folder where it would be. */
const realOf = (path: string): Effect.Effect<string, never, Files> =>
  Effect.flatMap(Files, (files) =>
    Effect.catch(files.real(path), () =>
      dirname(path) === path ? Effect.succeed(path) : Effect.map(realOf(dirname(path)), (folder) => join(folder, basename(path)))))

/** Any session can write there, and the system empties it. `supervise` does not start a project that is there either. */
export const refuseTemporary = Effect.fnUntraced(function*(repository: string) {
  const { env, mstackHome } = yield* Place
  const temporary = yield* Effect.forEach([...temporaryFolders, ...(env["TMPDIR"] ? [env["TMPDIR"]] : [])], (folder) =>
    Effect.map(realOf(folder), (real) => ({ folder, real: real.replace(/\/+$/, "") })))
  const asked = [
    { path: repository, satisfy: "Move the project to another folder" },
    { path: mstackHome, satisfy: "Call it with a HOME that is in another folder" }
  ]
  for (const { path, satisfy } of asked) {
    const at = yield* realOf(path)
    const inside = temporary.find(({ real }) => at === real || at.startsWith(`${real}/`))
    if (inside === undefined) continue
    return yield* new Refused({
      rule: "temporary-folder",
      says: `${path} is inside ${inside.folder}, that every session can write and the system empties`,
      satisfy
    })
  }
})

/**
 * The `mstack.yaml` that an `init` left with no commit when it was stopped at its last step. Without the records of that
 * `init` it is one that somebody wrote.
 */
const readLeft = Effect.fnUntraced(function*(repository: string, isStarted: boolean) {
  const path = join(repository, yamlFiles.mstack.name)
  const text = yield* (yield* Files).readIfThere(path)
  if (text === undefined || isStarted) return text
  return yield* new Refused({
    rule: "has-mstack",
    says: `${path} is there, and it is in no commit`,
    satisfy: "Take it out of the folder, and call this again: it writes the first one, and you change it afterwards"
  })
})

/** A project where `init` stopped halfway can start again because it writes `mstack.yaml` last. */
export const findNewProject = Effect.fnUntraced(function*(caller: Caller) {
  const git = yield* Git
  const repository = yield* repositoryFor(yield* selectedForInit)
  yield* refuseTaken({ path: repository, host: null }, caller)

  const base = yield* git.currentBranch(repository)
  if (base === undefined) return yield* new Misused({ says: `${repository} has no branch checked out. Check out its base, and call this again` })
  const head = yield* git.resolve(repository, "HEAD")
  const records = yield* git.resolve(repository, recordsRef)
  const isHalf = records === undefined ||
    ((yield* git.run(repository, ["log", "--format=%s", records])).trim() === firstSubject)
  const inHead = head !== undefined && (yield* git.listFiles(repository, head, yamlFiles.mstack.name)).length > 0
  if (inHead || !isHalf) {
    return yield* new Refused({
      rule: "has-mstack",
      says: `${repository} has mstack already`,
      satisfy: "Look at it with `mstack status`. " +
        `In a clone, \`${takeFromRemote}\` makes the branch of the records, after a \`git fetch\``
    })
  }
  const left = yield* readLeft(repository, records !== undefined)
  yield* refuseTemporary(repository)
  return { repository, base, head, records, left }
})
