import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { connect } from "../../../core/capabilities/client.ts"
import { others } from "../../../core/capabilities/fixtures/project.ts"
import { Files } from "../../../core/services/platform.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { deviceOf, deviceVariable } from "./device.ts"
import { makeXcode } from "./fixtures/computer.ts"

const file = (name: string) => ({ program: process.execPath, args: [join(import.meta.dirname, `${name}.ts`)] })
const failureOf = <A, R>(work: Effect.Effect<A, { readonly message: string }, R>) => Effect.map(Effect.flip(work), (error) => "says" in error ? String(error.says) : error.message)

describe("mstack-only-reads", () => {
  it.live("gives only the tools that say that they only read, and answers for the others", () =>
    Effect.gen(function*() {
      const cwd = yield* (yield* Files).temporaryFolder("mstack-reads")
      const { args, program } = file("only-reads")
      const its = yield* connect("notes", { program, args: [...args, ...others()] }, { cwd })
      assert.strictEqual(its.version, "1.4.0")
      assert.deepStrictEqual(yield* its.tools, ["find"])
      assert.strictEqual((yield* its.call("find", {})).text, "find was done")
      for (const name of ["remove", "change", "unknown"]) {
        assert.match(yield* failureOf(its.call(name, {})), new RegExp(`\`${name}\` is not one of the tools that only read`))
      }
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("ends with the server, and says what it said", () =>
    Effect.gen(function*() {
      const cwd = yield* (yield* Files).temporaryFolder("mstack-reads")
      const { args, program } = file("only-reads")
      const failed = (command: ReadonlyArray<string>) => failureOf(connect("notes", { program, args: [...args, ...command] }, { cwd }))
      assert.match(yield* failed(others("/dev/null", "dies")), /it ended with 3: there is no such package/)
      assert.match(yield* failed(["no-such-server"]), /ENOENT/)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})

// With a made-up `xcrun`: the real one needs Xcode.
describe("mstack-simulator", () => {
  const session = "s-1"
  const start = Effect.fnUntraced(function*(xcode: { readonly path: string }, env: Readonly<Record<string, string>> = {}) {
    const cwd = yield* (yield* Files).temporaryFolder("mstack-simulator")
    return yield* connect("ios-simulator", file("simulator"), { cwd, env: { PATH: xcode.path, [deviceVariable]: deviceOf(session), ...env } })
  })

  it.live("says the iOS that it simulates, and fails when Xcode has none", () =>
    Effect.gen(function*() {
      const xcode = yield* makeXcode
      const its = yield* start(xcode, { MSTACK_PROBE: "1" })
      assert.strictEqual(its.version, "iOS 27.0")
      assert.deepStrictEqual(yield* its.tools, ["install", "launch", "open", "picture", "appearance", "logs"])
      yield* xcode.keepRuntimes("watchOS 27.0")
      assert.match(yield* failureOf(start(xcode, { MSTACK_PROBE: "1" })), /Xcode has no iOS to simulate/)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("goes on after a `simctl` that does not end", () =>
    Effect.gen(function*() {
      const xcode = yield* makeXcode
      yield* xcode.keep([{ udid: "ITS-OWN", name: deviceOf(session), state: "Booted" }])
      const its = yield* start(xcode, { MSTACK_LONGEST_CALL: "5000" })
      assert.match(yield* failureOf(its.call("open", { url: "hangs://" })), /`open` did not end in 5 seconds\. It was stopped/)
      assert.strictEqual((yield* its.call("launch", { app: "com.example.app" })).text, "com.example.app: 4242")
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("drives the device of its session, and no other", () =>
    Effect.gen(function*() {
      const xcode = yield* makeXcode
      yield* xcode.keep([{ udid: "OF-THE-OWNER", name: "iPhone 17", state: "Booted" }])
      const its = yield* start(xcode)
      assert.match(yield* failureOf(its.call("picture", {})), /this session has no device/)
      yield* xcode.keep([...yield* xcode.devices, { udid: "ITS-OWN", name: deviceOf(session), state: "Booted" }])
      const [picture] = (yield* its.call("picture", {})).content
      assert.strictEqual(Buffer.from(picture!.data!, "base64").toString(), "a picture")
      assert.strictEqual((yield* its.call("launch", { app: "com.example.app" })).text, "com.example.app: 4242")
      yield* its.call("open", { url: "https://example.com" })
      yield* its.call("appearance", { mode: "dark" })
      assert.strictEqual((yield* its.call("logs", { process: "App", minutes: 2 })).text, "the app said something")
      assert.match(yield* failureOf(its.call("install", { path: "/no/such.app" })), /is not an app: it has no identifier/)
      const asked = yield* xcode.asked
      assert.lengthOf(asked, 5)
      assert.isTrue(asked.every((line) => line.includes("ITS-OWN")))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})
