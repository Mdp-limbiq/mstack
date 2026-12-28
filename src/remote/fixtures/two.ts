import { Context, Effect, Layer, Stream } from "effect"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { vi } from "vitest"
import { endConnections, host, makeSshServer } from "../../../test/support/ssh.ts"
import type { Caller } from "../../core/program/caller.ts"
import { findPlace } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import type { Project } from "../../core/program/place.ts"
import { version } from "../../core/program/version.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { Remote } from "../../core/services/remote.ts"
import type { RemoteCommand, RemoteOutput } from "../../core/services/remote.ts"
import { MachineStore } from "../../core/services/store.ts"
import { layerMachineStore } from "../../core/state/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import { Forwards } from "../forwards-service.ts"
import layerRemote, { layerForwards } from "../index.ts"

// Two computers for a test of this folder: the owner's one, that is this process with a home of its own, and a server
// with the `sshd` of this computer and an `mstack` that answers what the test says.

export const owner: Caller = { _tag: "Owner", inputIsTerminal: false }
export const chat: Caller = { _tag: "Controller", tool: "claude", chat: "chat-1" }

export interface Answer {
  readonly code?: number
  readonly out?: string
  readonly err?: string
  /** Gives on standard output what came on the standard input. */
  readonly echoes?: boolean
  /** Stays there without an end, until the test ends. */
  readonly hangs?: boolean
  /** Is killed before it does anything: itself, or the shell of the server that runs it. */
  readonly dies?: "mstack" | "shell"
}
export interface Arrived {
  readonly program: string
  readonly args: ReadonlyArray<string>
  readonly id: string
  readonly input: string
  readonly caller: string
  readonly zone: string
  readonly folder: string
}

const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

const mstackThere = fileURLToPath(new URL("mstack.mjs", import.meta.url))

export const makeTwo = Effect.gen(function*() {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "mstack two ")))),
    (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true }))
  )
  const [home, server] = [join(root, "home"), join(root, "server")]
  const project: Project = { name: "facturas", path: "/srv/facturas de ana", host, controller: undefined }
  /** On the same server. */
  const other: Project = { ...project, name: "agenda", path: "/srv/agenda" }
  mkdirSync(join(home, ".mstack"), { recursive: true })
  mkdirSync(join(server, "bin"), { recursive: true })
  writeFileSync(join(home, ".mstack", "projects.yaml"), printYaml({ format: "2.0", projects: [project, other].map(({ name, path }) => ({ name, path, host, controller: null })) }))

  const does = { version } as Record<string, unknown>
  const read = (name: string) => existsSync(join(server, name)) ? readFileSync(join(server, name), "utf8").trim().split("\n") : []
  /** The ones that hang do not know that the connection broke, and nobody else would end them. */
  const hanging = () => read("hanging").map(Number).filter(isAlive)
  yield* Effect.addFinalizer(() =>
    Effect.gen(function*() {
      for (const pid of hanging()) process.kill(pid, "SIGKILL")
      while (hanging().length > 0) yield* Effect.sleep("10 millis")
    }))
  const answers = (more: Readonly<Record<string, Answer | string>>) => {
    Object.assign(does, more)
    writeFileSync(join(server, "answers.json"), JSON.stringify(does))
  }
  answers({})
  const its = join(server, "bin", "mstack")
  const install = () => {
    writeFileSync(its, `#!/bin/sh\nexec '${process.execPath}' '${mstackThere}' "$@"\n`)
    chmodSync(its, 0o755)
  }
  install()

  const ssh = yield* makeSshServer({
    folder: join(root, "ssh"),
    home: server,
    env: { PATH: `${join(server, "bin")}:/usr/bin:/bin`, SERVER_FOLDER: server }
  })
  yield* Effect.acquireRelease(
    Effect.sync(() => vi.stubEnv("PATH", `${ssh.bin}:${process.env["PATH"]}`)),
    () => Effect.sync(() => vi.unstubAllEnvs())
  )
  const mstackHome = join(home, ".mstack")
  yield* Effect.addFinalizer(() => endConnections(mstackHome, ssh.bin))

  const place = yield* findPlace({ folder: home, project: "facturas", env: { HOME: home } })
  const here = Layer.succeed(Place, place)
  const built = yield* Layer.build(
    Layer.mergeAll(layerRemote, layerForwards, Layer.provideMerge(layerMachineStore, layerSystem)).pipe(Layer.provideMerge(here))
  )
  const remote = Context.get(built, Remote)

  /** One command, and all that it gave. */
  const run = Effect.fnUntraced(function*(program: string, args: ReadonlyArray<string> = [], more: Partial<RemoteCommand> = {}) {
    const all = yield* Stream.runCollect(remote.run({
      project,
      program,
      args,
      input: undefined,
      caller: owner,
      requestId: randomUUID(),
      writes: false,
      ...more
    }))
    const text = (tag: "Out" | "Err") => Buffer.concat(all.flatMap((one: RemoteOutput) => one._tag === tag ? [one.bytes] : [])).toString("utf8")
    const end = all.at(-1)
    return { code: end?._tag === "End" ? end.code : undefined, out: text("Out"), err: text("Err") }
  })

  return {
    /** The pids of the ones that hang there now. */
    hanging,
    root,
    home,
    mstackHome,
    server,
    project,
    other,
    link: ssh.link,
    ssh,
    remote,
    forwards: Context.get(built, Forwards),
    machine: Context.get(built, MachineStore),
    /** For what this computer does with its own files. */
    context: built,
    answers,
    /** The `mstack` that the server has. */
    program: its,
    install,
    run,
    writes: (program: string, args: ReadonlyArray<string> = [], more: Partial<RemoteCommand> = {}) => run(program, args, { writes: true, ...more }),
    /** Each call that got there, also the ones that were repeated. */
    arrived: () => read("arrived").map((line) => JSON.parse(line) as Arrived),
    /** What was done there, once for each id. */
    done: () => read("done").map((line) => line.split(" ")[1]!)
  }
})
export type Two = Effect.Success<typeof makeTwo>
