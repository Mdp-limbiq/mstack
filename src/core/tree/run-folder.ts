import { Clock, Effect, Option } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { sessionVariable, writeSessionMark } from "../program/caller.ts"
import { openTo } from "../capabilities/room.ts"
import { copyNpmrc, globalConfig, userConfig } from "../infrastructure/npmrc.ts"
import { Unavailable } from "../schema/errors.ts"
import { Text, Uuid } from "../schema/ids.ts"
import type { PortBase } from "../schema/ids.ts"
import type { Locks, Processes } from "../services/platform.ts"
import type { RecordsError } from "../services/records.ts"
import type { ProjectStore } from "../services/store.ts"
import type { Sandbox } from "../services/tree.ts"
import type { Where } from "./folder.ts"

// The folder of one run: a clone, a home and a temporary folder that nobody else has. It is deleted at the end.

/** Who writes the commits that mstack makes. */
export const mstackAuthor = { name: "mstack", email: "mstack@localhost" }

export interface Tools extends Where {
  readonly store: ProjectStore
  readonly processes: Processes["Service"]
  readonly locks: Locks["Service"]
  readonly sandbox: Sandbox["Service"] | undefined
  /** `~/.mstack`. */
  readonly mstackHome: string
  /** The file of a token that can only read the private packages of the project, if it has them. Only `prepare` gets it. */
  readonly packages: Effect.Effect<string | undefined, Unavailable | RecordsError>
  /** Of whoever started mstack. Only a few of them go on. */
  readonly env: Readonly<Record<string, string | undefined>>
}

/** The first of its ten ports. */
export type Port = typeof PortBase.Type

/** What a run is of: a commit as it is, or the tree of its merge with the base, that has no commit. */
export type Target =
  | { readonly _tag: "Commit"; readonly commit: string; readonly tree: string }
  | { readonly _tag: "Merged"; readonly parents: readonly [base: string, commit: string]; readonly tree: string }

export interface RunFolder {
  readonly id: Uuid
  readonly clone: string
  readonly home: string
  readonly temporary: string
}

export const workspacesOf = (project: string) => join(project, ".mstack", "workspaces")

/** The name is short because a socket in its temporary folder has to fit in 104 letters. */
const nameOf = (id: Uuid) => `check-${id.slice(0, 8)}`

/** A folder that was just made may not have its lock yet. */
const leftAfter = 60_000

/** The folders of runs that were killed go, with what they left running. The lock says that nobody has them. */
export const removeLeft = Effect.fnUntraced(function*({ files, locks, processes, project, store }: Tools) {
  const workspaces = workspacesOf(project)
  if ((yield* files.info(workspaces)) === undefined) return
  const names = (yield* files.list(workspaces)).filter((name) => /^check-[0-9a-f]{8}$/.test(name))
  yield* Effect.forEach(names, Effect.fnUntraced(function*(name) {
    const folder = join(workspaces, name)
    const info = yield* files.info(folder)
    if (info === undefined || (yield* Clock.currentTimeMillis) - Date.parse(info.modifiedAt) < leftAfter) return
    yield* locks.tryHold(join(folder, "lock"))
    const left = (yield* store.rows("process", { purpose: "check", state: { not: "ended" } })).find(({ id }) => nameOf(id) === name)
    if (left !== undefined) {
      if (left.pid !== null && left.pid_started_at !== null) {
        yield* processes.endGroup({ pid: left.pid, startedAt: left.pid_started_at })
      }
      yield* store.transaction((tx) => tx.update("process", { id: left.id }, { state: "ended" }))
    }
    yield* files.remove(folder)
  }, (one) => one.pipe(Effect.scoped, Effect.catchTag("Locked", () => Effect.void))), { discard: true })
})

