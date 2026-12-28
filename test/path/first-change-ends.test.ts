import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { Files, Processes } from "../../src/core/services/platform.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { makeModelServer } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { buildWith } from "./built.ts"
import { makeGates, teamOf } from "./first-change.ts"
import type { Finds, Gates } from "./first-change.ts"
import { account, alreadySignedInto, redirect } from "./signed-in.ts"

// The script that the owner runs, as a program: how it ends when the first change is not good, or when it is cut.

/** It is started from the folder of its home, that it is given by a relative path. */
const startTrial = Effect.fnUntraced(function*(gates: Gates, finds: Finds, minutes: number) {
  const files = yield* Files
  const processes = yield* Processes
  const world = yield* makeWorld({ inside: outsideTemporary, bare: true })
  yield* alreadySignedInto(world.mstackHome)
  // The server of the board has no mark of the world, only the one of its project
  const boards = Effect.map(processes.withMarker("MSTACK_BOARD"), (all) => all.filter(({ value }) => decodeURIComponent(value).startsWith(`${world.root}/`)))
  yield* Effect.addFinalizer(() => Effect.ignore(Effect.flatMap(boards, Effect.forEach((one) => processes.endGroup(one)))))
  const model = yield* makeModelServer({ sessions: teamOf(gates, finds) })
  const servers = { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: model.url }
  const id = world.env["MSTACK_TEST_WORLD"]!
  // dsh gets it too, so all that the trial starts can be found
  const mstack = yield* buildWith(join(world.root, "mstack"), { ...servers, MSTACK_TEST_WORLD: id })
  // The home of its programs is the one that the script was given, and not the one of the world
  const { HOME: _, ...env } = world.env
  const log = join(world.root, "trial.log")
  const script = join(import.meta.dirname, "first-change-run.ts")
  const args = ["--home", "home", "--account", account.id, "--model", "gpt-5.6-sol", "--reviewer", "gpt-5.6-terra", "--minutes", String(minutes)]
  const trial = yield* processes.start(process.execPath, [script, ...args], {
    cwd: world.root,
    cleanEnv: true,
    env: { ...world.env, MSTACK_TEST_BUILT: JSON.stringify({ mstack, env: { ...env, ...servers } }) },
    logTo: log,
    endAfter: "40 seconds"
  })
  return {
    model,
    trial,
    said: files.read(log),
    /** Of this world only: other tests have theirs. */
    running: Effect.map(Effect.all([processes.withMarker("MSTACK_TEST_WORLD", id), boards]), (all) => all.flat()),
    /** Waits for something of the team, or for the end of the script, that then has to say why. */
    unlessItEnds: <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.raceFirst(work, Effect.flatMap(Effect.all([trial.exitCode, files.read(log)]), ([code, text]) => Effect.die(new Error(`it ended with ${code}:\n${text.slice(-4000)}`))))
  }
})

const openAll = (gates: Gates) => Effect.forEach(Object.values(gates), ({ open }) => open)

describe("the script of the first change", () => {
  it.live("says NOT GOOD when the first review found something else, though all of it was repaired and merged", () =>
    Effect.gen(function*() {
      const gates = makeGates()
      yield* openAll(gates)
      const { model, running, said, trial } = yield* startTrial(gates, "another", 5)
      const code = yield* trial.exitCode
      const text = yield* said
      expect(text.match(/^NO  .*$/gm)).toEqual(["NO   the first review found the fault that was planted: it shows a date that had to be in another month"])
      expect(text).toContain("docs: docs/uso.md does not say what happens with zero days")
      expect(text).toContain("== 10. accepted")
      expect(text.trimEnd().split("\n").at(-1)).toBe("NOT GOOD")
      expect(code).toBe(1)
      expect(yield* running).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 400_000)

  it.live("says NOT GOOD when it does not end in its time", () =>
    Effect.gen(function*() {
      // Nobody opens them, so nothing is ever handed over
      const { running, said, trial } = yield* startTrial(makeGates(), "the fault", 0.05)
      expect(yield* trial.exitCode).toBe(1)
      const text = yield* said
      expect(text).toContain("it did not end in 0.05 minutes. Now:")
      expect(text.trimEnd().split("\n").at(-1)).toBe("NOT GOOD")
      expect(yield* running).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 400_000)

  it.live.each([
    ["its terminal is closed", "SIGHUP", undefined],
    ["its supervisor is killed", "SIGKILL", " supervise"]
  ] as const)("leaves nobody at work when %s", ([, signal, whose]) =>
    Effect.gen(function*() {
      const gates = makeGates()
      yield* gates.take.open
      const { running, said, trial, unlessItEnds } = yield* startTrial(gates, "the fault", 5)
      yield* unlessItEnds(gates.write.arrived)
      const before = (yield* running).map(({ command }) => command)
      for (const one of ["dsh/lib/bin.js", "board/dist/cli.mjs", " supervise"]) expect(before.filter((command) => command.includes(one)), one).not.toEqual([])
      const its = whose === undefined ? trial : (yield* running).find(({ command }) => command.endsWith(whose))!
      yield* Effect.sync(() => process.kill(its.pid, signal))
      expect(yield* trial.exitCode).toBe(3)
      expect(yield* running).toEqual([])
      expect(yield* said).toContain(whose === undefined ? "Stopping what was started" : "programs running, and they were ended")
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 400_000)
})
