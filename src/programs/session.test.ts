import { releasedV4SessionFormatCodec as v4 } from "@deepseek-ai/dsh-session-format-v3-to-v4"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { zstdCompressSync } from "node:zlib"
import { parseCommand } from "../core/program/arguments.ts"
import { Place } from "../core/program/place.ts"
import { sha256 } from "../core/schema/hash.ts"
import { sessionTable } from "../core/schema/tables/session.ts"
import { chat, generalCto, read, refusal } from "./owner-side/fixtures/desk.ts"
import session from "./session.ts"
import { storeOf } from "./setup/copies.ts"

const address = "writer/dates"
const key = `ghp_${"a1B2".repeat(9)}`
const text = (text: string) => ({ type: "text", text })
const append = { surfaceOp: "append" }
const source = { kind: "model", provider: "example", model: "small" }

/** A header frame and two batches in the physical format that dsh writes. */
const log = (id: string, answer: string) => {
  const header = v4.encodeHeader({ version: 4, id, createdAt: 1, isSeeded: false, delegationDepth: 0 }, 0)
  const frame = (rows: ReadonlyArray<unknown>) => zstdCompressSync(rows.map((row) => JSON.stringify(row) + "\n").join(""))
  const call = { name: "read_file", arguments: JSON.stringify({ path: "dates.ts" }) }
  const first = { turn: 1, step: 1 }
  const next = { turn: 1, step: 2 }
  const end = { turn: 2, step: 1 }
  const reason = { kind: "completed" }
  const system = { kind: "system-prompt", complete: true, reset: true, sections: [{ state: "active", order: 0, name: "mstack:brief", contentIndex: 0 }] }
  const events = [
    { type: "turn/start", data: { turn: 1 } },
    { type: "step/start", data: first },
    { type: "system/message", ...append, data: { ...first, message: { id: "s", role: "system", source: system, content: [text("Check invoice dates.")] } } },
    { type: "user/message", ...append, data: { id: "u", role: "user", content: [text("Read the file.")], source: { kind: "mstack", given: true } } },
    { type: "assistant/message", ...append, data: { ...first, stream: [], usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 5 },
      message: { id: "a", role: "assistant", source, content: [{ type: "tool-call", id: "one", ...call }] } } },
    { type: "tool/call", data: { ...first, callId: "one", ...call } },
    { type: "tool/result", ...append, data: { ...first, message: { id: "t", role: "tool", toolCallId: "one",
      source: { kind: "tool", callId: "one" }, content: [text(`const due = 10\n${key}`)] } } },
    { type: "step/end", data: first },
    { type: "step/start", data: next },
    { type: "assistant/message", ...append, data: { ...next, stream: [], usage: { inputTokens: 20, outputTokens: 3, totalTokens: 23 },
      message: { id: "b", role: "assistant", source, content: [text("Due on the tenth.")] } } },
    { type: "step/end", data: next },
    { type: "turn/end", data: { turn: 1, reason } },
    { type: "turn/start", data: { turn: 2 } },
    { type: "step/start", data: end },
    { type: "user/message", ...append, data: { id: "v", role: "user", content: [text("Confirm.")], source: { kind: "mstack" } } },
    { type: "assistant/message", ...append, data: { ...end, stream: [], usage: { inputTokens: 4, outputTokens: 2 },
      message: { id: "c", role: "assistant", source, content: [text(answer)] } } },
    { type: "step/end", data: end },
    { type: "turn/end", data: { turn: 2, reason } }
  ].map((event, seq) => v4.encodeEvent({ ...event, seq, time: seq + 2 }))
  return Buffer.concat([frame([header]), frame(events.slice(0, 12)), frame(events.slice(12))])
}

describe("session show", () => {
  it("refuses a role and an unregistered chat before looking for a log", async () => {
    for (const caller of [generalCto, chat]) {
      expect(await Effect.runPromise(refusal(session, "show", { target: address }, { caller }) as Effect.Effect<string>)).toBe("not-yours")
    }
    expect(session.roles.show).toEqual(["owner", "controller"])
    expect(session.contract.keepsCalls).toBe(false)
    expect(session.contract.forms.show.startsHere?.({ target: address })).toBe(true)
  })

  it("reads the latest local session or an earlier id, without changing the store or making side files", async () => {
    const folder = mkdtempSync(join(tmpdir(), "session-show-"))
    const path = storeOf(folder)
    const state = dirname(path)
    mkdirSync(join(state, "texts"), { recursive: true })
    const db = new DatabaseSync(path)
    const add = (answer: string, brief?: string) => {
      const id = randomUUID()
      const dsh = randomUUID()
      const dir = join(folder, ".mstack", "host", "sessions", "work", dsh)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, "session.v3.jsonl"), "old generation")
      writeFileSync(join(dir, "session.v4.jsonl.zstd"), log(dsh, answer))
      const hash = brief === undefined ? null : sha256(brief)
      if (brief !== undefined) writeFileSync(join(state, "texts", hash!), brief)
      db.prepare(`insert into session (id, address, role, account, model, effort, workspace, wanted, state, dsh_session, brief_path, brief_sha256, turn, tokens)
        values (?, ?, 'writer', 'main', 'small', 'high', ?, 'stop', 'ended', ?, ?, ?, 2, 48)`)
        .run(id, address, folder, dsh, hash === null ? null : `texts/${hash}`, hash)
      return id
    }
    const show = (given: object, host: string | null = null) =>
      read(session, "show", given).pipe(Effect.provide(session.layer), Effect.provideService(Place, {
        folder, mstackHome: join(folder, "home"), env: {}, controller: Effect.undefined, projects: Effect.succeed([]),
        project: Effect.succeed({ name: "invoices", path: folder, host, controller: undefined })
      })) as Effect.Effect<string, unknown>
    try {
      db.exec("pragma journal_mode = wal")
      sessionTable.sql.forEach((sql) => db.exec(sql))
      const old = add("Old answer.", "Earlier brief.")
      const latest = add("Confirmed.")
      const all = await Effect.runPromise(show({ target: address }))
      expect(all).toContain(latest)
      expect(all).not.toContain(old)
      expect(all).toMatch(/Check invoice dates\..*Read the file\..*Tool: .read_file.*"path": "dates.ts".*Result.*const due = 10.*Due on the tenth\..*42 tokens.*Confirm\..*Confirmed\..*6 tokens/s)
      expect(all).not.toContain(key)
      db.close()
      const before = readFileSync(path)
      const parsed = parseCommand(session.contract, ["show", address, "--project", "invoices", "--last", "1"])
      expect(parsed).toMatchObject({ _tag: "Run", common: { project: "invoices" }, given: { target: address, last: 1 } })
      if (parsed._tag !== "Run") throw new Error("session show did not parse")
      const last = await Effect.runPromise(show(parsed.given))
      expect(last).toContain("Confirmed.")
      expect(last).not.toMatch(/read_file|Due on the tenth|42 tokens/)
      const earlier = await Effect.runPromise(show({ target: old }))
      expect(earlier).toContain("Earlier brief.")
      expect(earlier).toContain("Old answer.")
      expect(earlier).not.toContain("Confirmed.")
      expect(await Effect.runPromise(Effect.flip(show({ target: address, last: 0 })))).toMatchObject({ _tag: "Misused" })
      expect(await Effect.runPromise(Effect.flip(show({ target: address }, "elsewhere")))).toMatchObject({ _tag: "Unavailable" })
      expect(readFileSync(path).equals(before)).toBe(true)
      expect(readdirSync(state).sort()).toEqual(["state.db", "texts"])
    } finally {
      if (db.isOpen) db.close()
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
