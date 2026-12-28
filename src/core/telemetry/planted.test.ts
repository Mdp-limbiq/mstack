import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { basename, join } from "node:path"
import { setClock } from "../../../test/support/clock.ts"
import { desk, itemFile } from "../../programs/owner-side/fixtures/desk.ts"
import { layerPast } from "../figures/fixtures/past.ts"
import { architectureFile } from "../guidance/fixtures/facturas.ts"
import { Place } from "../program/place.ts"
import { DutyId, dutyMessageId } from "../schema/duties.ts"
import { eventData } from "../schema/events.ts"
import { sha256 } from "../schema/hash.ts"
import { Day } from "../schema/ids.ts"
import { machineTables, projectTables } from "../schema/tables/index.ts"
import { digestLines } from "../schema/telemetry.ts"
import { Files } from "../services/platform.ts"
import { day, filled, hour, put, putInMachine, secret } from "./fixtures/rows.ts"
import { digest } from "./index.ts"

const layer = Layer.provideMerge(
  layerPast({
    at: "2026-12-22T09:00:00.000Z",
    files: {
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "upkeep" }, `El título ${secret}`),
      ...architectureFile(`${day}-${secret}`, { left_out: secret, must_hold: [secret], points: [secret], level: 2 }, `# ${secret}\n`)
    }
  }),
  desk()
)

const session = "00000000-0000-4000-8000-000000000001"

it.effect("a secret and the path of the project, in every text column of every table, are not in the digest", () =>
  Effect.gen(function*() {
    yield* setClock()
    const { path } = yield* (yield* Place).project
    const planted: Array<string> = []
    const row = (table: string, fields: Parameters<typeof filled>[0], more: object = {}) => {
      const its: Record<string, unknown> = { ...filled(fields, path), ...more }
      for (const [column, value] of Object.entries(its)) if (JSON.stringify(value)?.toLowerCase().includes(secret)) planted.push(`${table}.${column}`)
      return its
    }

    // What a row of its table asks of two columns together, and what makes each kind of line come out
    const more: Readonly<Record<string, object>> = {
      review: { architecture_rev: null, mode: null, point: null, state: "passed" },
      change: { into: null, state: "merged" },
      session: { id: session, address: `architect/${day}-${secret}`, change: secret, role: "writer", dsh_session: "its-log" },
      usage: { session }
    }
    for (const [name, table] of Object.entries(projectTables)) {
      if (name !== "event") yield* put(name as keyof typeof projectTables, row(name, table.row.fields, more[name]))
    }
    yield* put("change", { name: "another", state: "abandoned" })
    yield* put("review", row("review", projectTables.review.row.fields, { id: "00000000-0000-4000-8000-000000000002", subject_kind: "architecture", submission: null, architecture_rev: 1, mode: "point", state: "passed" }))
    for (const [name, table] of Object.entries(machineTables)) {
      yield* putInMachine(name as keyof typeof machineTables, row(`machine ${name}`, table.row.fields))
    }

    const state = filled(projectTables.duty_state.row.fields)
    const duty = DutyId.make(state["duty"] as string)
    const message = dutyMessageId({ duty, revision: sha256("x"), given: 0, attempt: 3 })
    yield* put("duty_state", { duty, revision: sha256("x"), given: 1 })
    const events = [
      ...Object.entries(eventData).map(([kind, its]) => ({ kind, data: filled(its.fields, path) })),
      { kind: "session.started", data: { ...filled(eventData["session.started"].fields, path), session, role: "writer" } },
      { kind: "duty.escalated", data: { message } },
      { kind: "service.started", data: { [`${path} ${secret}`]: `${path} ${secret}` } }
    ]
    yield* put("event", ...events.map((one, at) => row("event", projectTables.event.row.fields, { ...one, seq: at + 1, at: at === 0 ? "2026-12-22T09:00:00.000Z" : hour })))
    const called = { type: "tool/call", time: Date.parse(hour), data: { name: "skill", arguments: JSON.stringify({ name: secret }) } }
    yield* (yield* Files).write(join(path, ".mstack/host/sessions", secret, "its-log/session.jsonl"), `${JSON.stringify(called)}\n`)

    const lines = yield* digest(Day.make("2026-12-01"))
    const text = JSON.stringify(lines).toLowerCase()
    expect(text).not.toContain("planted")
    expect(text).not.toContain("sk-live")
    expect(text).not.toContain(path.toLowerCase())
    expect(text).not.toContain(basename(path).toLowerCase())
    expect(text).not.toContain("facturas")

    // And it is not because there was nothing to say, or nothing was planted
    expect(new Set(lines.map((one) => (one as { readonly kind: string }).kind))).toEqual(new Set(Object.keys(digestLines({ models: [], rows: [] }))))
    expect(planted).toEqual(expect.arrayContaining([
      "call.program", "call.output", "failure.program", "usage.model", "usage.change", "session.address", "event.subject", "event.actor", "event.data",
      "check_result.log_path", "review.subject", "change.touches", "submission.conflict", "duty_state.duty", "unwritten_text.text", "machine call.program", "machine salt.name"
    ]))
    expect(lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "calls", program: "other" }),
      expect.objectContaining({ kind: "failures", program: "other" }),
      expect.objectContaining({ kind: "tokens", model: "other" }),
      expect.objectContaining({ kind: "architectures", architecture_kind: "change", level: 2, count: 1, sessions: 1 }),
      expect.objectContaining({ kind: "times", llm_ms: 1 }),
      expect.objectContaining({ kind: "capabilities", row: "other" })
    ]))
  }).pipe(Effect.provide(layer)))
