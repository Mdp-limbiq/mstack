import { Effect, Layer } from "effect"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { makeWorld } from "../../../test/support/world.ts"
import type { WorldOptions } from "../../../test/support/world.ts"
import type { Caller } from "../../core/program/caller.ts"
import type { AnyProgram, ProgramError } from "../../core/program/contract.ts"
import { findPlace } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import { MachineStore } from "../../core/services/store.ts"
import { Files, Processes } from "../../core/services/platform.ts"
import { ownerText } from "../../owner-text/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import askOwner from "../../programs/ask-owner.ts"
import notifyOwner from "../../programs/notify-owner.ts"
import { actOnce } from "../../programs/owner-side/fixtures/desk.ts"
import request from "../../programs/request.ts"
import { removeHooks } from "../../programs/setup/hooks.ts"
import { putHooks } from "../../programs/setup/install.ts"
import { machineStore } from "../machine-store.ts"
import { waitLease } from "../wait.ts"
import { codexScript, openChat } from "./application.ts"
import type { Options, Tool } from "./application.ts"
import { runsAlways } from "./launchd.ts"

// The computer of an owner with what was built: a real project with its stores, the real `mstack` in the PATH, the hooks as
// `setup` writes them, and the notifier, that somebody starts again whenever it ends, as launchd does.

const root = fileURLToPath(new URL("../../../", import.meta.url))
const generalCto: Caller = { _tag: "Role", role: "general-cto", address: "general-cto", session: "s-1" }

const script = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  chmodSync(path, 0o755)
}

/** Once for all the tests of a file. */
export const build = Effect.gen(function*() {
  const dist = join(yield* (yield* Files).temporaryFolder("mstack dist "), "dist")
  yield* (yield* Processes).run(process.execPath, ["build.mjs"], { cwd: root, env: { MSTACK_DIST: dist } })
  return dist
})

export const makeComputer = Effect.fnUntraced(function*(dist: string, options: WorldOptions = {}) {
  const world = yield* makeWorld(options)
  const bin = join(world.root, "bin")
  const queue = join(world.root, "queue")
  script(join(bin, "mstack"), `#!/bin/sh\nexec '${process.execPath}' '${join(dist, "mstack.mjs")}' "$@"\n`)
  script(join(bin, "codex"), codexScript(queue))
  const env = { ...world.env, PATH: `${bin}:${world.env["PATH"]}` }

  const inProject = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.provideServiceEffect(work, Place, findPlace({ folder: world.project, project: undefined, env: world.env }))
  /** The general CTO runs a program of its session. */
  const asCto = (program: AnyProgram, given: object, word = "only") =>
    actOnce(program, word, given, { caller: generalCto }).pipe(
      Effect.provide(program.layer as Layer.Layer<never, ProgramError, Place>),
      inProject
    ) as Effect.Effect<Record<string, any>, unknown>
  const mstack = Effect.fnUntraced(function*(folder: string, ...args: ReadonlyArray<string>) {
    return yield* (yield* Processes).run(join(bin, "mstack"), args, { cwd: folder, env, cleanEnv: true })
  })

  // ---------------------------------------------------------------- the notifier

  const notifier = yield* runsAlways(join(bin, "mstack"), ["notifier"], { cwd: world.home, env: { ...env, MSTACK_CALLER: "service" } })

  const inMachine = <A, E>(work: Effect.Effect<A, E, MachineStore>) =>
    Effect.provide(work, Layer.provide(machineStore, layerSystem), { local: true }).pipe(inProject)
  const wakesOf = (chat: string) => Effect.flatMap(MachineStore, (machine) => machine.rows("wake", { chat }))

  return {
    /** The notifier wrote that many things for that chat. */
    arrived: (chat: string, count: number) =>
      inMachine(Effect.flatMap(MachineStore, (machine) =>
        machine.waitFor(Effect.map(wakesOf(chat), (rows) => (rows.length >= count ? true : undefined))))),
    /** The wait of that chat is running, and looks at what arrives. */
    waits: (chat: string) => inMachine(Effect.flatMap(MachineStore, (machine) => machine.waitFor(machine.row("lease", { name: waitLease(chat) })))),
    /** What it was woken for and did not take. */
    waiting: (chat: string) => inMachine(Effect.map(wakesOf(chat), (rows) => rows.filter(({ taken_at }) => taken_at === null))),
    world,
    env,
    mstack,
    said: notifier.said,
    /** The chat can start its first wait as soon as the notifier holds its lease. */
    launchNotifier: Effect.andThen(Effect.sync(notifier.launch), inMachine(Effect.flatMap(MachineStore, (machine) =>
      machine.waitFor(machine.row("lease", { name: "notifier" }))))),
    /** `kill -9`, and launchd starts it again. */
    killNotifier: notifier.kill,

    hooks: {
      put: Effect.provide(putHooks, Layer.mergeAll(layerSystem, ownerText("es"))).pipe(inProject),
      remove: (tool: Tool) => Effect.provide(removeHooks(tool), layerSystem).pipe(inProject)
    },

    asks: (question: string) =>
      Effect.map(
        asCto(askOwner, {
          kind: "product",
          question,
          case: "Un estudio con 300 facturas al mes.",
          options: [{ key: "A", text: "Sí", cost: "nada", recommended: true }, { key: "B", text: "No", cost: "nada" }]
        }),
        ({ id }) => `decision/${id}`
      ),
    finishes: (id: string, evidence: string) => asCto(request, { id, evidence: [evidence] }, "done"),
    /** Work that stopped, that wakes the chat. */
    tells: (text: string) => Effect.map(asCto(notifyOwner, { kind: "stopped", text }), ({ id }) => `notice/${id}`),

    chat: (options: Pick<Options, "tool"> & Partial<Options>) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const folder = join(world.root, `${options.tool} chat`)
          mkdirSync(folder, { recursive: true })
          return openChat({ home: world.home, folder, env, queue, ...options })
        }),
        (its) => Effect.sync(() => its.quit())
      )
  }
})
export type Computer = Effect.Success<ReturnType<typeof makeComputer>>
