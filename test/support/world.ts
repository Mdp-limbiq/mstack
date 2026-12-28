import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { printYaml } from "../../src/core/schema/codec.ts"
import { canonical, sha256 } from "../../src/core/schema/hash.ts"
import type { MstackYaml } from "../../src/core/schema/records/mstack-yaml.ts"
import type { Project } from "../../src/core/schema/records/project.ts"
import { Files, Git, Processes } from "../../src/core/services/platform.ts"
import type { TreeEdit } from "../../src/core/services/platform.ts"
import { addWorktree, createOrphanBranch } from "../../src/platform/git-steps.ts"

export const person = { name: "Owner", email: "owner@example.com" }
export const recordsBranch = "mstack/records"

type Contents = Readonly<Record<string, string | null>>

export const defaultMstackYaml: typeof MstackYaml.Encoded = {
  format: "2.0",
  base: "main",
  checks: { quick: "sh check.sh quick", full: "sh check.sh full", timeout_minutes: 5 },
  judges: ["check.sh"],
  product: ["command"],
  documents: ["docs/", "README.md"],
  ignore_paths: ["docs/"],
  merge: { push: "none" }
}

export const defaultProject: typeof Project.Encoded = {
  format: "2.0",
  rev: 1,
  name: "Facturas",
  goal: "Que un estudio contable facture sin errores de fecha.",
  reality_test: "Tres estudios la usan un mes sin pedir ayuda.",
  level: "pilot",
  owner_language: "es",
  lines: ["web", "infrastructure"],
  roles: {
    "general-cto": { model: "model-a", effort: "high", pool: "main" },
    "infrastructure-cto": { model: "model-a", effort: "high", pool: "main" },
    "line-cto": { model: "model-a", effort: "medium", pool: "main" },
    writer: { model: "model-a", effort: "high", pool: "main" },
    reviewer: { model: "model-b", effort: "high", pool: "main" }
  },
  limits: { open_changes: "none" },
  retention_days: 90
}

/** What the infrastructure CTO leaves in its first wake. */
export const infrastructureState = (header: object = {}): string =>
  `---\n${printYaml({ format: "2.0", rev: 1, stage: null, moves: [], waits_for_owner: [], promised: [], answered: [], ...header })}---\n` +
  "## Now\nThe page and its database, at one provider.\n## What is under way\nNothing.\n"

/** What the records branch has when a project began to work. */
export const startingRecords = (project: Partial<typeof Project.Encoded> = {}): Readonly<Record<string, string>> => ({
  "project.yaml": printYaml({ ...defaultProject, ...project }),
  "milestones.yaml": printYaml({
    format: "2.0",
    rev: 1,
    milestones: [{
      id: "m1",
      title: "Se puede facturar",
      state: "open",
      done_when: ["Una factura sale con su fecha"],
      evidence: null,
      lesson: null
    }]
  }),
  "infrastructure/state.md": infrastructureState()
})

const defaultFiles: Contents = {
  "README.md": "# Facturas\n",
  // It fails when a file named `broken` exists, so a test decides with a commit whether the checks pass.
  "check.sh": "if [ -e broken ]; then echo \"the $1 checks fail: $(cat broken)\"; exit 1; fi\necho \"the $1 checks pass\"\n",
  "src/dates.txt": "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n",
  "docs/use.md": "How to use it\n"
}

export interface WorldOptions {
  readonly mstackYaml?: Partial<typeof MstackYaml.Encoded>
  readonly project?: Partial<typeof Project.Encoded>
  /** Files of the base, over the ones that are always there. `null` takes one out. */
  readonly files?: Contents
  /** Files of the records branch, over `project.yaml` and `milestones.yaml`. */
  readonly records?: Contents
  /** A project where mstack never was: no `mstack.yaml`, no records and no `.mstack`. */
  readonly bare?: boolean
  /**
   * The folder where the world is made, instead of the temporary one of the system. Every session of dsh can write in
   * `/tmp` and in `TMPDIR`, so a test of its sandbox needs a world that is somewhere else. `outsideTemporary` is one.
   */
  readonly inside?: string
}

/** A folder that git ignores in this repository, and that no sandbox opens by itself. */
export const outsideTemporary = join(import.meta.dirname, "../../build/worlds")

const edits = (contents: Contents): ReadonlyArray<TreeEdit> =>
  Object.entries(contents).map(([path, content]) => ({ path, content }))

