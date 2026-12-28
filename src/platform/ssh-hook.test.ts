import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { mkdirSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { Files } from "../core/services/platform.ts"
import { layerSystem } from "./layer.ts"
import { FarComputer, farScript, layerSameComputer, noConnection } from "./ssh-hook.ts"

const text = <E>(stream: Stream.Stream<Uint8Array, E>) => stream.pipe(Stream.decodeText(), Stream.mkString)
let connected = true
const layer = layerSameComputer({ isConnected: () => connected }).pipe(Layer.provideMerge(layerSystem))

describe("a program on another computer", () => {
  it.live("gets its folder, arguments, variables and input as they were given", () =>
    Effect.gen(function*() {
      const far = yield* FarComputer
      const files = yield* Files
      const folder = join(yield* files.temporaryFolder("far-"), "it's a $folder")
      mkdirSync(folder)
      const script = "console.log(JSON.stringify([process.cwd(), process.argv.slice(1), process.env.TZ])); process.stdin.pipe(process.stderr)"
      const args = ["$1500", "it's", "a \"b\" `c`", "", "two\nlines", "\\", "ñ"]
      const run = yield* far.start({
        host: "server",
        folder,
        program: process.execPath,
        args: ["-e", script, "--", ...args],
        env: { TZ: "America/Santiago" },
        input: new TextEncoder().encode("cuesta $1500\n")
      })
      const [out, err] = yield* Effect.all([text(run.stdout), text(run.stderr)], { concurrency: 2 })
      expect(JSON.parse(out)).toEqual([realpathSync(folder), args, "America/Santiago"])
      expect(err).toBe("cuesta $1500\n")
      expect(yield* run.exitCode).toBe(0)
    }).pipe(Effect.provide(layer)))

  it.live("its code comes back as it is, and no connection has its own", () =>
    Effect.gen(function*() {
      const far = yield* FarComputer
      const run = { host: "server", folder: "/", program: "sh", args: ["-c", "exit 4"] }
      expect(yield* (yield* far.start(run)).exitCode).toBe(4)
      connected = false
      expect(yield* (yield* far.start(run)).exitCode).toBe(noConnection)
      connected = true
    }).pipe(Effect.provide(layer)))

  it("the name of a variable cannot be a command", () => {
    expect(() => farScript({ host: "h", folder: "/", program: "x", args: [], env: { "A=1; rm": "x" } })).toThrow()
  })
})
