import { Effect, Schema } from "effect"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { recordsFolder, recordsRef } from "../records/places.ts"
import { Misused, Refused, Unavailable } from "../schema/errors.ts"
import { Git } from "../services/platform.ts"
import { ControllerFile, KnownProjects, Place } from "./place.ts"
import type { ControllerFolder, Project } from "./place.ts"

// Where the project is, for a program that was called from a shell: `--project`, the folder, or its `controller.yaml`.

const readYaml = <S extends Schema.ConstraintDecoder<unknown>>(path: string, schema: S) =>
  Effect.gen(function*() {
    if (!existsSync(path)) return undefined
    const { parseYaml } = yield* Effect.promise(() => import("../schema/codec.ts"))
    const content = yield* Effect.try({
      try: () => readFileSync(path, "utf8"),
      catch: (error) => new Unavailable({ needs: path, says: String(error) })
    })
    const wrong = (why: string) =>
      new Unavailable({ needs: path, says: `${why}. Correct that file, or remove it if it is empty, and repeat this` })
    const value = yield* Effect.fromResult(parseYaml(content)).pipe(Effect.mapError(({ says }) => wrong(says)))
    return yield* Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError((error) => wrong(error.message)))
  })

/** The chat that is registered in the folder of a controller. */
export const chatRegisteredIn = (folder: string) =>
  Effect.map(readYaml(join(folder, "controller.yaml"), ControllerFile), (file) => file?.chat ?? undefined)

const upFrom = (folder: string): ReadonlyArray<string> => {
  const above = dirname(folder)
  return above === folder ? [folder] : [folder, ...upFrom(above)]
}

/** A folder of this computer has one path, whatever link it was named with. One that is not there stays as it was written. */
const real = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** A project has `mstack.yaml` in its base, or the folder `.mstack/state` that the first program makes. */
const isProject = (folder: string) => existsSync(join(folder, "mstack.yaml")) || existsSync(join(folder, ".mstack", "state"))

class NoProjectHere extends Misused {}

/** An unknown --project or an ambiguous portfolio still needs a correction. */
export const projectIfHere = Effect.flatMap(Place, ({ project }) =>
  project.pipe(Effect.catchIf((error) => error instanceof NoProjectHere, () => Effect.undefined)))

// Keep project selection failed for CallLog so it uses the machine, not the rejected project's store.
class InitHasMstack extends Misused {}

const hasMstackAt = (path: string) => new InitHasMstack({ says: `${path} has mstack already` })

export const selectedForInit = Effect.flatMap(Place, ({ project }) => project.pipe(
  Effect.catchTag("Misused", (error) => Effect.gen(function*() {
    if (error instanceof NoProjectHere) return undefined
    if (error instanceof InitHasMstack) return yield* new Refused({
      rule: "has-mstack",
      says: error.says,
      satisfy: "Choose the project's own worktree with `--project`, or use a separate Git repository"
    })
    return yield* error
  }))
))

const localGit = Effect.flatMap(Effect.promise(() => import("../../platform/git.ts")), ({ layer }) => Git.pipe(Effect.provide(layer)))

const inside = (parent: string, child: string) => {
  const path = relative(parent, child)
  return path !== "" && !isAbsolute(path) && path.split(sep)[0] !== ".."
}

const cannotPlaceRecords = (root: string) => new Unavailable({
  needs: root,
  says: "the owner of the shared Git records cannot be verified"
})

