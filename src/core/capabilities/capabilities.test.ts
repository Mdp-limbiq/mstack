import { assert, describe, it } from "@effect/vitest"
import { DateTime, Deferred, Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { utimes } from "node:fs/promises"
import { join } from "node:path"
import { Time } from "../schema/ids.ts"
import { Capabilities } from "../services/capabilities.ts"
import type { Capability } from "../services/capabilities.ts"
import { Files, Processes } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { layerSystem } from "../../platform/layer.ts"
import { connect } from "./client.ts"
import { makeProject, others } from "./fixtures/project.ts"
import { flagLacking, keepRole, probeRoom, readServer, serversOf } from "./index.ts"
import { missing } from "./must.ts"

const known = Effect.flatMap(Capabilities, (its) => its.known)
const probe = Effect.flatMap(Capabilities, (its) => its.probe)
const one = (all: ReadonlyArray<Capability>, role: string, name: string) => all.find((its) => its.role === role && its.name === name)

const flags = Effect.gen(function*() {
  const store = yield* Store
  return yield* Effect.forEach(yield* store.rows("flag"), ({ text_path, text_sha256 }) => store.readText({ path: text_path, sha256: text_sha256 }))
})

describe("what each role can do", () => {
  it.live("asks a server once, and again only when somebody asks for it or its program changed", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const files = yield* Files
      const program = join(project.root, "server.ts")
      yield* files.write(program, yield* files.read(others()[1]!))
      const browser = { command: [process.execPath, program, project.log] as const, roles: ["reviewer"] as const }
      yield* Effect.gen(function*() {
        const its = one(yield* known, "reviewer", "browser")
        assert.deepInclude(its, { there: true, version: "1.4.0" })
        assert.match(its!.says, /was started in the sandbox, and gives find, remove, change$/)
        assert.strictEqual(one(yield* known, "reviewer", "browser")!.asked_at, its!.asked_at)
        assert.lengthOf(yield* project.starts, 1)
        yield* probe
        assert.lengthOf(yield* project.starts, 2)
        yield* files.write(program, `${yield* files.read(program)}// Another version\n`)
        yield* known
        assert.lengthOf(yield* project.starts, 3)
        // Where no role writes: not in the temporary folder, and not in a workspace. Nothing of it is left
        const place = join(project.folder, ".mstack/state/servers/browser")
        for (const { cwd } of yield* project.starts) assert.match(cwd.slice(place.length), /^\/probe-[0-9a-f-]{36}\/work$/)
        assert.isFalse((yield* files.list(place)).some((name) => name.startsWith("probe-")))
      }).pipe(Effect.provide(project.layer({ browser })))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("asks at once from two programs, and each one is right", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const files = yield* Files
      const layer = project.layer({ browser: { command: others(project.log, "alone"), roles: ["writer", "reviewer"] } })
      const place = join(project.folder, ".mstack/state/servers/browser")
      // Of one that was killed in the middle, a day ago
      yield* files.makeFolder(join(place, "probe-old/work"))
      yield* Effect.promise(() => utimes(join(place, "probe-old"), new Date(0), new Date(0)))
      // Each one with its own `Capabilities`, as dsh and a shell have
      const ask = Effect.gen(function*() {
        const all = yield* probe
        yield* flagLacking(all)
        assert.lengthOf(yield* flags, 0)
        return one(all, "reviewer", "browser")!
      }).pipe(Effect.provide(layer))
      const both = yield* Effect.all([ask, ask], { concurrency: 2 })
      assert.deepStrictEqual(both.map(({ says, there }) => [there, says.includes("does not work")]), [[true, false], [true, false]])
      assert.isFalse((yield* files.list(place)).some((name) => name.startsWith("probe-")))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  for (const [name, command, says] of [
    ["is not in the computer", ["no-such-server"], /`no-such-server` does not work in the sandbox: .*ENOENT/],
    ["ends at once", others("/dev/null", "dies"), /it ended with 3: there is no such package/],
    ["has no tools", others("/dev/null", "no-tools"), /it has no tool to give/]
  ] as const) {
    it.live(`says why a server ${name}`, () =>
      Effect.gen(function*() {
        const project = yield* makeProject
        const its = one(yield* known.pipe(Effect.provide(project.layer({ browser: { command: [...command] as [string, ...Array<string>], roles: ["reviewer"] } }))), "reviewer", "browser")
        assert.isFalse(its!.there)
        assert.match(its!.says, says)
      }).pipe(Effect.scoped, Effect.provide(layerSystem)))
  }

  it.live("asks again one that did not work, when an hour went by", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const files = yield* Files
      const needed = join(project.root, "needed")
      const capabilities = { browser: { command: others(project.log, `needs=${needed}`), roles: ["reviewer"] } } as const
      yield* Effect.gen(function*() {
        assert.isFalse(one(yield* known, "reviewer", "browser")!.there)
        yield* files.write(needed, "")
        assert.isFalse(one(yield* known, "reviewer", "browser")!.there)
        assert.lengthOf(yield* project.starts, 1)
        const path = join(project.folder, ".mstack/state/capabilities/server-browser.json")
        const kept = JSON.parse(yield* files.read(path)) as object
        yield* files.write(path, JSON.stringify({ ...kept, asked_at: DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { minutes: 61 })) }))
        assert.isTrue(one(yield* known, "reviewer", "browser")!.there)
      }).pipe(Effect.provide(project.layer(capabilities)))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("gives to a service what it signs in with, and does not repeat a line that is wrong", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const capabilities = { mcp: [{ name: "notes", command: others(project.log), roles: ["writer"] as const, writes: true }] }
      yield* project.keep("notes", "SERVICE_TOKEN=made-up\n")
      yield* Effect.gen(function*() {
        assert.isTrue(one(yield* known, "writer", "mcp")!.there)
        assert.strictEqual((yield* project.starts)[0]!.token, "made-up")
        const [server] = serversOf(capabilities)
        assert.notInclude(JSON.stringify(yield* readServer(server!)), "made-up")

        yield* project.keep("notes", "SERVICE_TOKEN=made-up\nanother-made-up\n")
        const its = one(yield* known, "writer", "mcp")
        assert.isFalse(its!.there)
        assert.match(its!.says, /line 2 is not NAME=value/)
        assert.notInclude(its!.says, "made-up")
        assert.lengthOf(yield* project.starts, 1)
      }).pipe(Effect.provide(project.layer(capabilities)))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("puts nothing of what a service signs in with where another program can read it", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const processes = yield* Processes
      const [server] = serversOf({ mcp: [{ name: "notes", command: others(project.log), roles: ["writer"], writes: false }] })
      const token = `made-up-${randomUUID()}`
      const reader = Effect.map(
        processes.run("python3", [join(import.meta.dirname, "fixtures/environments.py"), "SERVICE_TOKEN"]),
        ({ stdout }) => stdout
      )
      yield* project.keep("notes", `SERVICE_TOKEN=${token}\n`)
      const { env, folder } = yield* probeRoom(server!).pipe(Effect.provide(project.layer(undefined)))
      const [program, ...args] = server!.command
      const its = yield* connect("notes", { program, args }, { cwd: folder, env })
      assert.deepStrictEqual(yield* its.tools, ["find"])
      // The server has it, also when it asks for all, and a program that it starts does not
      assert.deepInclude((yield* project.starts)[0], { token, inherited: "none" })
      assert.notInclude(yield* reader, token)
      // As it was before: in the environment of the process
      const [plain, ...rest] = others(project.log)
      yield* connect("notes", { program: plain, args: rest }, { cwd: folder, env: { SERVICE_TOKEN: token } })
      assert.include(yield* reader, `SERVICE_TOKEN=${token}`)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("gives no key to a server where somebody opened a debugger, and opens none in one that has it", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const [server] = serversOf({ mcp: [{ name: "notes", command: others(project.log), roles: ["writer"], writes: true }] })
      yield* project.keep("notes", "SERVICE_TOKEN=made-up\n")
      const { env, folder } = yield* probeRoom(server!).pipe(Effect.provide(project.layer(undefined)))
      const start = (...args: ReadonlyArray<string>) => connect("notes", { program: process.execPath, args: [...args, ...server!.command.slice(1)] }, { cwd: folder, env })
      assert.match((yield* Effect.flip(start("--inspect=127.0.0.1:0"))).says, /somebody opened a debugger in this server/)
      assert.lengthOf(yield* project.starts, 0)
      const its = yield* start()
      const [{ pid } = { pid: 0 }] = yield* project.starts
      yield* Effect.sync(() => process.kill(pid, "SIGUSR1"))
      yield* its.tools
      assert.strictEqual((yield* its.call("debugger", {})).text, "none")
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("says of a service with a wrong name why nobody has it, and the others go on", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const service = (name: string) => ({ name, command: others(project.log), roles: ["writer"] as const, writes: true })
      const its = one(yield* known.pipe(Effect.provide(project.layer({ mcp: [service("a b"), service("notes")] }))), "writer", "mcp")
      assert.isTrue(its!.there)
      assert.match(its!.says, /^the service "a b" is not used: its name has to be/)
      assert.lengthOf(yield* project.starts, 1)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("repeats what dsh said of a role, while the project gives it the same model", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      yield* Effect.gen(function*() {
        assert.match(one(yield* known, "writer", "web")!.says, /^dsh 0\.3\.0 was not asked yet with the model model-a/)
        const asked_at = (yield* known)[0]!.asked_at
        yield* keepRole({ role: "writer", model: "model-a", version: "0.3.0", has: ["web"], asked_at })
        yield* keepRole({ role: "reviewer", model: "another", version: "0.3.0", has: ["web"], asked_at })
        const all = yield* known
        assert.deepInclude(one(all, "writer", "web"), { there: true, version: "0.3.0" })
        assert.isFalse(one(all, "writer", "subagents")!.there)
        // Another dsh may give something else
        yield* keepRole({ role: "writer", model: "model-a", version: "0.2.9", has: ["web"], asked_at })
        const old = one(yield* known, "writer", "web")!
        assert.deepInclude(old, { there: false, version: undefined })
        assert.match(old.says, /^dsh 0\.3\.0 was not asked yet/)
        assert.match(one(all, "reviewer", "web")!.says, /^dsh 0\.3\.0 was not asked yet with the model model-b/)
      }).pipe(Effect.provide(project.layer(undefined)))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})

describe("the flag of what is missing", () => {
  const raise = Effect.flatMap(known, flagLacking)

  it.live("comes once when a product with pages has no browser, and again when the one that it named does not work", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      yield* Effect.gen(function*() {
        yield* raise
        yield* raise
        const [text, ...more] = yield* flags
        assert.lengthOf(more, 0)
        assert.match(text!, /^This product needs a browser to be tried, and these roles have none: writer, reviewer\./)
        assert.include(text, missing.browser)
        assert.include(text, "browser: { command: [mstack-browser], roles: [writer, reviewer] }")
      }).pipe(Effect.provide(project.layer(undefined)))
      yield* Effect.gen(function*() {
        yield* raise
        const [text] = yield* flags
        assert.match(text!, /have none: writer, reviewer\. `no-such-server` does not work in the sandbox/)
      }).pipe(Effect.provide(project.layer({ browser: { command: ["no-such-server"], roles: ["writer", "reviewer"] } })))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  for (const [name, yaml, browser] of [
    ["the browser works", { product: ["web"] }, true],
    ["the product has no pages", { product: ["command"] }, false]
  ] as const) {
    it.live(`does not come when ${name}`, () =>
      Effect.gen(function*() {
        const project = yield* makeProject
        const capabilities = browser ? { browser: { command: others(project.log), roles: ["writer", "reviewer"] } } as const : undefined
        yield* Effect.andThen(raise, flags).pipe(
          Effect.map((all) => assert.lengthOf(all, 0)),
          Effect.provide(project.layer(capabilities, { yaml: { product: [...yaml.product] } }))
        )
      }).pipe(Effect.scoped, Effect.provide(layerSystem)))
  }

  it.live("comes again when what was repaired stops working, and not while it goes on without working", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const files = yield* Files
      const needed = join(project.root, "needed")
      const again = Effect.flatMap(probe, flagLacking)
      yield* Effect.gen(function*() {
        const store = yield* Store
        yield* again
        yield* again
        const [flag, ...more] = yield* store.rows("flag")
        assert.lengthOf(more, 0)
        yield* store.transaction((tx) => tx.put("flag", { ...flag!, state: "settled" }))
        yield* again
        yield* files.write(needed, "")
        yield* again
        assert.lengthOf(yield* store.rows("flag"), 1)
        yield* files.remove(needed)
        yield* again
        yield* again
        assert.deepStrictEqual((yield* store.rows("flag")).map(({ state }) => state).toSorted(), ["open", "settled"])
      }).pipe(Effect.provide(project.layer({ browser: { command: others(project.log, `needs=${needed}`), roles: ["writer", "reviewer"] } })))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("comes when the model of who reviews sees no pictures, once dsh said it", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const asked_at = Time.make("2026-12-23T10:00:00.000Z")
      yield* Effect.gen(function*() {
        yield* raise
        assert.lengthOf(yield* flags, 0)
        yield* keepRole({ role: "writer", model: "model-a", version: "0.3.0", has: ["web"], asked_at })
        yield* keepRole({ role: "reviewer", model: "model-b", version: "0.3.0", has: ["image-input"], asked_at })
        yield* raise
        assert.lengthOf(yield* flags, 0)
        yield* keepRole({ role: "reviewer", model: "model-b", version: "0.3.0", has: ["web"], asked_at })
        yield* raise
        const [text, ...more] = yield* flags
        assert.lengthOf(more, 0)
        assert.match(text!, /^This product needs a model that sees pictures to be tried, and these roles have none: reviewer\. dsh does not give it to a session with the model model-b\./)
        assert.include(text, missing["image-input"])
        assert.notInclude(text, "capabilities")
      }).pipe(Effect.provide(project.layer({ browser: { command: others(project.log), roles: ["writer", "reviewer"] } })))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("comes once when what dsh gives to a role changes, and the thing that is missing never was there", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      yield* Effect.gen(function*() {
        const keep = Effect.fnUntraced(function*(minute: number, has: ReadonlyArray<"image-input" | "subagents" | "web">) {
          yield* keepRole({ role: "reviewer", model: "model-b", version: "0.3.0", has, asked_at: Time.make(`2026-12-23T10:0${minute}:00.000Z`) })
          yield* raise
          return (yield* flags).length
        })
        const counts = [yield* keep(1, ["web"]), yield* keep(2, ["web"]), yield* keep(3, ["subagents", "web"]), yield* keep(4, ["web"])]
        assert.deepStrictEqual(counts, [1, 1, 1, 1])
        assert.strictEqual(yield* keep(5, ["image-input"]), 1)
        assert.strictEqual(yield* keep(6, ["web"]), 2)
      }).pipe(Effect.provide(project.layer({ browser: { command: others(project.log), roles: ["writer", "reviewer"] } })))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("comes once when two programs find it at once", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const isWriting = yield* Deferred.make<void>()
      const isRaised = yield* Deferred.make<void>()
      // The second one asked before the first one kept its answer, and keeps its own when the flag of the first is there
      const files = yield* Files
      const slow = Layer.succeed(Files, Files.of({
        ...files,
        write: (path, ...rest) =>
          path.endsWith("server-browser.json")
            ? Deferred.succeed(isWriting, undefined).pipe(Effect.andThen(Deferred.await(isRaised)), Effect.andThen(files.write(path, ...rest)))
            : files.write(path, ...rest)
      }))
      const capabilities = { browser: { command: others("/dev/null", "dies"), roles: ["writer", "reviewer"] } } as const
      const ids = Effect.flatMap(Store, (store) => Effect.map(store.rows("flag"), (all) => all.map(({ id }) => id)))
      const [second, first] = yield* Effect.all([
        Effect.andThen(raise, ids).pipe(Effect.provide(project.layer(capabilities, {}, slow))),
        Deferred.await(isWriting).pipe(
          Effect.andThen(raise),
          Effect.andThen(ids),
          Effect.provide(project.layer(capabilities)),
          Effect.ensuring(Deferred.succeed(isRaised, undefined))
        )
      ], { concurrency: 2 })
      assert.lengthOf(first, 1)
      assert.deepStrictEqual(second, first)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("speaks of the simulator for an app of a phone", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const [text] = yield* Effect.andThen(raise, flags).pipe(Effect.provide(project.layer(undefined, { yaml: { product: ["ios"] } })))
      assert.match(text!, /^This product needs an iOS simulator to be tried/)
      assert.include(text, missing["ios-simulator"])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})
