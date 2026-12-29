import { Context, Effect, Layer } from "effect"
import { dirname, join } from "node:path"
import { assetPath } from "../../core/program/assets.ts"
import { version } from "../../core/program/version.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files } from "../../core/services/platform.ts"
import { foldersOfPath, inNpx, shellFolder, whichHere } from "./here.ts"

/** One release of mstack, in its folder. */
export interface Release {
  readonly version: string
  /** The folder of the package. */
  readonly root: string
  /** The file that a service runs. */
  readonly program: string
}

/** What runs now: this mstack, and the Node under it. */
export class Installed extends Context.Service<Installed, {
  readonly release: Release
  readonly nodeVersion: string
  /** As the services call it. A name that stays when Node is updated, if there is one. */
  readonly node: string
}>()("mstack/setup/Installed") {}

const programIn = (root: string) => join(root, "dist", "mstack.mjs")

export const layerInstalled = Layer.effect(Installed, Effect.gen(function*() {
  const files = yield* Files
  const program = yield* Effect.try({
    try: () => assetPath("mstack.mjs"),
    catch: () => new Unavailable({ needs: "dist/mstack.mjs", says: "this mstack was not built. `npm run build` makes it" })
  })
  const node = yield* whichHere("node")
  const same = node !== undefined && (yield* files.real(node).pipe(Effect.orElseSucceed(() => ""))) === (yield* files.real(process.execPath))
  return {
    release: { version, root: dirname(dirname(program)), program },
    nodeVersion: process.versions.node,
    node: same ? node : process.execPath
  }
}))

/** The release that `mstack` runs in a shell, and the hooks with it. Undefined when the PATH has none. */
export const releaseOfPath = Effect.gen(function*() {
  const files = yield* Files
  const found = yield* whichHere("mstack", (yield* foldersOfPath).filter(shellFolder))
  if (found === undefined) return undefined
  const root = dirname(dirname(yield* files.real(found)))
  if (inNpx(root)) return undefined
  const text = yield* files.readIfThere(join(root, "package.json"))
  const read = yield* Effect.try({
    try: () => JSON.parse(text ?? "null") as { readonly name?: unknown; readonly version?: unknown } | null,
    catch: () => new Unavailable({ needs: join(root, "package.json"), says: "it is not JSON" })
  })
  // The one of before, of Python, has the same name
  if (read?.name !== "mstack" || typeof read.version !== "string") return undefined
  return { version: read.version, root, program: programIn(root) } satisfies Release
})