/** A clone at the target, that lasts as long as the scope. Git runs in it only now, before anything of the change does. */
export const makeRunFolder = Effect.fnUntraced(function*({ files, git, locks, project }: Tools, target: Target) {
  const id = Uuid.make(randomUUID())
  const root = join(workspacesOf(project), nameOf(id))
  yield* Effect.acquireRelease(files.makeFolder(root, 0o700), () => Effect.ignore(files.remove(root)))
  yield* locks.tryHold(join(root, "lock")).pipe(
    Effect.catchTag("Locked", ({ path }) => Effect.fail(new Unavailable({ needs: path, says: "another run has it" })))
  )
  const folder: RunFolder = { id, clone: join(root, "clone"), home: join(root, "home"), temporary: join(root, "tmp") }
  yield* Effect.forEach([folder.home, folder.temporary], (one) => files.makeFolder(one, 0o700), { discard: true })
  yield* files.write(
    join(folder.home, ".gitconfig"),
    `[user]\n\tname = ${mstackAuthor.name}\n\temail = ${mstackAuthor.email}\n[init]\n\tdefaultBranch = main\n`
  )
  yield* git.cloneLocal(project, folder.clone)
  const commit = target._tag === "Commit" ? target.commit : yield* git.commitTree(folder.clone, {
    tree: target.tree,
    parents: target.parents,
    message: "The change merged with the base, to check it",
    author: mstackAuthor
  })
  yield* git.checkout(folder.clone, commit)
  return folder
})

export interface Ran {
  /** Null when its time ran out. */
  readonly exitCode: number | null
  readonly seconds: number
  /** The most memory that it used, in bytes. */
  readonly peak: number
}

/** What a program of the project gets of the environment of mstack. */
export const passedOn = ["PATH", "LANG", "LC_ALL", "TZ", "USER", "LOGNAME"]

/** One command of `mstack.yaml` in that folder. It writes there and nowhere else, and gets no key of anybody. */
export const runIn = Effect.fnUntraced(function*(
  { env, files, mstackHome, processes, project, sandbox, store }: Tools,
  folder: RunFolder,
  { command, log, minutes, packages, portBase }: {
    readonly command: string
    readonly log: string
    readonly minutes: number
    readonly portBase: Port | undefined
    readonly packages?: string | undefined
  }
) {
  const npmrc = yield* copyNpmrc(files, { mstackHome })
  const marker = Text.make(writeSessionMark({ session: folder.id, address: "check", project }))
  const shell = ["sh", "-c", command] as const
  const [program, ...args] = sandbox === undefined ? shell : yield* Effect.map(
    sandbox.confine(shell, [folder.clone, folder.home, folder.temporary]),
    (confined) => openTo([confined.program, ...confined.args], { key: packages })
  )
  yield* store.transaction((tx) =>
    tx.put("process", {
      id: folder.id,
      purpose: "check",
      session: null,
      marker,
      pid: null,
      pid_started_at: null,
      group: null,
      state: "starting"
    })
  )
  return yield* Effect.gen(function*() {
    const started = yield* Clock.currentTimeMillis
    const running = yield* processes.start(program, args, {
      cwd: folder.clone,
      cleanEnv: true,
      env: {
        ...Object.fromEntries(passedOn.flatMap((name) => env[name] === undefined ? [] : [[name, env[name]]])),
        HOME: folder.home,
        TMPDIR: folder.temporary,
        GIT_CONFIG_NOSYSTEM: "1",
        ...(packages === undefined ? { [userConfig]: npmrc } : { [userConfig]: packages, [globalConfig]: npmrc }),
        [sessionVariable]: marker,
        ...(portBase === undefined ? {} : { MSTACK_PORT_BASE: String(portBase) })
      },
      logTo: log
    })
    yield* store.transaction((tx) =>
      tx.update("process", { id: folder.id }, {
        pid: running.pid,
        pid_started_at: running.startedAt,
        group: running.group,
        state: "running"
      })
    )
    const peak = yield* processes.watchPeakMemory(running.pid)
    const exitCode = yield* Effect.timeoutOption(running.exitCode, `${minutes} minutes`)
    // What it left running could still write in the folder that is looked at next
    yield* running.end
    const ended = yield* Clock.currentTimeMillis
    return { exitCode: Option.getOrNull(exitCode), seconds: (ended - started) / 1000, peak: yield* peak } satisfies Ran
  }).pipe(
    Effect.scoped,
    Effect.ensuring(Effect.ignore(store.transaction((tx) => tx.update("process", { id: folder.id }, { state: "ended" }))))
  )
})
