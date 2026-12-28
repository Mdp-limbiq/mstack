import { Effect, Layer } from "effect"
import { execute } from "../../src/core/program/execute.ts"
import { commandOf } from "../../src/core/program/contract.ts"
import { traceOf } from "../../src/core/program/trace.ts"
import { Platform } from "../../src/core/services/platform.ts"
import { layerStores } from "../../src/core/state/index.ts"
import { layerPlatform, layerSystem } from "../../src/platform/layer.ts"
import { loadProgram } from "../../src/programs/index.ts"
import type { Asked } from "./cut.ts"
import { layerOfTeam, placeOf } from "./layer.ts"

// One program of mstack as a process of its own, that can be killed: with the caller and the input that a test gives.

const { caller, given, id, program: name, project, mstackHome, word } = JSON.parse(process.env["MSTACK_TEST_CALL"]!) as Asked
const parts: Array<string> = []
/** Nothing asks the launchd of who runs the tests for a service, nor for its end. */
const withNoServices = Layer.effect(Platform, Effect.map(Platform, (its) => ({
  ...its,
  serviceState: () => Effect.succeed({ installed: false, running: false }),
  installService: () => Effect.die("no test installs a service"),
  stopService: () => Effect.die("no test stops a service"),
  removeService: () => Effect.die("no test removes a service")
} as unknown as Platform["Service"]))).pipe(Layer.provideMerge(layerPlatform))
const run = Effect.gen(function*() {
  const program = yield* loadProgram(name)
  yield* execute(program, {
    word,
    given,
    call: { caller, requestId: id },
    format: "json",
    repeatable: true,
    trace: traceOf({ requestId: id, program: commandOf(name, word), startedAt: 0 }, given),
    warn: () => Effect.void
  }, (text) => Effect.sync(() => void parts.push(text)))
}).pipe(Effect.provide(layerOfTeam.pipe(Layer.provideMerge(placeOf({ project, mstackHome })), Layer.provideMerge(layerStores), Layer.provideMerge(Layer.merge(layerSystem, withNoServices)))))
await Effect.runPromise(run as Effect.Effect<void, unknown>)
process.stdout.write(parts.join(""))
