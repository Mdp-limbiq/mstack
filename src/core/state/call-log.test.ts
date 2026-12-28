import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import type { Context } from "effect"
import { TestClock } from "effect/testing"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { layer as layerFiles } from "../../platform/files.ts"
import sample from "../program/fixtures/sample.ts"
import { Place } from "../program/place.ts"
import { runTool } from "../program/tool.ts"
import { Misused, Unavailable } from "../schema/errors.ts"
import { sha256 } from "../schema/hash.ts"
import { Uuid } from "../schema/ids.ts"
import { fingerprintOf, Frame, Version } from "../schema/telemetry.ts"
import { CallLog } from "../services/call-log.ts"
import type { EndedCall, KeptCall, KeptFailure } from "../services/call-log.ts"
import { MachineStore, Store } from "../services/store.ts"
import layerCallLog from "./call-log.ts"
import { machineIn, newRoot, placeIn, storeIn } from "./fixtures/project.ts"

const id = (digit: number) => Uuid.make(`00000000-0000-4000-8000-00000000000${digit}`)
const version = Version.make("2.0.0")

const kept = (more: Partial<KeptCall> = {}): KeptCall => ({
  request_id: id(1), program: "open", version, input_hash: sha256("x"), exit_code: 0, seconds: 1, failure: null, output: "[\"first\"]", ...more
})
const ended = (more: Partial<EndedCall> = {}): EndedCall => ({
  request_id: id(1), program: "open", version, input_hash: sha256("x"), exit_code: 0, seconds: 2, failure: null, ...more
})
const parts = { program: "open", version, class: "TypeError", frames: [Frame.make("dist/open.mjs:2:120")] } as const
const broke: KeptFailure = { ...parts, fingerprint: fingerprintOf(parts) }

type Its = Context.Service.Shape<typeof Place>["project"]

/** Each use opens the store of its own, as each program does. */
const programIn = (root: string, project?: Its) => {
  const place = project === undefined
    ? placeIn(root)
    : Layer.effect(Place, Effect.map(Place, (its) => ({ ...its, project }))).pipe(Layer.provide(placeIn(root)))
  return <A, E>(use: (log: Context.Service.Shape<typeof CallLog>) => Effect.Effect<A, E>) =>
    Effect.flatMap(CallLog, use).pipe(Effect.provide(Layer.provide(layerCallLog, place), { local: true }))
}
const inProject = (root: string) =>
  Effect.flatMap(Store, (store) => Effect.all({ calls: store.rows("call"), failures: store.rows("failure") })).pipe(
    Effect.provide(storeIn(root), { local: true })
  )
const inMachine = (root: string) =>
  Effect.flatMap(MachineStore, (store) => Effect.all({ calls: store.rows("call"), failures: store.rows("failure") })).pipe(
    Effect.provide(machineIn(root), { local: true })
  )
const noProject = Effect.fail(new Misused({ says: "there is no project in this folder" }))

it.layer(layerFiles)("the calls of a project", (it) => {
  it.effect("keeps the first result of an id, and completes it when the call ends", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const run = programIn(root)
      expect(yield* run((log) => log.find(id(1)))).toBeUndefined()
      yield* run((log) => log.keep(kept()))
      yield* run((log) => log.keep(kept({ output: "[\"second\"]" })))
      yield* run((log) => log.end(ended({ exit_code: 3, seconds: 7, failure: broke })))
      expect(yield* run((log) => log.find(id(1)))).toMatchObject({ output: "[\"first\"]", exit_code: 0, seconds: 7 })
      const { calls, failures } = yield* inProject(root)
      expect(calls).toMatchObject([{ output: "[\"first\"]", exit_code: 0, seconds: 7, failure: broke.fingerprint }])
      expect(failures).toMatchObject([{ ...broke, count: 1 }])
      expect(existsSync(join(root, "home", ".mstack", "machine.db"))).toBe(false)
    }))

  it.effect("puts a result in place of a call with that id that had none", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const run = programIn(root)
      yield* run((log) => log.end(ended({ exit_code: 1, input_hash: sha256("y") })))
      expect(yield* run((log) => log.find(id(1)))).toBeUndefined()
      yield* run((log) => log.keep(kept()))
      expect(yield* run((log) => log.find(id(1)))).toMatchObject({ output: "[\"first\"]", input_hash: sha256("x") })
    }))

  it.effect("does not touch the result of an id that another call used, and counts what broke", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const run = programIn(root)
      yield* run((log) => log.keep(kept()))
      yield* run((log) => log.end(ended({ exit_code: 3, input_hash: sha256("y"), failure: broke })))
      const { calls, failures } = yield* inProject(root)
      expect(calls).toMatchObject([kept()])
      expect(failures).toMatchObject([{ count: 1 }])
    }))

  it.effect("counts the same failure in one row, with its first hour and its last", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const run = programIn(root)
      yield* run((log) => log.end(ended({ exit_code: 3, failure: broke })))
      yield* TestClock.adjust("1 hour")
      yield* run((log) => log.end(ended({ request_id: id(2), exit_code: 3, failure: broke })))
      const { calls, failures } = yield* inProject(root)
      expect(calls.map(({ failure }) => failure)).toEqual([broke.fingerprint, broke.fingerprint])
      expect(failures).toEqual([{ ...broke, first_at: "1970-01-01T00:00:00.000Z", last_at: "1970-01-01T01:00:00.000Z", count: 2 }])
    }))

  it.effect("has the row of a tool, its result when it can be repeated, and its failure", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const file = join(root, "lines")
      const place = Layer.effect(Place, Effect.map(Place, (its) => ({ ...its, env: { SAMPLE_FILE: file } }))).pipe(Layer.provide(placeIn(root)))
      const caller = { _tag: "Role", role: "writer", address: "writer/late", session: "7" } as const
      const tool = (word: string, given: object, requestId?: Uuid) =>
        runTool(sample, { word, given, caller, ...(requestId === undefined ? {} : { requestId }) }).pipe(
          Effect.provide(Layer.provideMerge(layerCallLog, place), { local: true })
        )
      const first = yield* tool("add", { line: "a" }, id(1))
      expect(yield* tool("add", { line: "a" }, id(1))).toEqual(first)
      expect((yield* tool("end", { how: "broken" })).code).toBe(3)
      const { calls, failures } = yield* inProject(root)
      expect(calls.map(({ exit_code, output, program }) => ({ exit_code, output, program }))).toEqual([
        { exit_code: 0, output: "[{\"added\":\"a\"}]", program: "sample add" },
        { exit_code: 3, output: null, program: "sample end" }
      ])
      expect(failures).toMatchObject([{ program: "sample end", class: "TypeError", count: 1 }])
    }))
})