const put = (folder: string, contents: Contents) =>
  Effect.flatMap(Files, (files) =>
    Effect.forEach(Object.entries(contents), ([path, content]) =>
      content === null ? files.remove(join(folder, path)) : files.write(join(folder, path), content, 0o644), {
      discard: true
    }))

/** With the settings of the home of a world, and with none of whoever runs the tests. */
const settings = `[user]\n\tname = ${person.name}\n\temail = ${person.email}\n[init]\n\tdefaultBranch = main\n`
const asPerson = ["-c", `user.name=${person.name}`, "-c", `user.email=${person.email}`]

/** The repository of a world, as `makeWorld` says it. */
const makeProject = Effect.fnUntraced(function*(project: string, { bare, files: own, mstackYaml, project: record, records }: WorldOptions) {
  const files = yield* Files
  const git = yield* Git
  yield* files.makeFolder(project, 0o700)
  yield* git.run(project, ["init", "--quiet", "--initial-branch=main"])
  const first: Contents = {
    ...defaultFiles,
    ...(bare ? {} : { "mstack.yaml": printYaml({ ...defaultMstackYaml, ...mstackYaml }) }),
    ...own
  }
  yield* put(project, Object.fromEntries(Object.entries(first).filter(([, content]) => content !== null)))
  yield* git.run(project, ["add", "--all"])
  yield* git.run(project, [...asPerson, "commit", "--quiet", "--allow-empty", "-m", "Start the project"])
  if (bare) return
  yield* files.append(join(project, ".git", "info", "exclude"), ".mstack/\n")
  yield* files.makeFolder(join(project, ".mstack", "state"), 0o700)
  yield* files.makeFolder(join(project, ".mstack", "workspaces"), 0o700)
  yield* createOrphanBranch(project, recordsBranch, {
    files: edits({ ...startingRecords(record), ...records }).filter((edit) => edit.content !== null),
    message: "Start the records",
    author: person
  })
  yield* addWorktree(project, recordsBranch, join(project, ".mstack", "records"))
})

/** The checkout of the records and its repository name each other by their whole path. */
const joinRecords = Effect.fnUntraced(function*(project: string) {
  const files = yield* Files
  const records = join(project, ".mstack", "records")
  const its = join(project, ".git", "worktrees", "records")
  yield* files.write(join(records, ".git"), `gitdir: ${its}\n`, 0o644)
  yield* files.write(join(its, "gitdir"), `${join(records, ".git")}\n`, 0o644)
})

/**
 * Many worlds start with the same project. The first one makes it with git, in the folder that `templates.ts` opens for
 * the whole run, and the rest copy it.
 */
const copyProject = Effect.fnUntraced(function*(project: string, options: WorldOptions) {
  const files = yield* Files
  const git = yield* Git
  const templates = process.env["MSTACK_TEST_TEMPLATES"]
  if (templates === undefined) return yield* makeProject(project, options)
  const { inside: _, ...what } = options
  const template = join(templates, sha256(canonical(what)))
  if ((yield* files.info(template)) === undefined) {
    const mine = `${template}.${randomUUID()}`
    yield* makeProject(mine, options)
    // Another file of tests may have made it at the same time, and either one serves
    yield* files.rename(mine, template).pipe(Effect.catchTag("FileFailed", (error) =>
      Effect.flatMap(files.info(template), (info) => info === undefined ? Effect.fail(error) : files.remove(mine))))
  }
  yield* files.copyFolder(template, project)
  if (!options.bare) yield* joinRecords(project)
  // The files are other ones for the index, though they say the same
  yield* Effect.forEach(options.bare ? [project] : [project, join(project, ".mstack", "records")], (folder) =>
    git.run(folder, ["update-index", "-q", "--refresh"]), { concurrency: 2, discard: true })
})

/**
 * A computer with nothing but one project: a home, the repository of the project with its base checked out,
 * `mstack.yaml`, and the records on their branch in `.mstack/records`. When the scope closes, every program that was
 * started with `env` ends and every folder is removed.
 *
 * Its path has a space, as the one of a person's project may. What fails for that is a fault of mstack.
 */
