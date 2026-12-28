import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Uuid } from "../schema/ids.ts"
import { CallLog } from "../services/call-log.ts"
import type { EndedCall, KeptCall } from "../services/call-log.ts"
import type { Caller } from "./caller.ts"
import { contracts } from "./contracts/index.ts"
import sample, { sampleContract } from "./fixtures/sample.ts"
import { Place } from "./place.ts"
import { runTool, toolsOfRole } from "./tool.ts"
import type { ToolCall } from "./tool.ts"

const writer: Extract<Caller, { _tag: "Role" }> = { _tag: "Role", role: "writer", address: "writer/fechas", session: "7", change: "fechas" }
const id = Uuid.make("0b5f3c52-6f6d-4f0e-9a39-6d737461636b")

const session = (file = "/dev/null") => {
  const kept = new Map<string, KeptCall & { readonly output: string }>()
  const ended: Array<EndedCall> = []
  const log = CallLog.of({
    find: (one) => Effect.sync(() => kept.get(one)),
    keep: (call) => Effect.sync(() => void (call.output !== null && kept.set(call.request_id, { ...call, output: call.output }))),
    end: (call) => Effect.sync(() => void ended.push(call))
  })
  const place = Place.of({
    project: Effect.succeed({ name: "facturas", path: "/p", host: null, controller: undefined }),
    projects: Effect.succeed([]),
    controller: Effect.succeed(undefined),
    folder: "/p",
    mstackHome: "/h",
    env: { SAMPLE_FILE: file }
  })
  const run = (word: string, given: unknown, more: Partial<ToolCall> = {}) =>
    runTool(sample, { word, given, caller: writer, ...more }).pipe(
      Effect.provideService(CallLog, log),
      Effect.provideService(Place, place)
    )
  return { run, ended }
}

describe("the shape of a tool", () => {
  const tools = toolsOfRole([sampleContract], "writer")
  const tool = (name: string) => tools.find((one) => one.name === name)!

  it("has the fields of the program, less what the host fills", () => {
    expect(tool("sample_add")).toMatchObject({
      program: "sample",
      word: "add",
      filled: ["change"],
      inputSchema: { type: "object", required: ["line"], additionalProperties: false, properties: { line: { type: "string" } } }
    })
    expect(Object.keys(tool("sample_add").inputSchema["properties"] as object)).toEqual(["line"])
  })

  it("is not there for a role that may not run it", () => expect(tool("sample_owner")).toBeUndefined())

  it("is a schema of an object for each one of the real programs, the same byte by byte", () => {
    for (const role of ["general-cto", "writer", "architect"] as const) {
      const all = toolsOfRole(contracts, role)
      for (const one of all) expect(one.inputSchema["type"], one.name).toBe("object")
      expect(JSON.stringify(toolsOfRole([...contracts].reverse(), role))).toBe(JSON.stringify(all))
    }
  })
})

describe("a call of a tool", () => {
  it.effect("answers with the same words and codes as the command", () =>
    Effect.gen(function*() {
      const { ended, run } = session()
      expect(yield* run("echo", { body: "$1500 \"x\"\n" })).toEqual({ code: 0, text: "$1500 \"x\"\n" })
      expect(yield* run("end", { how: "refused" })).toEqual({ code: 1, text: "refused: sample-rule\nIt has no goal\nGive it one\n" })
      expect(yield* run("end", { how: "unavailable" })).toEqual({ code: 3, text: "could not run: git: it did not answer\n" })
      expect((yield* run("end", { how: "time" })).code).toBe(4)
      expect((yield* run("end", { how: "broken" })).code).toBe(3)
      expect((yield* run("owner", {})).text).toContain("refused: not-yours")
      expect(ended.map((call) => [call.program, call.exit_code, call.failure?.class ?? null])).toEqual([
        ["sample echo", 0, null],
        ["sample end", 1, null],
        ["sample end", 3, "Unavailable"],
        ["sample end", 4, null],
        ["sample end", 3, "TypeError"],
        ["sample owner", 1, null]
      ])
    }))

  it.effect("refuses a field that it does not have, or that only the host gives", () =>
    Effect.gen(function*() {
      const { run } = session()
      expect((yield* run("echo", { body: "x", colour: 1 })).code).toBe(2)
      expect((yield* run("echo", {})).code).toBe(2)
      const answer = yield* run("add", { line: "x", change: "otro" }, { filled: { change: "fechas" } })
      expect(answer.code).toBe(2)
      expect(answer.text).toContain("change")
    }))

  it.effect("knows who calls from the host", () =>
    Effect.gen(function*() {
      const { text } = yield* session().run("who", {})
      expect(JSON.parse(text)).toMatchObject({ caller: writer, project: { name: "facturas" } })
    }))

  it.effect("does once what is asked twice with one id", () =>
    Effect.gen(function*() {
      const folder = mkdtempSync(join(tmpdir(), "mstack-tool-"))
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(folder, { recursive: true, force: true })))
      const file = join(folder, "lines")
      const { ended, run } = session(file)
      const first = yield* run("add", { line: "a" }, { requestId: id })
      expect(yield* run("add", { line: "a" }, { requestId: id })).toEqual(first)
      expect((yield* run("add", { line: "b" }, { requestId: id })).text).toContain("refused: same-request-id")
      expect(readFileSync(file, "utf8").match(/^a$/gm)).toHaveLength(1)
      expect(ended).toHaveLength(1)
    }))
})
