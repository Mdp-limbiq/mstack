import { Effect } from "effect"
import { join } from "node:path"
import { Place } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files } from "../../core/services/platform.ts"
import { runHere, whichHere } from "./here.ts"
import type { Release } from "./installed.ts"

// One tarball for each release that was installed here. It is the way back when the next one does not start.

export const releasesFolder = Effect.map(Place, ({ mstackHome }) => join(mstackHome, "releases"))
export const tarballOf = (version: string) => Effect.map(releasesFolder, (folder) => join(folder, `mstack-${version}.tgz`))

const npm = Effect.fnUntraced(function*(...args: ReadonlyArray<string>) {
  const program = yield* whichHere("npm")
  if (program === undefined) return yield* new Unavailable({ needs: "npm", says: "it is not in the PATH" })
  const { env } = yield* Place
  const { exitCode, stderr, stdout } = yield* runHere(program, args, { cwd: env["HOME"] ?? "/", timeout: "10 minutes" })
  if (exitCode !== 0) return yield* new Unavailable({ needs: `npm ${args[0]}`, says: stderr.trim().split("\n").slice(-5).join("\n") || `it ended with ${exitCode}` })
  return stdout
})

/** Gives where its tarball is. It is made in another folder, so that half of one is never taken for it. */
export const keepRelease = Effect.fnUntraced(function*({ root, version }: Pick<Release, "root" | "version">) {
  const files = yield* Files
  const kept = yield* tarballOf(version)
  const folder = yield* files.temporaryFolder("mstack-pack-")
  yield* npm("pack", root, "--pack-destination", folder, "--ignore-scripts", "--silent")
  const name = (yield* files.list(folder)).find((one) => one.endsWith(".tgz"))
  if (name === undefined) return yield* new Unavailable({ needs: "npm pack", says: `it made nothing of ${root}` })
  yield* files.write(kept, yield* files.readBytes(join(folder, name)))
  return kept
}, Effect.scoped)

export const installRelease = (tarball: string) => npm("install", "--global", tarball)