it.layer(layerFiles)("the calls that go to the store of the computer", (it) => {
  const goesToMachine = (root: string, project?: Its) =>
    Effect.gen(function*() {
      const run = programIn(root, project)
      yield* run((log) => log.keep(kept()))
      yield* run((log) => log.end(ended({ request_id: id(2), exit_code: 3, failure: broke })))
      const { calls, failures } = yield* inMachine(root)
      expect(calls.map(({ request_id }) => request_id).sort()).toEqual([id(1), id(2)])
      expect(failures).toMatchObject([{ count: 1 }])
      return run
    })

  it.effect("with no project, and gives the first result", () =>
    Effect.gen(function*() {
      const run = yield* goesToMachine(yield* newRoot, noProject)
      expect(yield* run((log) => log.find(id(1)))).toMatchObject({ output: "[\"first\"]" })
    }))

  it.effect("when the project is on a server", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      yield* goesToMachine(root, Effect.succeed({ name: "facturas", path: join(root, "project"), host: "server", controller: undefined }))
      expect(existsSync(join(root, "project", ".mstack"))).toBe(false)
    }))

  it.effect("when the folder that was named is not a project yet, and makes none of it", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const path = join(root, "new")
      mkdirSync(path)
      const run = yield* goesToMachine(root, Effect.succeed({ name: "new", path, host: null, controller: undefined }))
      expect(yield* run((log) => log.find(id(1)))).toMatchObject({ output: "[\"first\"]" })
      expect(existsSync(join(path, ".mstack"))).toBe(false)
    }))

  it.effect("so what `init` answered is found once there is a project", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      yield* programIn(root, noProject)((log) => log.keep(kept({ program: "init" })))
      expect(yield* programIn(root)((log) => log.find(id(1)))).toMatchObject({ program: "init", output: "[\"first\"]" })
    }))

  it.effect("when the project's store does not open, and then it does not say that a call was not done", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      yield* inProject(root)
      for (const beside of ["", "-wal", "-shm"]) writeFileSync(join(root, "project", ".mstack", "state", `state.db${beside}`), "not a store ".repeat(500))
      const run = yield* goesToMachine(root)
      expect(yield* Effect.flip(run((log) => log.find(id(2))))).toBeInstanceOf(Unavailable)
    }))

  it.effect("when which project it is cannot be read, and then the same", () =>
    Effect.gen(function*() {
      const run = yield* goesToMachine(yield* newRoot, Effect.fail(new Unavailable({ needs: "controller.yaml", says: "it is damaged" })))
      expect(yield* Effect.flip(run((log) => log.find(id(2))))).toMatchObject({ needs: "controller.yaml" })
    }))
})

it.live("loses none of the failures that come at once", () =>
  Effect.gen(function*() {
    const root = yield* newRoot
    const all = Array.from({ length: 8 }, (_, digit) =>
      programIn(root)((log) => log.end(ended({ request_id: id(digit), exit_code: 3, failure: broke }))))
    yield* Effect.all(all, { concurrency: "unbounded" })
    const { calls, failures } = yield* inProject(root)
    expect(calls).toHaveLength(8)
    expect(failures).toMatchObject([{ count: 8 }])
  }).pipe(Effect.scoped, Effect.provide(layerFiles)))
