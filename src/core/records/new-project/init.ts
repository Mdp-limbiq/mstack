import { Effect, Result } from "effect"
import type { Schema } from "effect"
import { join } from "node:path"
import type { Caller } from "../../program/caller.ts"
import { firstLeakRunbook } from "../../infrastructure/leak-runbook.ts"
import { Place } from "../../program/place.ts"
import { editYaml, printYaml } from "../../schema/codec.ts"
import { Refused, Unavailable } from "../../schema/errors.ts"
import { ProjectName } from "../../schema/ids.ts"
import { checkYamlFile, printYamlFile, readYamlFile, yamlFiles } from "../../schema/machine/index.ts"
import type { YamlFile } from "../../schema/machine/index.ts"
import { productLines } from "../../schema/records/project.ts"
import { Files, Git } from "../../services/platform.ts"
import { bringCheckout } from "../checkout.ts"
import { holdLock } from "../lock.ts"
import { machineLock, readOpened } from "../machine-files.ts"
import type { Opened } from "../machine-files.ts"
import { accountOf, poolsOf } from "../opened.ts"
import { recordsBranch, recordsRef } from "../places.ts"
import { makePush } from "../push.ts"
import { isFaulty, together } from "../refusals.ts"
import { accountFaults, tableFaults } from "../roles-table.ts"
import { today } from "../write.ts"
import { firstRow, refuseNoAccount, takeTheirs, withTaken } from "./accounts.ts"
import { findControllerFolder, makeControllerFolder } from "./controller-folder.ts"
import { firstRecords, readFirstProject, slugOf } from "./first-records.ts"
import { firstMstackYaml } from "./product-file.ts"
import { findNewProject, firstSubject } from "./where.ts"

/** Who the owner is for git, in this repository. */
const readPerson = Effect.fnUntraced(function*(repository: string) {
  const git = yield* Git
  const setting = (name: string, otherwise: string) =>
    git.run(repository, ["config", "--get", name]).pipe(
      Effect.map((text) => text.trim() || otherwise),
      Effect.catchTag("GitRefused", () => Effect.succeed(otherwise))
    )
  return { name: yield* setting("user.name", "mstack"), email: yield* setting("user.email", "init@mstack.invalid") }
})

/** Its own name if it was known already, or the first one that no other project has. */
const nameFor = ({ projects: { projects } }: Opened, wanted: string, repository: string): ProjectName => {
  const known = projects.find(({ host, path }) => host === null && path === repository)
  if (known !== undefined) return known.name
  const isFree = (name: string) => !projects.some((one) => one.name === name)
  for (let at = 1;; at++) {
    const name = at === 1 ? wanted : `${wanted}-${at}`
    if (isFree(name)) return ProjectName.make(name)
  }
}

const writeMachineFile = Effect.fnUntraced(function*<S extends Schema.Codec<unknown, unknown>>(file: YamlFile<S>, value: S["Type"]) {
  const { mstackHome } = yield* Place
  const [fault] = checkYamlFile(file, value, yield* today)
  if (fault !== undefined) return yield* new Unavailable({ needs: join(mstackHome, file.name), says: fault.message })
  yield* (yield* Files).write(join(mstackHome, file.name), yield* Effect.fromResult(printYamlFile(file, value)))
})

