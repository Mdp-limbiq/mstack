import { describe, expect, it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import type { Scope } from "effect"
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { Files } from "../core/services/platform.ts"
import { layer } from "./files.ts"

const test = (name: string, body: (files: Files["Service"], folder: string) => Effect.Effect<void, unknown, Scope.Scope>) =>
  it.live(name, () =>
    Effect.gen(function*() {
      const files = yield* Files
      yield* body(files, yield* files.temporaryFolder("files-"))
    }).pipe(Effect.provide(layer)))

describe("files", () => {
  test("a write is private, makes the folder, and leaves nothing beside", (files, folder) =>
    Effect.gen(function*() {
      const path = join(folder, "a/b/state.json")
      yield* files.write(path, "one")
      yield* files.write(path, "two")
      expect(yield* files.read(path)).toBe("two")
      expect((yield* files.info(path))?.mode).toBe(0o600)
      yield* files.write(path, "three", 0o644)
      expect((yield* files.info(path))?.mode).toBe(0o644)
      expect(yield* files.list(join(folder, "a/b"))).toEqual(["state.json"])
    }))

  test("whoever reads during many writes sees one of them whole", (files, folder) =>
    Effect.gen(function*() {
      const path = join(folder, "big")
      const texts = ["a", "b", "c"].map((letter) => letter.repeat(300_000))
      yield* files.write(path, texts[0]!)
      const write = Effect.forEach([...texts, ...texts, ...texts], (text) => files.write(path, text), { concurrency: 3 })
      const read = Effect.forEach(Array.from({ length: 60 }), () => files.read(path))
      const [, seen] = yield* Effect.all([write, read], { concurrency: 2 })
      expect(seen.every((text) => texts.includes(text))).toBe(true)
      expect(readdirSync(folder)).toEqual(["big"])
    }))

  test("a write that fails leaves the old content and nothing beside", (files, folder) =>
    Effect.gen(function*() {
      const closed = join(folder, "closed")
      yield* files.write(join(closed, "x"), "old")
      chmodSync(closed, 0o500)
      const error = yield* Effect.flip(files.write(join(closed, "x"), "new"))
      chmodSync(closed, 0o700)
      expect(error.reason).toBe("NoPermission")
      expect(yield* files.read(join(closed, "x"))).toBe("old")
      expect(yield* files.list(closed)).toEqual(["x"])
    }))

  test("a write through a link changes the file and keeps the link", (files, folder) =>
    Effect.gen(function*() {
      yield* files.write(join(folder, "real"), "old")
      symlinkSync(join(folder, "real"), join(folder, "link"))
      yield* files.write(join(folder, "link"), "new")
      expect(lstatSync(join(folder, "link")).isSymbolicLink()).toBe(true)
      expect(yield* files.read(join(folder, "real"))).toBe("new")
    }))

  test("only one of many creates the same file", (files, folder) =>
    Effect.gen(function*() {
      const path = join(folder, "once")
      const results = yield* Effect.forEach(
        ["a", "b", "c", "d"],
        (text) => Effect.match(files.create(path, text), { onFailure: (error) => error.reason, onSuccess: () => text }),
        { concurrency: 4 }
      )
      expect(results.filter((each) => each === "Exists")).toHaveLength(3)
      expect(results).toContain(yield* files.read(path))
      expect(yield* files.list(folder)).toEqual(["once"])
    }))

  test("appends whole lines from many at once", (files, folder) =>
    Effect.gen(function*() {
      const path = join(folder, "log")
      const all = Array.from({ length: 30 }, (_, index) => `${index}:${"x".repeat(2000)}`)
      yield* Effect.forEach(all, (line) => files.append(path, `${line}\n`), { concurrency: 10 })
      expect((yield* files.read(path)).trimEnd().split("\n").sort()).toEqual([...all].sort())
    }))

  test("gives the last lines of a long file, also with letters of several bytes", (files, folder) =>
    Effect.gen(function*() {
      const path = join(folder, "log")
      const all = Array.from({ length: 20_000 }, (_, index) => `línea ${index} ñandú`)
      yield* files.write(path, `${all.join("\n")}\n`)
      expect(yield* files.tail(path, 3)).toBe(all.slice(-3).join("\n"))
      expect(yield* files.tail(path, 15_000)).toBe(all.slice(-15_000).join("\n"))
      expect(yield* files.tail(path, 50_000)).toBe(all.join("\n"))
      yield* files.write(path, "")
      expect(yield* files.tail(path, 3)).toBe("")
    }))

  test("tells what is not there from what fails", (files, folder) =>
    Effect.gen(function*() {
      const path = join(folder, "nothing")
      expect((yield* Effect.flip(files.read(path))).reason).toBe("NotFound")
      expect(yield* files.readIfThere(path)).toBeUndefined()
      expect(yield* files.info(path)).toBeUndefined()
      yield* files.remove(path)
      expect((yield* Effect.flip(files.readIfThere(folder))).reason).toBe("Other")
    }))

  test("copies a folder with its links and permissions, and never into one that is there", (files, folder) =>
    Effect.gen(function*() {
      const from = join(folder, "from")
      yield* files.write(join(from, "bin/run"), "#!/bin/sh\n", 0o755)
      symlinkSync("bin/run", join(from, "link"))
      const to = join(folder, "deep/to")
      yield* files.copyFolder(from, to)
      expect((yield* files.info(join(to, "bin/run")))?.mode).toBe(0o755)
      expect((yield* files.info(join(to, "link")))?.kind).toBe("link")
      yield* files.write(join(to, "bin/run"), "changed")
      expect(yield* files.read(join(from, "bin/run"))).toBe("#!/bin/sh\n")
      expect((yield* Effect.flip(files.copyFolder(from, to))).reason).toBe("Exists")
      expect((yield* Effect.flip(files.copyFolder(join(folder, "no"), join(folder, "x")))).reason).toBe("NotFound")
      expect(yield* files.list(join(folder, "deep"))).toEqual(["to"])
    }))

  it.live("the temporary folder goes when the scope closes", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const folder = yield* Effect.scoped(Effect.tap(files.temporaryFolder("gone-"), (path) =>
        files.write(join(path, "a/b"), "x")))
      expect(yield* files.info(folder)).toBeUndefined()
    }).pipe(Effect.provide(layer)))
})