const worktreePath = (lines: ReadonlyArray<string>) => {
  const first = lines[0]
  if (!first?.startsWith("worktree ") || lines.some((line) => line.startsWith("prunable"))) return undefined
  const path = first.slice("worktree ".length)
  if (!isAbsolute(path)) return undefined
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

const refuseForeignRecords = Effect.fnUntraced(function*(git: Git["Service"], root: string) {
  if ((yield* git.resolve(root, recordsRef)) === undefined) return
  const trees = (yield* git.run(root, ["worktree", "list", "--porcelain", "-z"]))
    .split("\0\0").filter(Boolean).map((entry) => entry.split("\0"))
  if (!trees.some((tree) => worktreePath(tree) === root)) return yield* cannotPlaceRecords(root)
  if (trees.length === 1) return

  const [records, ...others] = trees.filter((tree) => tree.includes(`branch ${recordsRef}`))
  const checkout = records === undefined ? undefined : worktreePath(records)
  if (checkout === undefined || others.length !== 0) return yield* cannotPlaceRecords(root)
  if (checkout === recordsFolder(root)) return
  const owner = dirname(dirname(checkout))
  if (checkout === recordsFolder(owner) && trees.some((tree) => worktreePath(tree) === owner) && isProject(owner)) {
    return yield* hasMstackAt(owner)
  }
  return yield* cannotPlaceRecords(root)
})

const repositoryHere = Effect.fnUntraced(function*(folder: string, marker: string | undefined) {
  const git = yield* localGit
  const root = yield* git.root(folder)
  if (root === undefined) return marker
  const child = real(root)
  if (marker !== undefined && inside(marker, child)) {
    const managed = real(join(marker, ".mstack"))
    if (child === managed || inside(managed, child)) return yield* hasMstackAt(marker)
  }
  yield* refuseForeignRecords(git, child)
  if (marker === undefined || !inside(marker, child)) return marker

  const commonDir = (at: string) => Effect.map(git.run(at, ["rev-parse", "--path-format=absolute", "--git-common-dir"]), (path) => real(path.replace(/\n$/, "")))
  const common = yield* commonDir(child)
  const outer = yield* git.root(marker)
  if (outer !== undefined && common === (yield* commonDir(outer))) return yield* hasMstackAt(marker)
  if (!inside(child, common)) return yield* cannotPlaceRecords(child)
  return child
})

export interface Asked {
  readonly folder: string
  readonly project: string | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  readonly forInit?: boolean
}

export const findPlace = Effect.fnUntraced(function*({ env, folder, project: asked, forInit = false }: Asked) {
  const mstackHome = join(env["HOME"] ?? homedir(), ".mstack")

  const projects = yield* Effect.cached(
    readYaml(join(mstackHome, "projects.yaml"), KnownProjects).pipe(
      Effect.map((file): ReadonlyArray<Project> =>
        (file?.projects ?? []).map((one) => ({
          name: one.name,
          path: (one.host ?? null) === null ? real(one.path) : one.path,
          host: one.host ?? null,
          controller: typeof one.controller === "string" ? real(one.controller) : undefined
        }))
      )
    )
  )

  const fromFolder = Effect.fnUntraced(function*(given: string, host: string | null, controller?: string) {
    const path = host === null ? real(given) : given
    const known = (yield* projects).find((one) => one.path === path && one.host === host)
    return known ?? { name: basename(path), path, host, controller }
  })

  const named = Effect.fnUntraced(function*(name: string, resolveRepository = false) {
    const known = (yield* projects).find((one) => one.name === name)
    if (known !== undefined) return known
    const path = resolve(folder, name)
    if ((isAbsolute(name) || name.startsWith(".") || name.includes("/")) && existsSync(path)) {
      if (resolveRepository) {
        const root = yield* (yield* localGit).root(path)
        if (root !== undefined) return yield* fromFolder(root, null)
      }
      return yield* fromFolder(path, null)
    }
    const names = (yield* projects).map((one) => one.name)
    return yield* new Misused({
      says: `there is no project \`${name}\`. ${names.length === 0 ? "None is known here" : `The ones that are known: ${names.join(", ")}`}`
    })
  })

  const controller = yield* Effect.cached(Effect.gen(function*() {
    const at = upFrom(folder).find((one) => existsSync(join(one, "controller.yaml")))
    if (at === undefined) return undefined
    const file = yield* readYaml(join(at, "controller.yaml"), ControllerFile)
    if (file === undefined) return undefined
    const its: ReadonlyArray<Project> = file.projects !== undefined
      ? yield* Effect.forEach(file.projects, (name) =>
        named(name).pipe(Effect.mapError((error) => new Unavailable({ needs: join(at, "controller.yaml"), says: error.message }))))
      : typeof file.project === "string"
      ? [yield* fromFolder(file.project, file.host ?? null, at)]
      : []
    return {
      folder: at,
      chat: file.chat ?? undefined,
      projects: its,
      isPortfolio: file.projects !== undefined
    } satisfies ControllerFolder
  }))

  const checkSelected = Effect.fnUntraced(function*(selected: Project) {
    if (forInit && selected.host === null) {
      const git = yield* localGit
      const root = yield* git.root(selected.path)
      if (root !== undefined) yield* refuseForeignRecords(git, real(root))
    }
    return selected
  })

  const project = yield* Effect.cached(Effect.gen(function*() {
    if (asked !== undefined) return yield* checkSelected(yield* named(asked, forInit))
    const its = yield* controller
    if (its !== undefined) {
      const [first, ...others] = its.projects
      if (first !== undefined && others.length === 0) return yield* checkSelected(first)
      const Missing = first === undefined && !forInit ? NoProjectHere : Misused
      return yield* new Missing({
        says: `this folder has ${its.projects.length} projects. Say which one: --project <name>, with one of ${
          its.projects.map((one) => one.name).join(", ")
        }`
      })
    }
    const here = forInit ? real(folder) : folder
    const at = upFrom(here).find(isProject)
    const selected = forInit ? yield* repositoryHere(here, at) : at
    if (selected !== undefined) return yield* fromFolder(selected, null)
    return yield* new NoProjectHere({ says: "there is no project in this folder. Go to it, or give --project <name or path>" })
  }).pipe(Effect.catchTag("GitRefused", (error) => new Unavailable({ needs: "the Git repository", says: error.message }))))

  return Place.of({ project, projects, controller, folder, mstackHome, env })
})
