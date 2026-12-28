import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { setClock } from "../../test/support/clock.ts"
import { layerMachineStore } from "../../test/support/store.ts"
import { defaultProject, makeWorld } from "../../test/support/world.ts"
import { waitSteps } from "../core/guidance/of-controller.ts"
import { waitLease } from "../core/guidance/index.ts"
import type { Caller } from "../core/program/caller.ts"
import { Place } from "../core/program/place.ts"
import { printYaml } from "../core/schema/codec.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { Time } from "../core/schema/ids.ts"
import { Files, Processes } from "../core/services/platform.ts"
import type { Locks } from "../core/services/platform.ts"
import { MachineStore } from "../core/services/store.ts"
import { layerSystem } from "../platform/layer.ts"
import brief from "../programs/brief.ts"
import type { Ask } from "./ask.ts"
import { asks } from "./fixtures/asked.ts"
import { makeOwner } from "./fixtures/folder.ts"
import type { Owner } from "./fixtures/folder.ts"
import { chatFiles } from "./layers.ts"

// The brief of the chat of several projects, that names none.

const parts = (since: ReadonlyArray<string>, now: ReadonlyArray<string>) =>
  [
    "You are the owner's chat for a project.",
    "",
    // A text of the project may have the same label
    "**Now**",
    "- Not this.",
    "",
    ...(since.length === 0 ? [] : ["**Since your last turn**", ...since.map((one) => `- ${one}`), ""]),
    "**Now**",
    ...now.map((one) => `- ${one}`),
    "- The wait is not running."
  ].join("\n")

let owner: Owner
let others: ReturnType<typeof asks>
beforeEach(() => {
  owner = makeOwner()
  others = asks()
  others.answers["brief"] = (_, project) =>
    Stream.make(project?.name === "facturas"
      ? parts(["The dates of Tokyo merged."], ["One decision was not shown yet: `decision/2026-12-23-tax`."])
      : parts([], ["Nothing waits for the owner."]))
})
afterEach(() => owner.remove())

const chat: Caller = { _tag: "Controller", tool: "claude", chat: "chat-1" }
const run = (folder: string, { caller = chat, project, sources = false }: { readonly caller?: Caller; readonly project?: string; readonly sources?: boolean } = {}) =>
  brief.run("only", { address: "controller" as never, sources }, { caller, requestId: "00000000-0000-4000-8000-000000000001" as never }).pipe(
    Effect.provideService(Place, owner.place(folder, project))
  ) as Effect.Effect<string, { readonly rule?: string; readonly says: string }, MachineStore | Files | Locks | Ask>
const test = (name: string, body: () => Effect.Effect<void, unknown, MachineStore | Files | Locks | Ask>) =>
  it.effect(name, () =>
    Effect.andThen(setClock(), body()).pipe(Effect.provide(Layer.mergeAll(layerMachineStore, chatFiles, Layer.suspend(() => others.layer)))))

/** The last part, that is what moves. */
const nowIn = (text: string) => text.slice(text.lastIndexOf("**Now**\n") + 8).split("\n")