describe("secrets", () => {
  const value = (secret: Redacted.Redacted<string> | undefined) => secret === undefined ? undefined : Redacted.value(secret)

  test("are in a new file that only its user reads, in a folder of the same kind", (files, folder) =>
    Effect.gen(function*() {
      const keys = join(folder, "keys")
      const path = join(keys, "key-1")
      // As somebody may have left them before.
      mkdirSync(keys)
      chmodSync(keys, 0o755)
      yield* files.write(path, "old", 0o644)
      const open = openSync(path, "r")
      yield* Effect.addFinalizer(() => Effect.sync(() => closeSync(open)))

      yield* files.writeSecret(path, Redacted.make("made-up ñ\n"))
      expect(statSync(keys).mode & 0o7777).toBe(0o700)
      expect(statSync(path).mode & 0o7777).toBe(0o600)
      expect(value(yield* files.readSecret(path))).toBe("made-up ñ\n")
      expect(readFileSync(open, "utf8")).toBe("old")
      expect(readdirSync(keys)).toEqual(["key-1"])

      yield* files.writeSecret(join(folder, "new/one/key-2"), Redacted.make("x"))
      expect(statSync(join(folder, "new/one")).mode & 0o7777).toBe(0o700)
      expect(yield* files.readSecret(join(keys, "nothing"))).toBeUndefined()
    }))

  test("are not read when somebody else could have read or changed them", (files, folder) =>
    Effect.gen(function*() {
      const path = join(folder, "key")
      const refused = (at: string) => Effect.map(Effect.flip(files.readSecret(at)), ({ reason, why }) => `${reason}: ${why}`)
      yield* files.writeSecret(path, Redacted.make("made-up"))
      for (const mode of [0o640, 0o604, 0o700, 0o400]) {
        chmodSync(path, mode)
        const why = yield* refused(path)
        expect(why).toContain(`NoPermission: its mode is ${mode.toString(8)}`)
        expect(why).not.toContain("made-up")
      }
      chmodSync(path, 0o600)
      symlinkSync(path, join(folder, "link"))
      expect(yield* refused(join(folder, "link"))).toContain("NoPermission: it is a link")
      mkdirSync(join(folder, "folder"), { mode: 0o700 })
      expect(yield* refused(join(folder, "folder"))).toContain("NoPermission: it is not a normal file")
      execFileSync("mkfifo", ["-m", "600", join(folder, "pipe")])
      expect(yield* refused(join(folder, "pipe"))).toContain("NoPermission: it is not a normal file")
    }))

  test("take the place of a link, and never go to a folder behind one", (files, folder) =>
    Effect.gen(function*() {
      yield* files.write(join(folder, "elsewhere/x"), "of somebody")
      symlinkSync(join(folder, "elsewhere/x"), join(folder, "key"))
      yield* files.writeSecret(join(folder, "key"), Redacted.make("made-up"))
      expect(yield* files.read(join(folder, "elsewhere/x"))).toBe("of somebody")
      expect(value(yield* files.readSecret(join(folder, "key")))).toBe("made-up")

      symlinkSync(join(folder, "elsewhere"), join(folder, "keys"))
      const error = yield* Effect.flip(files.writeSecret(join(folder, "keys/key"), Redacted.make("made-up")))
      expect(error).toMatchObject({ reason: "NoPermission", path: join(folder, "keys") })
      expect(readdirSync(join(folder, "elsewhere"))).toEqual(["x"])
    }))
})
