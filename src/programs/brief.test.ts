import { assert, describe, it } from "@effect/vitest"
import { Effect, Stream } from "effect"
import { TestClock } from "effect/testing"
import { fileURLToPath } from "node:url"
import { address, at, changeFile, facturas, itemFile, uuid } from "../core/guidance/fixtures/facturas.ts"
import { expectedOf } from "../core/guidance/index.ts"
import { Records } from "../core/services/records.ts"
import type { Caller } from "../core/program/caller.ts"
import { Guidance } from "../core/services/guidance.ts"
import { makeWorld } from "../../test/support/world.ts"
import { Processes } from "../core/services/platform.ts"
import { importModule } from "../modules.ts"
import { layerSystem } from "../platform/layer.ts"
import brief, { pieces } from "./brief.ts"

const layer = facturas({
  yaml: { product: ["web"] },
  project: { capabilities: { browser: { command: ["browser"], roles: ["reviewer"] } } as never },
  records: { ...changeFile("invoice-dates"), ...itemFile("WEB-014", "The date of an invoice") }
})
const run = (who: string, { caller = { _tag: "Service" }, sources = false }: { readonly caller?: Caller; readonly sources?: boolean } = {}) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(new Date(at("11:00")).getTime())
    const result = brief.run("only", { address: address(who), sources }, { caller, requestId: uuid(1) })
    return yield* (Stream.isStream(result) ? Effect.die("one text") : result as Effect.Effect<string, unknown, Guidance>)
  })

describe("mstack brief", () => {
  it.effect("prints the prompt that a session of that address gets", () =>
    Effect.gen(function*() {
      const text = yield* run("writer/invoice-dates")
      const project = (yield* (yield* Records).get("project")).value.header
      const has = expectedOf(project, "writer")
      assert.isFalse(has.has("browser"))
      assert.isTrue(expectedOf(project, "reviewer").has("browser"))
      const session = yield* (yield* Guidance).brief(address("writer/invoice-dates"), has)
      assert.equal(text, session.text)
      assert.deepStrictEqual(session.missing.map(({ need }) => need), ["browser"])
    }).pipe(Effect.provide(layer)))

  it.effect("with --sources says where each line comes from", () =>
    Effect.gen(function*() {
      const plain = yield* run("general-cto")
      const text = yield* run("general-cto", { sources: true })
      assert.match(text, /^\[guidance\/roles\/general-cto\.md:\d+, project\.yaml\] .*Facturas/m)
      assert.strictEqual(text.split("\n").map((line) => line.replace(/^\[[^\]]*\] /, "")).join("\n"), plain)
    }).pipe(Effect.provide(layer)))

  it.effect("does not give the part of the owner's chat to another chat", () =>
    Effect.gen(function*() {
      const caller: Caller = { _tag: "Chat", chats: [{ tool: "claude", id: "another" }] }
      const refused = yield* Effect.flip(run("controller", { caller })) as Effect.Effect<{ readonly rule: string }>
      assert.strictEqual(refused.rule, "not-the-controller")
      assert.match(yield* run("general-cto", { caller, sources: true }), /^\[guidance\/roles\/general-cto\.md:\d+/m)
      assert.match(yield* run("controller", { caller: { _tag: "Controller", tool: "claude", chat: "mine" }, sources: true }), /^\[guidance\/roles\/controller\.md:\d+/m)
    }).pipe(Effect.provide(layer)))

  // The registered chat was checked on the owner's computer, and `MSTACK_CALLER` is all that crosses
  for (const [tool, says, not] of [
    ["codex", "there is nothing to leave running", "`mstack wait`"],
    ["claude", "Make sure that the wait is running: `mstack wait`", "nothing to leave running"]
  ] as const) {
    it.effect(`on a server, a chat of ${tool} gets the step of its own tool`, () =>
      Effect.gen(function*() {
        const text = yield* run("controller", { caller: { _tag: "Controller", tool, chat: "x" } })
        assert.include(text, says)
        assert.notInclude(text, not)
        assert.include(text, "the one where this chat is open")
        assert.include(text, "a server, and not the computer of this chat")
        // The lease is in the store of the other computer
        assert.notInclude(text, "The wait is")
      }).pipe(Effect.provide(layer)))
  }

  it.effect("for who asks from a terminal, with no chat registered, no step says how it waits", () =>
    Effect.gen(function*() {
      const text = yield* run("controller", { caller: { _tag: "Owner", inputIsTerminal: true } })
      assert.notInclude(text, "`mstack wait`")
      assert.notInclude(text, "nothing to leave running")
      assert.include(text, "this computer")
    }).pipe(Effect.provide(layer)))

  it.effect("refuses an address with nobody", () =>
    Effect.gen(function*() {
      const refused = yield* Effect.flip(run("writer/nothing")) as Effect.Effect<{ readonly rule: string }>
      assert.strictEqual(refused.rule, "no-such-address")
    }).pipe(Effect.provide(layer)))
})

describe("the pieces that it needs", () => {
  for (const [path, name] of Object.values(pieces)) {
    it(`${path} gives ${name}`, async () => {
      assert.property(await importModule(path)!, name)
    })
  }

  const main = fileURLToPath(new URL("../main.ts", import.meta.url))
  for (const who of ["general-cto", "controller"]) {
    it.live(`\`mstack brief ${who}\` in a real project prints it`, () =>
      Effect.gen(function*() {
        const world = yield* makeWorld()
        const { exitCode: code, stderr, stdout } = yield* (yield* Processes).run(process.execPath, [main, "brief", who, "--sources"], {
          cwd: world.project,
          env: { ...world.env, MSTACK_CALLER: "service" },
          cleanEnv: true
        })
        assert.deepStrictEqual({ code, stderr }, { code: 0, stderr: "" })
        assert.include(stdout, `[guidance/roles/${who}.md:`)
        assert.include(stdout, "Facturas")
      }).pipe(Effect.scoped, Effect.provide(layerSystem)), 30_000)
  }
})