export const makeWorld = Effect.fnUntraced(function*(options: WorldOptions = {}) {
  const files = yield* Files
  const git = yield* Git
  const processes = yield* Processes

  const id = randomUUID()
  const { inside } = options
  const root = inside === undefined
    ? yield* files.temporaryFolder("mstack world ")
    : yield* Effect.acquireRelease(
      Effect.gen(function*() {
        yield* files.makeFolder(inside)
        const folder = join(yield* files.real(inside), `mstack world ${id.slice(0, 8)}`)
        yield* files.makeFolder(folder, 0o700)
        return folder
      }),
      (folder) => Effect.ignore(files.remove(folder))
    )
  yield* Effect.addFinalizer(() =>
    processes.withMarker("MSTACK_TEST_WORLD", id).pipe(
      Effect.flatMap(Effect.forEach((left) => processes.endGroup(left, 0))),
      Effect.ignore
    )
  )

  const home = join(root, "home")
  const project = join(root, "project")
  const records = join(project, ".mstack", "records")
  const temporary = join(root, "tmp")
  yield* Effect.forEach([home, temporary], (folder) => files.makeFolder(folder, 0o700))
  yield* files.write(join(home, ".gitconfig"), settings)

  /** The whole environment of a program of this world. Give it with `cleanEnv: true`. */
  const env: Readonly<Record<string, string>> = {
    PATH: process.env["PATH"] ?? "/usr/bin:/bin",
    HOME: home,
    TMPDIR: temporary,
    LANG: "en_US.UTF-8",
    TZ: "UTC",
    GIT_CONFIG_NOSYSTEM: "1",
    MSTACK_TEST_WORLD: id
  }

  /** Runs git as the owner would in a terminal, with the settings of this home. */
  const asOwner = (folder: string, ...args: ReadonlyArray<string>) =>
    Effect.map(git.run(folder, args, { env: { ...env, GIT_CONFIG_GLOBAL: join(home, ".gitconfig") } }), (text) => text.trim())

  const putIn = (folder: string, contents: Contents) => Effect.provideService(put(folder, contents), Files, files)

  const commitIn = (folder: string) => (contents: Contents, message = "Change some files") =>
    Effect.gen(function*() {
      yield* putIn(folder, contents)
      yield* asOwner(folder, "add", "--all")
      yield* asOwner(folder, "commit", "--quiet", "--allow-empty", "-m", message)
      return yield* asOwner(folder, "rev-parse", "HEAD")
    })

  yield* copyProject(project, options)
  const base = yield* asOwner(project, "rev-parse", "main")
  if (!options.bare) {
    yield* files.write(
      join(home, ".mstack", "projects.yaml"),
      printYaml({ format: "2.0", projects: [{ name: "facturas", path: project, host: null, controller: null }] })
    )
  }

  /**
   * A change as it is when its writer has handed it over: one commit on the base, in `refs/mstack/changes/<name>`, and
   * no checkout.
   */
  const change = Effect.fnUntraced(function*(name: string, contents: Contents, from = "main") {
    const parent = yield* git.resolve(project, from)
    const tree = yield* git.editTree(project, from, edits(contents))
    const commit = yield* git.commitTree(project, { tree, parents: [parent!], message: `Change ${name}`, author: person })
    yield* git.run(project, ["update-ref", `refs/mstack/changes/${name}`, commit])
    return commit
  })

  /** The clone where a change is written, on its branch, as `open` makes it. */
  const workspace = Effect.fnUntraced(function*(name: string) {
    const folder = join(project, ".mstack", "workspaces", name)
    yield* git.cloneLocal(project, folder)
    yield* git.checkout(folder, "origin/main", { newBranch: `change/${name}` })
    return { folder, commit: commitIn(folder), git: (...args: ReadonlyArray<string>) => asOwner(folder, ...args) }
  })

  return {
    root,
    home,
    mstackHome: join(home, ".mstack"),
    project,
    records,
    state: join(project, ".mstack", "state"),
    temporary,
    env,
    /** The first commit of the base. */
    base,
    git: (...args: ReadonlyArray<string>) => asOwner(project, ...args),
    /** Writes files in the project's folder and commits them on the base, as the owner. `null` removes one. */
    commit: commitIn(project),
    /** The same, in the records branch. */
    commitRecords: commitIn(records),
    /** Writes files in the project's folder and leaves them there. */
    edit: (contents: Contents) => putIn(project, contents),
    change,
    workspace
  }
})

export type World = Effect.Success<ReturnType<typeof makeWorld>>
