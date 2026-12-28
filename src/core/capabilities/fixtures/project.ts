import { Effect, Layer, Redacted } from "effect"
import { join } from "node:path"
import { layer as layerFiles } from "../../../platform/files.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { facturas } from "../../guidance/fixtures/facturas.ts"
import type { Asked } from "../../guidance/fixtures/facturas.ts"
import { Place } from "../../program/place.ts"
import type { Capabilities } from "../../schema/records/project.ts"
import { Files } from "../../services/platform.ts"
import { openSandbox } from "../../tree/fixtures/host.ts"
import { InstalledDsh, layerCapabilities } from "../index.ts"

// A project in a temporary folder that gives tools to its roles. Its servers are real programs, and only the sandbox lets
// everything pass: the one of dsh is in test/path/tools.test.ts.

/** The command of the server of others. */
export const others = (...args: ReadonlyArray<string>): readonly [string, ...Array<string>] => [process.execPath, join(import.meta.dirname, "server.ts"), ...args]

export const makeProject = Effect.gen(function*() {
  const files = yield* Files
  const root = yield* files.real(yield* files.temporaryFolder("mstack-capabilities"))
  const folder = join(root, "project")
  const mstackHome = join(root, "home/.mstack")
  yield* files.makeFolder(folder)
  const place = Layer.succeed(Place, {
    project: Effect.succeed({ name: "facturas", path: folder, host: null, controller: undefined }),
    projects: Effect.succeed([]),
    controller: Effect.succeed(undefined),
    folder,
    mstackHome,
    env: { TMPDIR: join(root, "temporary") }
  })
  const log = join(root, "starts.log")
  return {
    root,
    folder,
    log,
    /** What each start of the server was given. */
    starts: Effect.map(files.readIfThere(log), (text = "") =>
      text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { readonly token?: string; readonly inherited: string; readonly cwd: string; readonly pid: number })),
    keep: (name: string, text: string) => files.writeSecret(join(mstackHome, "keys", `mcp-facturas-${name}`), Redacted.make(text)),
    /** `Capabilities` over the project, with what it gives. */
    layer: (capabilities: typeof Capabilities.Encoded | undefined, asked: Asked = {}, disk: Layer.Layer<Files> = layerFiles) =>
      layerCapabilities.pipe(
        Layer.provide(Layer.succeed(InstalledDsh, InstalledDsh.of({ version: "0.3.0" }))),
        Layer.provideMerge(disk),
        Layer.provideMerge(place),
        Layer.provideMerge(facturas({ yaml: { product: ["web"] }, ...asked, folder, project: { ...(capabilities === undefined ? {} : { capabilities }), ...asked.project } })),
        Layer.provideMerge(openSandbox),
        Layer.provideMerge(layerSystem)
      )
  }
})