/** `.git/info/exclude`: git never sees `.mstack`, and no file of the project changes for it. */
const hideFolder = Effect.fnUntraced(function*(repository: string) {
  const files = yield* Files
  const path = (yield* (yield* Git).run(repository, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"])).trim()
  const text = (yield* files.readIfThere(path)) ?? ""
  if (text.split("\n").includes(".mstack/")) return
  yield* files.append(path, `${text === "" || text.endsWith("\n") ? "" : "\n"}.mstack/\n`)
})

type NewProject = Effect.Success<ReturnType<typeof findNewProject>>

/**
 * The text of `mstack.yaml`. One that is there from an `init` that was stopped may have been changed since, and then it
 * is the one that counts. If git was writing it, it may have only its start.
 */
const productText = Effect.fnUntraced(function*({ left, repository }: NewProject, first: string) {
  if (left === undefined || first.startsWith(left)) return first
  const day = yield* today
  const [fault] = Result.match(readYamlFile(yamlFiles.mstack, left), {
    onFailure: (error) => [error],
    onSuccess: (value) => checkYamlFile(yamlFiles.mstack, value, day)
  })
  if (fault === undefined) return left
  return yield* new Refused({
    rule: "has-mstack",
    says: `${join(repository, yamlFiles.mstack.name)} is there, in no commit, and it is wrong: ${fault.says}`,
    satisfy: `${fault.satisfy}. Or take it out, and call this again`
  })
})

/** One commit with the file, on a base that may have none yet. What a person did not commit stays as it is. */
const commitProductFile = Effect.fnUntraced(function*({ base, head, left, repository }: NewProject, content: string) {
  const git = yield* Git
  const { name: path } = yamlFiles.mstack
  const tree = yield* git.editTree(repository, head ?? null, [{ path, content }])
  const commit = yield* git.commitTree(repository, {
    tree,
    parents: head === undefined ? [] : [head],
    message: "Start mstack in this project",
    author: yield* readPerson(repository)
  })
  // Git does not step on a file that it does not know, though it is the same one
  if (head === undefined || left !== undefined) {
    yield* (yield* Files).write(join(repository, path), content, 0o644)
    yield* git.run(repository, ["update-index", "--add", "--", path])
  }
  if (head === undefined) {
    if (yield* git.updateRef(repository, `refs/heads/${base}`, commit, null)) return
  } else if ((yield* git.fastForward(repository, commit))._tag === "Moved") return
  return yield* new Unavailable({ needs: base, says: "somebody committed in it meanwhile. Call this again" })
})

/** The branch and its folder. A half made one of an earlier call is made again. */
const startRecords = Effect.fnUntraced(function*({ records, repository }: NewProject, files: ReadonlyArray<{ readonly path: string; readonly content: string }>) {
  const git = yield* Git
  const tree = yield* git.editTree(repository, null, files)
  const commit = yield* git.commitTree(repository, { tree, parents: [], message: firstSubject, author: yield* readPerson(repository) })
  if (!(yield* git.updateRef(repository, recordsRef, commit, records ?? null))) {
    return yield* new Unavailable({ needs: recordsBranch, says: "another program is making it" })
  }
  yield* bringCheckout(repository)
})

/** Without its row the general CTO cannot start, and nobody else writes the table afterwards. */
const noRow = (pools: ReadonlyArray<string>) => new Refused({
  rule: "record-schema",
  says: "`roles` has no row for the general CTO, and the first pool of the project does not say its models",
  satisfy: `Write it in \`roles\`: general-cto: { model: <one of \`mstack account list\`>, effort: high, pool: ${pools[0] ?? "<pool>"} }`
})

/**
 * Starts mstack in a project. Everything is looked at before anything is written, and `mstack.yaml` is written last, so
 * that one that was stopped is done whole by calling it again.
 */
export const initProject = Effect.fnUntraced(function*(text: string, caller: Caller) {
  const { mstackHome } = yield* Place
  const git = yield* Git
  const found = yield* findNewProject(caller)
  const { base, repository } = found
  const remotes = (yield* git.run(repository, ["remote"])).split("\n").filter((one) => one !== "")
  const { project, push } = yield* readFirstProject(text, remotes)
  const wanted = slugOf(project.name)
  if (wanted === undefined) {
    return yield* new Refused({ rule: "record-schema", says: "`name` has no letter that a command can take", satisfy: "Give it a name with letters or numbers of the Latin alphabet" })
  }

  // The two files are read and written under their locks, always in this order
  yield* holdLock(machineLock(mstackHome, yamlFiles.accounts))
  yield* holdLock(machineLock(mstackHome, yamlFiles.projects))
  const before = yield* readOpened
  const name = nameFor(before, wanted, repository)
  const none = refuseNoAccount(before, name)
  if (none !== undefined) return yield* none
  const taken = yield* Effect.fromResult(takeTheirs(before, name))
  const opened: Opened = { ...before, accounts: withTaken(before.accounts, name, taken) }

  const isSettled = project.roles["general-cto" as keyof typeof project.roles] !== undefined
  const row = isSettled ? undefined : firstRow(opened, name)
  if (!isSettled && row === undefined) return yield* noRow(poolsOf(opened, name))
  const whole = row === undefined ? project : { ...project, roles: { ...project.roles, "general-cto": row } }
  const faults = yield* Effect.fromResult(tableFaults(opened, name, undefined, whole))
  if (isFaulty(faults)) return yield* together(faults)
  // The ones that no row names yet are open too, and the owner chooses among them
  const accounts = poolsOf(opened, name).flatMap((pool) => accountOf(opened, name, pool) ?? [])
  const others = yield* Effect.fromResult(accountFaults(opened, name, accounts))
  if (isFaulty(others)) return yield* together(others)

  const known = before.projects.projects.find((one) => one.name === name)
  const folder = yield* findControllerFolder(repository, known?.controller ?? null)
  const product = yield* firstMstackYaml(repository, base, push)
  // The two of them are there from the first day, also the one that nobody knows yet
  const first = { ...product.yaml, checks: { quick: null, ...product.yaml.checks } }
  const textToKeep = yield* productText(found, printYaml(first))
  const { merge, serve } = yield* Effect.fromResult(readYamlFile(yamlFiles.mstack, textToKeep))
  // An interrupted init may have left a remote that the owner did not choose this time.
  const productFile = merge.push === push ? textToKeep : yield* Effect.fromResult(editYaml(textToKeep, { merge: { push } }))

  const leak = yield* firstLeakRunbook(yield* today)

  yield* hideFolder(repository)
  yield* startRecords(found, [...firstRecords(whole), leak])
  yield* makeControllerFolder(folder, repository)
  if (taken.length > 0) yield* writeMachineFile(yamlFiles.accounts, opened.accounts)
  yield* writeMachineFile(yamlFiles.projects, {
    ...before.projects,
    projects: [...before.projects.projects.filter((one) => one.name !== name), { name, path: repository, host: null, controller: folder }]
  })
  yield* commitProductFile(found, productFile)
  // It goes on when this ends
  if (push !== "none") yield* yield* makePush(repository)

  return {
    project: name as string,
    written: [
      `mstack.yaml, in one commit of ${base}`,
      `${recordsBranch}: the project, ${productLines(project).length === 1 ? "one line" : `${productLines(project).length} lines`} and the one of the infrastructure, one milestone, and what is done when a credential leaks (runbooks/leak.md). It is in .mstack/records to read`,
      ...(row === undefined ? [] : [`project.yaml: the general CTO starts with ${row.model}, of the pool ${row.pool}. The owner can change it`]),
      ...taken.map(({ account, instead, provider }) => `accounts.yaml: this project uses ${account} of ${provider}, as the others do, and not ${instead}: only one works at once`),
      `${folder}: the folder of its controller`,
      `${join(mstackHome, yamlFiles.projects.name)}: ${name}`
    ],
    missing: [
      ...product.missing,
      ...(push === "none" && remotes.length > 0 ? [`mstack.yaml, merge.push: nothing is pushed to ${remotes.join(", ")} until the owner names a remote here`] : []),
      ...(serve === undefined ? [] : ["mstack.yaml, serve: a role can read what the product reads, so the keys that its command brings have to be test keys"]),
      `a chat as its controller: open one in ${folder}, and run \`mstack controller here\``
    ]
  }
}, Effect.scoped)
