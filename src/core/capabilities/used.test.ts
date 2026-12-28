import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { zstdCompressSync } from "node:zlib"
import { layerSystem } from "../../platform/layer.ts"
import { address, at, base } from "../guidance/fixtures/facturas.ts"
import { AccountId, ChangeName, Day, Line, Uuid } from "../schema/ids.ts"
import type { TeamRole } from "../schema/ids.ts"
import { Capabilities } from "../services/capabilities.ts"
import { Files } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { makeProject, others } from "./fixtures/project.ts"
import { countUsed } from "./index.ts"

const called = (name: string, day: string, given: object = {}) =>
  `${JSON.stringify({ type: "tool/call", time: Date.parse(`${day}T12:00:00Z`), data: { id: "1", name, arguments: JSON.stringify(given) } })}\n`
const other = `${JSON.stringify({ type: "message/added", time: 1, data: { text: "\"tool/call\" is only a word here" } })}\n`

/** A session of the state, and its log of dsh in as many parts as it was written in. */
const session = Effect.fnUntraced(function*(folder: string, role: TeamRole, change: string | null, parts: ReadonlyArray<Uint8Array>, file = "session.v1.jsonl.zstd") {
  const files = yield* Files
  const id = randomUUID()
  yield* files.write(join(folder, ".mstack/host/sessions/--its-folder--", id, file), Buffer.concat(parts))
  yield* (yield* Store).transaction((tx) =>
    tx.insert("session", {
      id: Uuid.make(id),
      address: address(change === null ? "general-cto" : `${role}/${change}`),
      role,
      change: change === null ? null : ChangeName.make(change),
      account: AccountId.make("main"),
      model: "model-a",
      effort: "high",
      workspace: folder,
      wanted: "stop",
      state: "ended",
      dsh_session: id,
      brief_path: null,
      brief_sha256: null,
      turn: 1,
      tokens: 0,
      last_seen_at: null,
      end_reason: null
    }))
})
const part = (...lines: ReadonlyArray<string>) => zstdCompressSync(lines.join(""))

const world = Effect.fnUntraced(function*(folder: string) {
  yield* (yield* Store).transaction((tx) =>
    tx.insert("change", {
      name: ChangeName.make("dates"),
      item: null,
      line: Line.make("web"),
      kind: "fix",
      writer: address("writer/dates"),
      opened_base: base,
      into: null,
      swarm: false,
      state: "open",
      touches: [],
      opened_at: at("09:00"),
      ended_at: null
    } as never))
  yield* session(folder, "writer", "dates", [
    part(called("bash", "2026-12-01"), other),
    part(called("bash", "2026-12-20"), called("skill", "2026-12-20", { name: "engineering" }), called("mcp__notes__find", "2026-12-20"))
  ])
  // dsh was killed while it wrote the last part
  const torn = part(...Array.from({ length: 2000 }, (_, count) => called("bash", "2026-12-20", { count, noise: randomUUID() })))
  yield* session(folder, "writer", "dates", [part(called("edit", "2026-12-20")), torn.subarray(0, torn.length - 40)])
  yield* session(folder, "general-cto", null, [Buffer.from(
    called("send", "2026-12-20") + called("research_ask", "2026-12-20", { questions: [{}, {}, {}] }) + called("research_ask", "2026-12-20", { questions: [{}] })
  )], "session.jsonl")
})

describe("the count of what was opened", () => {
  it.live("counts by role and kind of change, also what nobody used", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      const service = (name: string) => ({ name, command: others(project.log), roles: ["writer"] as const, writes: true })
      yield* Effect.gen(function*() {
        yield* world(project.folder)
        const all = yield* countUsed()
        const of = (role: string, name: string) => all.find((its) => its.role === role && its.name === name)
        assert.deepStrictEqual(of("writer", "skill/engineering"), { role: "writer", kind: "fix", name: "skill/engineering", sessions: 1, times: 1, of: 2 })
        assert.deepInclude(of("writer", "mcp__notes__find"), { sessions: 1, times: 1 })
        assert.deepInclude(of("writer", "bash"), { sessions: 2 })
        assert.isAbove(of("writer", "bash")!.times, 100)
        // Nobody used them, and they could
        assert.deepInclude(of("writer", "mcp__tickets"), { sessions: 0, times: 0, of: 2 })
        assert.isUndefined(of("writer", "mcp__notes"))
        assert.isDefined(all.find(({ name, role, times }) => role === "writer" && name.startsWith("skill/") && times === 0))
        assert.deepInclude(of("general-cto", "send"), { kind: null, times: 1, of: 1 })
        assert.isUndefined(of("general-cto", "mcp__tickets"))
        // One for each question, and not for each time that they were sent
        assert.deepInclude(of("general-cto", "research_ask"), { times: 2, sessions: 1 })
        assert.deepInclude(of("general-cto", "researcher"), { times: 4, sessions: 1 })
        assert.isUndefined(of("writer", "researcher"))
      }).pipe(Effect.provide(project.layer({ mcp: [service("notes"), service("tickets")] })))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("counts from a day on, and nothing when there is no log", () =>
    Effect.gen(function*() {
      const project = yield* makeProject
      yield* Effect.gen(function*() {
        assert.lengthOf(yield* countUsed(), 0)
        yield* world(project.folder)
        const { used } = yield* Capabilities
        const since = yield* used(Day.make("2026-12-10"))
        assert.strictEqual(since.find(({ name }) => name === "skill/engineering")!.times, 1)
        const all = yield* used()
        const bash = (rows: typeof all) => rows.find(({ name }) => name === "bash")!.times
        assert.strictEqual(bash(all) - bash(since), 1)
        assert.lengthOf(yield* used(Day.make("2027-01-01")), 0)
      }).pipe(Effect.provide(project.layer(undefined)))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})