describe("the brief of a portfolio, with no project named", () => {
  test("has what each project says, with its name, and the wait once", () =>
    Effect.gen(function*() {
      const text = yield* run(owner.portfolio(["facturas", "agenda"], { tool: "claude", id: "chat-1" }))
      assert.include(text, "`facturas` and `agenda`")
      assert.include(text, waitSteps.claude)
      const since = "- facturas: The dates of Tokyo merged."
      assert.include(text, since)
      assert.isBelow(text.indexOf(since), text.lastIndexOf("**Now**"))
      assert.deepStrictEqual(nowIn(text), [
        "- facturas: One decision was not shown yet: `decision/2026-12-23-tax`.",
        "- agenda: Nothing waits for the owner.",
        "- The wait is not running."
      ])
      assert.notInclude(text, "Not this")
      assert.notMatch(text, /\{\{|undefined/)
      // Each one is asked for the prompt of its own controller, and not as the chat of the portfolio
      assert.deepStrictEqual(others.asked, ["facturas", "agenda"].map((project) => ({ name: "brief", given: { address: "controller" }, project, caller: { _tag: "Service" } })))
    }))

  test("says that the wait runs, when it does", () =>
    Effect.gen(function*() {
      const folder = owner.portfolio(["facturas", "agenda"], { tool: "claude", id: "chat-1" })
      yield* (yield* MachineStore).transaction((tx) =>
        tx.insert("lease", { name: waitLease("chat-1"), holder: "one", expires_at: Time.make("2999-01-01T00:00:00.000Z") }))
      assert.strictEqual(nowIn(yield* run(folder)).at(-1), "- The wait is running.")
    }))

  test("in the other tool there is nothing to leave running", () =>
    Effect.gen(function*() {
      const text = yield* run(owner.portfolio(["facturas", "agenda"], { tool: "codex", id: "chat-1" }), { caller: { _tag: "Controller", tool: "codex", chat: "chat-1" } })
      assert.include(text, waitSteps.codex)
      assert.notInclude(text, "The wait is")
    }))

  test("a project that cannot be read is named with the reason, and hides no other one", () =>
    Effect.gen(function*() {
      const answer = others.answers["brief"]!
      others.answers["brief"] = (given, project) =>
        project?.name === "agenda" ? Stream.fail(new Unavailable({ needs: "agenda", says: "no route to host." })) : answer(given, project)
      const text = yield* run(owner.portfolio(["facturas", "agenda"], { tool: "claude", id: "chat-1" }))
      assert.include(text, "- facturas: One decision was not shown yet")
      assert.include(text, "- agenda: it could not be read, because no route to host.\n")
    }))

  test("one with a controller of its own is only read, and says so", () =>
    Effect.gen(function*() {
      const folder = owner.portfolio(["facturas", "agenda"], { tool: "claude", id: "chat-1" })
      owner.giveTo("agenda", join(owner.root, "agenda controller"))
      assert.include(yield* run(folder), "`facturas` and `agenda`, that has its own controller and you only read")
    }))

  test("another chat of that folder does not get it", () =>
    Effect.gen(function*() {
      const folder = owner.portfolio(["facturas", "agenda"], { tool: "claude", id: "chat-1" })
      const refused = yield* Effect.flip(run(folder, { caller: { _tag: "Chat", chats: [{ tool: "claude", id: "chat-2" }] } }))
      assert.strictEqual(refused.rule, "not-the-controller")
      assert.deepStrictEqual(others.asked, [])
    }))

  test("says all that waits with five projects that say a lot", () =>
    Effect.gen(function*() {
      others.answers["brief"] = () =>
        Stream.make(parts(Array.from({ length: 10 }, (_, at) => `The change number ${at} that fixes the dates of the invoices of Tokyo merged.`), ["One decision was not shown yet: `decision/2026-12-23-tax`. Two more wait after it."]))
      const names = ["one", "two", "three", "four", "five"]
      const text = yield* run(owner.portfolio(names, { tool: "claude", id: "chat-1" }))
      assert.lengthOf(nowIn(text), 6)
    }))

  test("with --sources says where each line comes from", () =>
    Effect.gen(function*() {
      const text = yield* run(owner.portfolio(["facturas", "agenda"], { tool: "claude", id: "chat-1" }), { sources: true })
      assert.match(text, /^\[guidance\/roles\/portfolio-controller\.md:\d+, controller\.yaml\] .*`facturas` and `agenda`/m)
    }))
})

describe("in real projects", () => {
  const main = fileURLToPath(new URL("../main.ts", import.meta.url))

  it.live("`mstack brief controller` and the start of the chat, also after a compaction, give the prompt of the portfolio", () =>
    Effect.gen(function*() {
      const roles = { ...defaultProject.roles, architect: defaultProject.roles["general-cto"]! }
      const world = yield* makeWorld({ project: { roles } })
      const other = yield* makeWorld({ project: { name: "Agenda", roles } })
      const files = yield* Files
      const processes = yield* Processes
      const folder = join(world.root, "portfolio")
      const row = (name: string, path: string) => ({ name, path, host: null, controller: folder })
      yield* files.write(join(world.home, ".mstack", "projects.yaml"), printYaml({ format: "2.0", projects: [row("facturas", world.project), row("agenda", other.project)] }))
      yield* files.write(join(folder, "controller.yaml"), printYaml({
        format: "2.0",
        projects: ["facturas", "agenda"],
        chat: { tool: "claude", id: "chat-1", registered_at: "2026-12-23T09:00:00.000Z" }
      }))
      const mstack = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>>, stdin?: string) =>
        processes.run(process.execPath, [main, ...args], { cwd: folder, env: { ...world.env, ...env }, cleanEnv: true, ...(stdin === undefined ? {} : { stdin }) })

      const printed = yield* mstack(["brief", "controller"], { MSTACK_CALLER: "service" })
      assert.deepStrictEqual({ code: printed.exitCode, stderr: printed.stderr }, { code: 0, stderr: "" })
      assert.include(printed.stdout, "`facturas` and `agenda`")
      assert.include(printed.stdout, "- facturas: Nothing waits for the owner.\n- agenda: Nothing waits for the owner.\n- The wait is not running.")

      for (const source of ["startup", "compact"]) {
        const started = yield* mstack(["hook", "start", "--tool", "claude"], {}, JSON.stringify({ session_id: "chat-1", source, cwd: folder, hook_event_name: "SessionStart" }))
        assert.strictEqual(started.exitCode, 0, started.stderr)
        assert.strictEqual(JSON.parse(started.stdout).hookSpecificOutput.additionalContext, printed.stdout.trim(), source)
      }

      // With the project named, it is the prompt of that one
      const one = yield* mstack(["brief", "controller", "--project", "agenda"], { MSTACK_CALLER: "service" })
      assert.strictEqual(one.exitCode, 0, one.stderr)
      assert.include(one.stdout, "Agenda")
      assert.notInclude(one.stdout, "`facturas`")
      // And a role of the team is always of one
      const role = yield* mstack(["brief", "general-cto"], { MSTACK_CALLER: "service" })
      assert.strictEqual(role.exitCode, 2)
      assert.include(role.stderr, "--project")
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
})
