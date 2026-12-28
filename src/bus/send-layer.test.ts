import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { layerRecords } from "../../test/support/records.ts"
import { makeStore } from "../../test/support/store.ts"
import { makeWorld } from "../../test/support/world.ts"
import { Place } from "../core/program/place.ts"
import { printYaml } from "../core/schema/codec.ts"
import { Files, Git, Locks, Processes } from "../core/services/platform.ts"
import { Records } from "../core/services/records.ts"
import { Stages } from "../core/services/stages.ts"
import { Store } from "../core/services/store.ts"
import { Tree } from "../core/services/tree.ts"
import { importModule } from "../modules.ts"
import { layerSystem } from "../platform/layer.ts"
import { pieces, sendLayer } from "./send-layer.ts"

const root = fileURLToPath(new URL("../../", import.meta.url))

const place = Layer.succeed(Place, {} as Place["Service"])

/** Pieces that fail, as the real ones do, when what they need is not there. */
const standIns = (): Readonly<Record<string, object>> => {
  const system = Effect.all([Files, Git, Processes, Locks, Place])
  const needing = <I, S>(layer: Layer.Layer<I, S>) => Layer.unwrap(Effect.as(system, layer))
  return {
    "core/state/index": { layerStore: needing(Layer.effect(Store, makeStore)) },
    "core/records/index": { layerRecords: needing(layerRecords()) },
    "core/tree/index": { layerTree: needing(Layer.mock(Tree)({})) },
    "core/stages/index": { layerStages: needing(Layer.mock(Stages)({})) }
  }
}
const from = (modules: Readonly<Record<string, object>>) =>
  sendLayer((path) => modules[path] === undefined ? undefined : Promise.resolve(modules[path]))

describe("what `mstack send` needs in a shell", () => {
  it.effect("is the store, the records and the stages of the changes, and no other piece", () =>
    Effect.gen(function*() {
      expect(yield* (yield* Store).rows("outbox")).toEqual([])
      expect((yield* (yield* Records).get("project")).value.header.lines).toEqual(["web", "infrastructure"])
    }).pipe(Effect.provide(from(standIns())), Effect.provide(place)))

  it.effect("names a piece that is not built, or that has no layer with that name", () =>
    Effect.gen(function*() {
      const build = (modules: Readonly<Record<string, object>>) =>
        Effect.flip(Effect.scoped(Layer.build(from(modules)))).pipe(Effect.provide(place))
      expect(yield* build({})).toMatchObject({ _tag: "Unavailable", says: "this build of mstack does not have it" })
      expect(yield* build({ ...standIns(), "core/state/index": {} })).toMatchObject({ needs: "`layerStore` of src/core/state/index.ts" })
    }))

  for (const [path, name] of Object.values(pieces)) {
    it(`src/${path}.ts has ${name}`, async () => {
      expect(Layer.isLayer((await importModule(path) as unknown as Readonly<Record<string, unknown>>)[name])).toBe(true)
    })
  }

  it.live("the owner's chat sends a message, with the real store and records", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      const files = yield* Files
      const processes = yield* Processes
      const chat = join(world.root, "chat")
      yield* files.makeFolder(chat)
      yield* files.write(
        join(chat, "controller.yaml"),
        printYaml({ format: "2.0", project: world.project, host: null, chat: { tool: "claude", id: "chat-1" } })
      )
      const sent = yield* processes.run(process.execPath, [join(root, "src/main.ts"), "send", "general-cto"], {
        cwd: chat,
        cleanEnv: true,
        env: { ...world.env, CLAUDE_CODE_SESSION_ID: "chat-1" },
        stdin: "hola equipo"
      })
      expect(sent).toMatchObject({ exitCode: 0, stderr: "" })
      expect(sent.stdout).toMatch(/^[0-9a-f-]{36}\n$/)
    }).pipe(Effect.provide(layerSystem)))
})
