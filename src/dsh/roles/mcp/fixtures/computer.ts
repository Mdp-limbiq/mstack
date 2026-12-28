import { Effect } from "effect"
import { chmodSync } from "node:fs"
import { join } from "node:path"
import { Files } from "../../../../core/services/platform.ts"
import type { Device } from "../device.ts"

/** A made-up Xcode in that folder, where who uses it has to be able to write: `path` goes before the one of the system. */
export const makeXcodeIn = Effect.fnUntraced(function*(folder: string) {
  const files = yield* Files
  const program = join(folder, "bin/xcrun")
  const keep = (devices: ReadonlyArray<Device>) => files.write(join(folder, "devices.json"), JSON.stringify(devices))
  const keepRuntimes = (...names: ReadonlyArray<string>) =>
    files.write(join(folder, "runtimes.json"), JSON.stringify({ runtimes: names.map((name) => ({ name, isAvailable: true })) }))
  yield* keep([])
  yield* keepRuntimes("iOS 26.4", "iOS 27.0", "watchOS 27.0")
  yield* files.write(program, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "xcrun.ts")}" "${folder}" "$@"\n`)
  yield* Effect.sync(() => chmodSync(program, 0o755))
  return {
    path: `${join(folder, "bin")}:${process.env["PATH"]}`,
    keep,
    keepRuntimes,
    devices: Effect.map(files.read(join(folder, "devices.json")), (text) => JSON.parse(text) as ReadonlyArray<Device>),
    /** What was asked to it, less the lists. */
    asked: Effect.map(files.readIfThere(join(folder, "asked.log")), (text = "") => text.split("\n").filter((line) => line !== "" && !line.startsWith("list")))
  }
})

/** The same for this process, until the scope closes. */
export const makeXcode = Effect.gen(function*() {
  const files = yield* Files
  return yield* makeXcodeIn(yield* files.real(yield* files.temporaryFolder("mstack-xcode")))
})
