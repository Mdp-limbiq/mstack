import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { makeWorld } from "../../../test/support/world.ts"
import { Files, Processes } from "../../core/services/platform.ts"
import { layerSystem } from "../../platform/layer.ts"

// The board and the events as commands of what was built, over a real project.

const root = fileURLToPath(new URL("../../../", import.meta.url))

const built = Effect.gen(function*() {
  const world = yield* makeWorld()
  const files = yield* Files
  const processes = yield* Processes
  const dist = join(world.root, "dist")
  expect(yield* processes.run(process.execPath, ["build.mjs"], { cwd: root, env: { MSTACK_DIST: dist } })).toMatchObject({ exitCode: 0 })
  const chat = join(world.root, "chat")
  yield* files.makeFolder(chat)
  const mstack = (args: ReadonlyArray<string>, stdin = "") =>
    processes.run(process.execPath, [join(dist, "mstack.mjs"), ...args], {
      cwd: chat,
      cleanEnv: true,
      env: { ...world.env, CLAUDE_CODE_SESSION_ID: "chat-1" },
      stdin
    })
  const printed = (args: ReadonlyArray<string>, stdin?: string) =>
    Effect.map(mstack(args, stdin), ({ exitCode, stderr, stdout }) => {
      expect({ args, exitCode, stderr }).toEqual({ args, exitCode: 0, stderr: "" })
      return stdout
    })
  yield* printed(["controller", "here", "--tool", "claude", "--project", world.project])
  const draft = JSON.parse(yield* printed(["request", "draft", "--json"], "Facturas con fecha")) as { readonly id: string; readonly hash: string }
  yield* printed(["request", "confirm", draft.id, "--text", draft.hash])
  return { files, mstack, printed }
})

describe("what was built", () => {
  it.live("prints the events and the figures, one JSON for each line", () =>
    Effect.gen(function*() {
      const { mstack, printed } = yield* built
      const lines = (yield* printed(["events"])).trimEnd().split("\n").map((line) => JSON.parse(line))
      expect(lines.map(({ seq }) => seq)).toEqual(lines.map((_, at) => at + 1))
      expect(lines.map(({ kind }) => kind)).toContain("request.confirmed")
      expect(yield* printed(["events", "--since", String(lines.length)])).toBe("")
      const days = (yield* printed(["events", "--stats"])).trimEnd().split("\n").map((line) => JSON.parse(line))
      expect(days[0]).toMatchObject({ day: lines[0].at.slice(0, 10), figures: { changes: { opened: 0 }, waits: [] } })
      expect(yield* mstack(["events", "--stats", "--follow"])).toMatchObject({ exitCode: 2 })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("writes the page and prints its path, and the page has each line of `status`", () =>
    Effect.gen(function*() {
      const { files, printed } = yield* built
      const page = yield* files.read((yield* printed(["board"])).trim())
      const lines = (yield* printed(["status", "--json"])).trimEnd().split("\n").map((line) => JSON.parse(line))
      expect(lines.length).toBeGreaterThan(0)
      expect([...page.matchAll(/ data-line="([^"]*)"/g)].map(([, one]) => one).sort()).toEqual(lines.map(({ about, subject }) => `${about} ${subject}`).sort())
      expect(page).toContain("Facturas con fecha")
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})
