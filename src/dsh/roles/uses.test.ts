import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { layerMachineStore } from "../../../test/support/store.ts"
import { serversOf } from "../../core/capabilities/index.ts"
import { Place } from "../../core/program/place.ts"
import { Time } from "../../core/schema/ids.ts"
import { Processes } from "../../core/services/platform.ts"
import type { Files } from "../../core/services/platform.ts"
import { MachineStore } from "../../core/services/store.ts"
import { layerSystem } from "../../platform/layer.ts"
import { removeDevice, removeDevicesOf } from "./devices.ts"
import { makeXcode } from "./mcp/fixtures/computer.ts"
import { deviceOf } from "./mcp/device.ts"
import { letGo, take } from "./uses.ts"

const [simulator, screen] = serversOf({
  "ios-simulator": { command: ["mstack-simulator"], roles: ["writer", "reviewer"] },
  "computer-use": { command: ["its-server"], roles: ["writer", "reviewer"] }
})

const place = Layer.succeed(Place, {
  project: Effect.succeed({ name: "facturas", path: "/facturas", host: null, controller: undefined }),
  projects: Effect.succeed([]),
  controller: Effect.succeed(undefined),
  folder: "/facturas",
  mstackHome: "/home/.mstack",
  env: {}
})
/** The system, with the made-up Xcode before the rest. */
const withXcode = (path: string) =>
  Layer.effect(Processes, Effect.map(Processes, (its) =>
    Processes.of({ ...its, run: (program, args, options) => its.run(program, args, { ...options, env: { ...options?.env, PATH: path } }) }))).pipe(
    Layer.provideMerge(layerSystem)
  )

type Xcode = Effect.Success<typeof makeXcode>
const inComputer = <A, E>(work: (xcode: Xcode) => Effect.Effect<A, E, Files | MachineStore | Place | Processes>) =>
  Effect.gen(function*() {
    const xcode = yield* makeXcode
    return yield* work(xcode).pipe(Effect.provide(Layer.mergeAll(withXcode(xcode.path), layerMachineStore, place)))
  }).pipe(Effect.scoped, Effect.provide(layerSystem))

const slots = Effect.flatMap(MachineStore, (machine) => machine.rows("slot"))

describe("what a computer has only some of", () => {
  it.live("a session takes the simulator, another one is told to go on with something else, and gets it when the first lets go", () =>
    inComputer((xcode) =>
      Effect.gen(function*() {
        assert.isUndefined(yield* take("a", simulator!))
        // Each tool asks, and it has it already
        assert.isUndefined(yield* take("a", simulator!))
        assert.deepStrictEqual(yield* xcode.asked, [`create ${deviceOf("a")} type.iPhone-17-Pro`, "bootstatus UDID-1 -b"])
        assert.lengthOf(yield* slots, 1)
        const [slot] = yield* slots
        assert.deepStrictEqual([slot!.purpose, slot!.project, slot!.pid], ["device", "facturas", process.pid])

        assert.match((yield* take("b", simulator!))!, /^Another session is using the ios-simulator, and this computer has 1 for all\. Go on with something else/)
        assert.lengthOf(yield* xcode.devices, 1)

        yield* letGo("a")
        assert.lengthOf(yield* slots, 0)
        assert.deepStrictEqual((yield* xcode.devices).map(({ state }) => state), ["Shutdown"])
        assert.isUndefined(yield* take("b", simulator!))
        yield* letGo("b")

        // In its next turn it finds what it had
        assert.isUndefined(yield* take("a", simulator!))
        assert.lengthOf((yield* xcode.asked).filter((line) => line.startsWith("create")), 2)
        yield* letGo("a")
      })))

  it.live("the one of a process that no longer exists is free", () =>
    inComputer(() =>
      Effect.gen(function*() {
        const machine = yield* MachineStore
        assert.isUndefined(yield* take("a", screen!))
        const [slot] = yield* slots
        assert.match((yield* take("b", screen!))!, /^Another session is using the screen/)
        yield* machine.transaction((tx) => tx.put("slot", { ...slot!, pid_started_at: Time.make("2020-01-01T00:00:00.000Z") as never }))
        assert.isUndefined(yield* take("b", screen!))
        yield* letGo("a")
        yield* letGo("b")
      })))

  it.live("one that did not start leaves its place, and says why", () =>
    inComputer((xcode) =>
      Effect.gen(function*() {
        yield* xcode.keep([{ udid: "A", name: deviceOf("a"), state: "Creating" }])
        const error = yield* Effect.flip(take("a", simulator!))
        assert.match(error.message, /Invalid device/)
        assert.lengthOf(yield* slots, 0)
      })))

  it.live("a device goes away with its session, and the ones that a killed dsh left too, and nobody else's", () =>
    inComputer((xcode) =>
      Effect.gen(function*() {
        const others = [{ udid: "OWNER", name: "iPhone 17", state: "Booted" }, { udid: "OTHER", name: deviceOf("of-another-project"), state: "Booted" }]
        yield* xcode.keep([...others, { udid: "A", name: deviceOf("a"), state: "Booted" }, { udid: "B", name: deviceOf("b"), state: "Shutdown" }])
        yield* removeDevice("a")
        assert.deepStrictEqual((yield* xcode.devices).map(({ udid }) => udid), ["OWNER", "OTHER", "B"])
        yield* removeDevicesOf((session) => session === "b")
        assert.deepStrictEqual(yield* xcode.devices, others)
      })))
})
