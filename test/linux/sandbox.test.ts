import { describe, expect, it } from "@effect/vitest"
import { Effect, Stream } from "effect"
import { join } from "node:path"
import { Files, Processes } from "../../src/core/services/platform.ts"
import { secretPlaces } from "../../src/dsh/isolation/denied.ts"
import { searchCommand, writingCommand } from "../../src/dsh/isolation/sandbox.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { bubblewrapLacks } from "../../src/platform/linux/bubblewrap.ts"
import { systemReads } from "../../src/platform/linux/reads.ts"
import { Isolation, layerIsolation } from "../../src/programs/setup/isolation.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"

// The real bubblewrap, with the rule of the roles. What it closes on a Mac is in src/dsh/isolation.

const secret = "MADE-UP-SECRET"
const system = layerSystem

describe.runIf(process.platform === "linux")("bubblewrap", () => {
  it.live("starts with what dsh asks of it", () =>
    Effect.gen(function*() {
      expect(yield* bubblewrapLacks(systemReads)).toBeUndefined()
    }).pipe(Effect.provide(system)))

  it.live("holds the trial of `mstack setup`, for a role that reads and for one that writes", () =>
    Effect.gen(function*() {
      const { home } = yield* makeWorld({ bare: true, inside: outsideTemporary })
      const files = yield* Files
      yield* files.makeFolder(`${home}/.mstack/keys`, 0o700)
      yield* Effect.gen(function*() {
        const { attempt } = yield* Isolation
        expect(yield* attempt("own")).toEqual({ open: [], broken: undefined, writer: true })
        expect(yield* attempt("made up")).toEqual({ open: [], broken: undefined, writer: true })
      }).pipe(Effect.provide(layerIsolation(home)))
      expect(yield* files.list(`${home}/.mstack/keys`)).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(system)))

  it.live("shows no process of outside, nor its environment", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const { home } = yield* makeWorld({ bare: true, inside: outsideTemporary })
      const other = yield* processes.start(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], { env: { KEY: secret } })
      const script = `cat /proc/${other.pid}/environ; cat /proc/[0-9]*/environ | tr '\\0' '\\n'; echo ran`
      const [program, ...args] = searchCommand(["/bin/sh", "-c", script], secretPlaces({ HOME: home }))
      const { stderr, stdout } = yield* processes.run(program!, args)
      expect(stdout).toContain("ran")
      expect(stdout + stderr).not.toContain(secret)
    }).pipe(Effect.scoped, Effect.provide(system)))

  it.live("goes on closing a file that is replaced while a terminal is open", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const processes = yield* Processes
      const { home, project } = yield* makeWorld({ bare: true, inside: outsideTemporary })
      const netrc = join(home, ".netrc")
      yield* files.write(netrc, `${secret} 1\n`)
      const [program, ...args] = yield* Effect.promise(() =>
        writingCommand(["/bin/sh", "-c", "cat \"$1\"; echo first; read -r go; cat \"$1\"; echo second", "sh", netrc], project, secretPlaces({ HOME: home })))
      const terminal = yield* processes.start(program!, args)
      let said = ""
      yield* terminal.stdout.pipe(
        Stream.decodeText(),
        Stream.takeUntil((part) => (said += part).includes("second")),
        Stream.runForEach(() =>
          // As every program writes a file: another one beside it, that takes its name
          said.includes("first") && !said.includes("second")
            ? Effect.andThen(files.write(netrc, `${secret} 2\n`), terminal.write("go\n"))
            : Effect.void)
      )
      expect(said).toContain("second")
      expect(said).not.toContain(secret)
    }).pipe(Effect.scoped, Effect.provide(system)))
})
