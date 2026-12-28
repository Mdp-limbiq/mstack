import { Context as Cordis } from "@deepseek-ai/cordis"
import { Effect, Layer } from "effect"
import { Unavailable } from "../../core/schema/errors.ts"
import { Sandbox } from "../../core/services/tree.ts"
import ClosedSandbox from "../isolation/sandbox.ts"
import { ask, Dsh } from "./dsh.ts"

/** dsh's own sandbox, for the commands of mstack that touch what a role wrote. */
export const layerSandbox = Layer.effect(
  Sandbox,
  Effect.map(Dsh, (dsh) => ({
    confine: ([program, ...args], [folder, ...others]) =>
      Effect.gen(function*() {
        const { argv: [wrapper, ...rest], enforcement } = yield* ask("the sandbox", () =>
          dsh.sandbox.confine([program, ...args], {
            mode: "workspace-write",
            workspaceRoot: folder,
            additionalWritableRoots: others
          }))
        if (wrapper === undefined || enforcement !== "full") {
          return yield* new Unavailable({ needs: "dsh: the sandbox", says: "this system cannot hold the whole rule" })
        }
        return { program: wrapper, args: rest }
      })
  }))
)

/** The same one in a shell, where no dsh runs: what is tried there is held as in a session. */
export const layerSandboxOfShell = layerSandbox.pipe(Layer.provide(Layer.effect(
  Dsh,
  Effect.acquireRelease(
    ask("the sandbox", async () => {
      const dsh = new Cordis()
      await dsh.plugin(ClosedSandbox, {})
      return dsh
    }),
    (dsh) => Effect.promise(() => dsh.fiber.dispose())
  )
)))
