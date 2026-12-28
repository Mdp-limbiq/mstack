import { describe, expect, it } from "@effect/vitest"
import { Clock, Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { makeWorld } from "../../../test/support/world.ts"
import { Files, Processes } from "../../core/services/platform.ts"
import { importModule } from "../../modules.ts"
import { layerSystem } from "../../platform/layer.ts"
import { decisionFile, itemFile, requestFile } from "./fixtures/desk.ts"
import { layerOf, pieces } from "./layer.ts"

const root = fileURLToPath(new URL("../../../", import.meta.url))

describe("the pieces that the owner's side takes from others", () => {
  const failure = (path: string, name: string) => Effect.flip(Effect.scoped(Layer.build(layerOf<never, never>(path, name))))

  it.effect("says that the file is missing, or that the name is", () =>
    Effect.gen(function*() {
      expect(yield* failure("core/nothing/index", "layerNothing")).toMatchObject({
        _tag: "Unavailable",
        needs: "src/core/nothing/index.ts",
        says: "this build of mstack does not have it"
      })
      const here = "programs/owner-side/layer"
      expect(yield* failure(here, "layerNothing")).toMatchObject({
        _tag: "Unavailable",
        needs: `\`layerNothing\` of src/${here}.ts`,
        says: "the file is in this build of mstack, and has nothing with that name"
      })
    }))

  for (const [path, name] of Object.values(pieces)) {
    it(`src/${path}.ts has ${name}`, async () => {
      expect(Layer.isLayer((await importModule(path) as unknown as Record<string, unknown>)[name])).toBe(true)
    })
  }

  it.live("what was built runs each program", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      const files = yield* Files
      const processes = yield* Processes
      const dist = join(world.root, "dist")
      const built = yield* processes.run(process.execPath, ["build.mjs"], { cwd: root, env: { MSTACK_DIST: dist } })
      expect(built).toMatchObject({ exitCode: 0 })

      const chat = join(world.root, "chat")
      yield* files.makeFolder(chat)
      const mstack = (args: ReadonlyArray<string>, input = "") =>
        processes.run(process.execPath, [join(dist, "mstack.mjs"), ...args], {
          cwd: chat,
          cleanEnv: true,
          env: { ...world.env, CLAUDE_CODE_SESSION_ID: "chat-1" },
          stdin: input
        })
      const printed = (args: ReadonlyArray<string>, input?: string) =>
        Effect.map(mstack(args, input), ({ exitCode, stderr, stdout }) => {
          expect({ args, exitCode, stderr }).toEqual({ args, exitCode: 0, stderr: "" })
          return stdout
        })

      yield* printed(["controller", "here", "--tool", "claude", "--project", world.project])
      const status = printed(["status"])
      expect(yield* status).toBe("Nothing moves and nothing waits.\n")
      yield* printed(["request", "draft"], "Facturas con fecha")
      expect(yield* status).toMatch(/draft, «Facturas con fecha», waits for the owner to confirm it, since /)
      expect(yield* printed(["inbox"])).toContain("Facturas con fecha")
      // With an id, as every call of a project on a server: it is kept in the real store, and says the same twice
      const twice = Effect.fnUntraced(function*(args: ReadonlyArray<string>, input?: string) {
        const all = [...args, "--json", "--request-id", randomUUID()]
        const first = yield* printed(all, input)
        expect(yield* printed(all, input)).toBe(first)
        return JSON.parse(first) as Record<string, string>
      })
      const night = "---\nlimit: {words: de noche no, not_between: [\"22:00\", \"08:00\"]}\n---\n\nFacturas con hora"
      const { hash, id, limit } = yield* twice(["request", "draft"], night)
      expect(limit).toBe("no trabaja entre las 22:00 y las 8:00.")
      expect((yield* twice(["inbox", "--shown", `request/${id}@${hash}`]))["progress"]).toContain("Facturas con hora")
      // A request that waits for its own limit is in the line of every program that gives it
      const now = yield* Clock.currentTimeMillis
      const hour = (millis: number) => new Date(millis).toISOString().slice(11, 16)
      const limited = { words: "ahora no", not_between: [hour(now - 60_000), hour(now + 7_200_000)], time_zone: "UTC", until_used_percent: null }
      yield* world.commitRecords({
        "requests/2026-12-22-totales.md": requestFile({ state: "confirmed", limit: limited }, "Quiero totales.", "Totales"),
        "backlog/WEB-009.md": itemFile("WEB-009", { request: "2026-12-22-totales" }),
        "decisions/2026-12-22-precio.md": decisionFile({ asked_by: "general-cto" })
      }, "A request with a limit")
      const waits = "Esperan por el límite que pusiste: «Totales», hasta "
      expect(yield* printed(["progress"])).toContain(waits)
      expect((yield* twice(["inbox", "--shown", `request/${id}@${hash}`]))["progress"]).toContain(waits)
      const [mark] = /decision\/2026-12-22-precio@[0-9a-f]+/.exec(yield* printed(["inbox"]))!
      yield* printed(["inbox", "--shown", mark])
      expect((yield* twice(["answer", "2026-12-22-precio", "--option", "A"], "Un precio fijo"))["progress"]).toContain(waits)
      expect(yield* mstack(["answer", "2026-12-23-nada", "--option", "other"], "Dale")).toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining("no-such-decision")
      })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})
