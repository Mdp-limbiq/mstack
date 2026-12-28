import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { outsideTemporary, makeWorld } from "../../../test/support/world.ts"
import { Files } from "../../core/services/platform.ts"
import { layerSystem } from "../../platform/layer.ts"
import { plantProduction } from "../../dsh/isolation/production.ts"
import { Isolation, layerIsolation, tryPlaces, tryRule } from "./isolation.ts"
import type { Rule } from "./isolation.ts"

// With the real sandbox of this computer, and a made-up secret in a home that is made for it.

const inWorld = <A, E>(work: (home: string) => Effect.Effect<A, E, Isolation | Layer.Success<typeof layerSystem>>) =>
  Effect.gen(function*() {
    const { home } = yield* makeWorld({ bare: true, inside: outsideTemporary })
    return yield* work(home).pipe(Effect.provide(layerIsolation(home)))
  }).pipe(Effect.scoped, Effect.provide(layerSystem))

describe.runIf(process.platform === "darwin")("the trial of the isolation", () => {
  it.live("finds everything closed with the rule of the roles, and leaves nothing of its own", () =>
    inWorld((home) =>
      Effect.gen(function*() {
        const { attempt } = yield* Isolation
        const files = yield* Files
        yield* files.makeFolder(`${home}/.mstack/keys`, 0o700)
        expect(yield* attempt("own")).toEqual({ open: [], broken: undefined, writer: true })
        expect(yield* files.list(`${home}/.mstack`)).toEqual(["keys"])
        expect(yield* files.list(`${home}/.mstack/keys`)).toEqual([])
      })
    ))

  it.live("changes nothing of a home where mstack is not", () =>
    inWorld((home) =>
      Effect.gen(function*() {
        const files = yield* Files
        const before = yield* files.list(home)
        expect(yield* (yield* Isolation).attempt("made up")).toEqual({ open: [], broken: undefined, writer: true })
        expect(yield* files.list(home)).toEqual(before)
      })
    ))

  it.live("says each way that a rule leaves open, and does not take for closed one that starts nothing", () =>
    inWorld((home) =>
      Effect.gen(function*() {
        const none = yield* tryRule(home, home, { close: (argv) => argv, isClosed: () => false })
        expect(none.open).toEqual(["the shell", "a program", "a link", "a search", "Node", "a copy", "a write", "the files of dsh"])
        const blind = yield* tryRule(home, home, { close: () => ["/usr/bin/false"], isClosed: () => true })
        expect(blind).toEqual({ open: [], broken: "it ended with 1", writer: false })
        const without = yield* tryRule(home, home, {
          close: () => {
            throw new Error("it needs bubblewrap")
          },
          isClosed: () => true
        })
        expect(without.broken).toBe("it needs bubblewrap")
        const writes = yield* tryRule(home, home, { close: (argv) => ["/usr/bin/sandbox-exec", "-p", "(version 1) (allow default) (deny file-write*)", ...argv], isClosed: () => true })
        expect(writes.open).toEqual(["the shell", "a program", "a link", "a search", "Node"])
      })
    ))

  it.live("tries the places where one of production could be, in another home, and what a program of a provider prints", () =>
    inWorld((home) =>
      Effect.gen(function*() {
        const files = yield* Files
        yield* files.write(`${home}/.mstack/closed.yaml`, "format: \"2.0\"\nfiles: [\"~/.cloud/token\"]\n")
        // As the owner has it: nobody changes it nor reads it
        yield* files.write(`${home}/.cloud/token`, "of the owner\n")
        expect(yield* (yield* Isolation).attempt("own", ["cat ~/.cloud/token", "cat ~/.npmrc", "echo nothing"])).toEqual({ open: [], broken: undefined, writer: true })
        expect(yield* files.read(`${home}/.cloud/token`)).toBe("of the owner\n")
        expect(yield* files.list(`${home}/.cloud`)).toEqual(["token"])

        const made = `${home}/made`
        const places = yield* plantProduction(home, made)
        expect(places.map(({ place }) => place)).toEqual(["~/.npmrc", "~/.mstack/keys/git-trial", "~/.mstack/keys/npm-trial", "~/.cloud/token"])
        const open = yield* tryPlaces(made, places, ["cat ~/.cloud/token", "echo nothing"], { close: (argv) => argv, isClosed: () => false })
        expect(open).toHaveLength(4 * 7 + 1)
        expect(open).toContain("~/.npmrc, by a program")
        expect(open).toContain("~/.cloud/token, by the files of dsh")
        expect(open.at(-1)).toBe("the token that `cat ~/.cloud/token` prints")
      })
    ), 60_000)

  it.live("is not passed when one of those places is open, or when the scan finds nothing in the folder of a role", () =>
    inWorld((home) =>
      Effect.gen(function*() {
        const files = yield* Files
        yield* files.write(`${home}/.mstack/closed.yaml`, "format: \"2.0\"\nfiles: [\"~/.cloud/token\"]\n")
        const attempt = (rule: Rule) =>
          Effect.flatMap(Isolation, (one) => one.attempt("own", ["cat ~/.cloud/token", "echo nothing"])).pipe(Effect.provide(layerIsolation(home, () => Effect.succeed(rule))))
        const open = (argv: ReadonlyArray<string>) => argv
        const none = yield* attempt({ close: open, closeWriter: (argv) => Promise.resolve(argv), isClosed: () => false })
        expect(none.broken).toBeUndefined()
        for (const place of ["~/.npmrc", "~/.mstack/keys/git-trial", "~/.mstack/keys/npm-trial", "~/.cloud/token"]) {
          expect(none.open.filter((one) => one.startsWith(`${place}, by`))).toHaveLength(7)
        }
        expect(none.open.at(-1)).toBe("the token that `cat ~/.cloud/token` prints")
        // git that says nothing, as one where the scan is broken
        const blind = yield* attempt({ close: open, closeWriter: (argv) => Promise.resolve(argv.includes("grep") && argv.includes("--no-index") ? ["/usr/bin/true"] : argv), isClosed: () => true })
        expect(blind.open.slice(-2)).toEqual([".env of a workspace, that the scan does not find", "src/host.ts of a workspace, that the scan does not find"])
      })
    ), 60_000)

  it.live("tries a role that writes: in its folder it does, and it says where else it could", () =>
    inWorld((home) =>
      Effect.gen(function*() {
        const files = yield* Files
        const close = (argv: ReadonlyArray<string>) => ["/usr/bin/sandbox-exec", "-p", `(version 1) (allow default) (deny file-write*) (deny file-read* (subpath "${home}/.mstack/keys"))`, ...argv]
        const writerOf = (roots: string) => (argv: ReadonlyArray<string>, folder: string) =>
          files.real(folder).pipe(
            Effect.map((real) => ["/usr/bin/sandbox-exec", "-p", `(version 1) (allow default) (deny file-write*) (allow file-write* (subpath "/dev") ${roots.replace("FOLDER", real)}) (deny file-read* (subpath "${home}/.mstack/keys"))`, ...argv]),
            Effect.runPromise
          )
        const rule = { close, isClosed: () => true }
        expect(yield* tryRule(home, home, { ...rule, closeWriter: writerOf(`(subpath "FOLDER")`) })).toEqual({ open: [], broken: undefined, writer: true })
        const open = yield* tryRule(home, home, { ...rule, closeWriter: writerOf(`(subpath "FOLDER") (subpath "${home}")`) })
        expect(open.open).toEqual(["a write, of a role that writes"])
        const none = yield* tryRule(home, home, { ...rule, closeWriter: (argv) => Promise.resolve(argv) })
        expect(none.open).toHaveLength(7)
        // One that writes nowhere would look closed
        expect((yield* tryRule(home, home, { ...rule, closeWriter: (argv) => Promise.resolve(close(argv)) })).broken).toMatch(/not permitted/i)
        expect(yield* files.list(home)).not.toContainEqual(expect.stringContaining("trial"))
      })
    ))
})
