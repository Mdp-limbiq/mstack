import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { makeWorld } from "../../../test/support/world.ts"
import { Place } from "../../core/program/place.ts"
import { runTool } from "../../core/program/tool.ts"
import type { ToolAnswer } from "../../core/program/tool.ts"
import { Address } from "../../core/schema/address.ts"
import { Uuid } from "../../core/schema/ids.ts"
import { Accounts, Credentials } from "../../core/services/accounts.ts"
import { Admission } from "../../core/services/admission.ts"
import { Bus } from "../../core/services/bus.ts"
import { Duties } from "../../core/services/duties.ts"
import { Guidance } from "../../core/services/guidance.ts"
import { Records } from "../../core/services/records.ts"
import { Stages } from "../../core/services/stages.ts"
import { MachineStore, Store } from "../../core/services/store.ts"
import { Checks, Sandbox, Tree } from "../../core/services/tree.ts"
import { Workspaces } from "../../core/services/workspaces.ts"
import { layerSystem } from "../../platform/layer.ts"
import { loadProgram } from "../../programs/index.ts"
import { Dsh } from "../roles/dsh.ts"
import { layerProduct } from "./product.ts"

it.live("each piece of the build has under it what it asks for", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld()
    const one = { name: "facturas", path: world.project, host: null, controller: undefined } as never
    const ground = Layer.mergeAll(
      Layer.mock(Dsh)({} as never),
      Layer.mock(Sandbox)({}),
      Layer.succeed(Place, {
        project: Effect.succeed(one), projects: Effect.succeed([one]), controller: Effect.succeed(undefined),
        folder: world.project, mstackHome: world.mstackHome, env: {}
      }),
      layerSystem
    )
    yield* Effect.gen(function*() {
      yield* Effect.all([Store, MachineStore, Records, Bus, Tree, Checks, Workspaces, Stages, Duties, Admission])
      expect((yield* (yield* Accounts).providers).length).toBeGreaterThan(0)
      expect(yield* (yield* Duties).now).toEqual([])
      // The guidance asks for all of the others
      const { system } = yield* (yield* Guidance).brief(Address.make("general-cto"), new Set())
      expect(system).toContain("Que un estudio contable facture sin errores de fecha")
      // The tools have no layer of their own: what one needs is here, or it cannot run
      yield* Credentials
      const { code, text } = yield* runTool(yield* loadProgram("account list"), {
        word: "only", given: {}, caller: { _tag: "Role", role: "general-cto", address: Address.make("general-cto"), session: Uuid.make(randomUUID()) }
      }) as Effect.Effect<ToolAnswer>
      expect({ code, text }).toMatchObject({ code: 0 })
      expect(yield* (yield* Store).rows("call")).toMatchObject([{ program: "account list", exit_code: 0 }])
      // `status` writes its hours in the zone of the computer: with a name, with none, and for a name that nothing has
      const status = (given: object) => runTool(loadedStatus, {
        word: "only", given, caller: { _tag: "Role", role: "general-cto", address: Address.make("general-cto"), session: Uuid.make(randomUUID()) }
      }) as Effect.Effect<ToolAnswer>
      const loadedStatus = yield* loadProgram("status")
      expect((yield* status({})).code).toBe(0)
      expect(yield* status({ name: "general-cto" })).toMatchObject({ code: 0 })
      expect((yield* status({ name: "no-such-change" })).text).toContain("Nothing here has the name")
    }).pipe(Effect.provide(layerProduct.pipe(Layer.provideMerge(ground))))
  }).pipe(Effect.provide(layerSystem)), 60_000)
