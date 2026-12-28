import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import type { Scope } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { layerMachineStore, layerStore } from "../../test/support/store.ts"
import { defaultProject, startingRecords } from "../../test/support/world.ts"
import type { World, WorldOptions } from "../../test/support/world.ts"
import type { Caller } from "../core/program/caller.ts"
import { record as contract, writtenByPrograms } from "../core/program/contracts/record.ts"
import { runTool } from "../core/program/tool.ts"
import type { ToolAnswer } from "../core/program/tool.ts"
import * as machine from "../core/records/fixtures/machine.ts"
import { changeText, decisionText, itemText, requestText, rulesText } from "../core/records/fixtures/values.ts"
import { layerSystem, placeOf, withRecords } from "../core/records/fixtures/world.ts"
import { askFile, roundFile, sheetFile } from "../core/product/fixtures/files.ts"
import { printYaml } from "../core/schema/codec.ts"
import { recordKinds } from "../core/schema/records/index.ts"
import type { TeamRole, Uuid } from "../core/schema/ids.ts"
import { Files, Git, Processes } from "../core/services/platform.ts"
import type { Locks } from "../core/services/platform.ts"
import { Records } from "../core/services/records.ts"
import { MachineStore, Store } from "../core/services/store.ts"
import { idAt, wrongId } from "../core/records/kinds.ts"
import { act, actOnce, desk, refusal } from "./owner-side/fixtures/desk.ts"
import program from "./record.ts"

type Role = Extract<Caller, { _tag: "Role" }>
const as = (role: TeamRole, address: string = role): Role => ({ _tag: "Role", role, address, session: "7" })
const cto = as("general-cto")

type Run = (word: string, given: object, caller?: Role, requestId?: Uuid) => Effect.Effect<ToolAnswer>
interface Setting extends WorldOptions {
  readonly accounts?: Partial<typeof machine.accounts>
}
interface Inside {
  readonly run: Run
  readonly put: (kind: string, id: string | undefined, rev: number, record: string, caller?: Role) => Effect.Effect<ToolAnswer>
  readonly records: Records["Service"]
  readonly world: World
}

/** The tools of the roles over real git. The stores are the ones in memory. */
const test = (
  name: string,
  { accounts, ...options }: Setting,
  body: (inside: Inside) => Effect.Effect<void, unknown, Scope.Scope | Git | Files | Processes | Locks | Store | MachineStore>
) =>
  it.live(name, () =>
    Effect.gen(function*() {
      const { records, world } = yield* withRecords(options)
      mkdirSync(world.mstackHome, { recursive: true })
      const project = { name: "facturas", path: world.project, host: null, controller: null }
      const files = {
        "providers.yaml": machine.providers,
        "accounts.yaml": { ...machine.accounts, ...accounts },
        "projects.yaml": { format: "2.0", projects: [project] }
      }
      for (const [file, value] of Object.entries(files)) writeFileSync(join(world.mstackHome, file), printYaml(value))
      yield* Effect.gen(function*() {
        const services = yield* Effect.context<any>()
        const run: Run = (word, given, caller = cto, requestId) =>
          runTool(program, { word, given, caller, ...(requestId === undefined ? {} : { requestId }) }).pipe(Effect.provideContext(services)) as Effect.Effect<ToolAnswer>
        yield* body({
          run,
          put: (kind, id, rev, record, caller) => run("put", { kind, ...(id === undefined ? {} : { id }), rev, record }, caller),
          records: yield* Records,
          world
        })
      }).pipe(Effect.provide(Layer.mergeAll(records, placeOf(world))))
    }).pipe(Effect.provide(Layer.mergeAll(layerSystem, layerStore, layerMachineStore))))

const ruleOf = ({ code, text }: ToolAnswer) => code === 1 ? /^refused: (\S+)/.exec(text)?.[1] : `${code}: ${text}`

const projectText = (change: object = {}) => printYaml({ ...defaultProject, ...change })
type Option = readonly [text: string, level?: string]
/** The answer of the owner to a question with these options. */
const levelText = (options: ReadonlyArray<Option>, answer: object, more: object = {}, question?: string) =>
  decisionText({
    options: options.map(([text, level], at) => ({
      key: "ABC"[at],
      text,
      cost: "nada",
      ...(at === 0 ? { recommended: true } : {}),
      ...(level === undefined ? {} : { sets: { level } })
    })),
    answer: { key: "A", at: "2026-12-23T12:00:00.000Z", words: "Esa", ...answer },
    ...more
  }, question)
const up: Option = ["Pasar a product", "product"]
const stay: Option = ["Seguir en pilot", "pilot"]

describe("extra header fields", () => {
  const writer = { caller: as("writer", "writer/dates") }
  const note = { kind: "note", id: "prices/round-2/quotes" }
  const body = "## One\nA\n## One\nB\n## Extra\n"
  const record = `---\nzeta: [false, null, { n: 2 }]\nformat: "2.0"\nalpha: left\n---\n${body}`
  const given = { ...note, record, rev: 0 }

  it.effect("puts, lists, checks and updates a note in folders chosen by the writer", () =>
    Effect.gen(function*() {
      expect(yield* actOnce(program, "put", given, writer)).toEqual({ ...note, rev: 1 })
      const records = yield* Records
      const { path } = yield* records.get("note", note.id)
      expect(path).toBe("notes/prices/round-2/quotes.md")
      expect(idAt("note", path)).toBe(note.id)
      expect(yield* act(program, "list", { kind: "note" }, writer)).toEqual([{
        id: note.id, title: note.id, header: { format: "2.0", rev: 1, zeta: [false, null, { n: 2 }], alpha: "left" }
      }])
      const first = yield* actOnce(program, "get", note, writer)
      expect(first["text"]).toBe(`---\nformat: "2.0"\nrev: 1\nzeta:\n  - false\n  - null\n  - n: 2\nalpha: left\n---\n${body}`)
      yield* actOnce(program, "put", { ...given, rev: 1, record: first["text"].replace("alpha: left", "alpha: right") }, writer)
      expect(yield* refusal(program, "put", { ...given, rev: 1 }, writer)).toBe("other-rev")
      expect((yield* actOnce(program, "get", note, writer))["text"]).toBe(first["text"].replace("rev: 1", "rev: 2").replace("alpha: left", "alpha: right"))
      const update = { ...note, rev: 2, record: "---\nformat: \"2.0\"\n---\nChanged\n" }
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(yield* actOnce(program, "put", update, writer)).toEqual({ ...note, rev: 3 })
      }
      // What `put` is given is the whole record: a key that it leaves out is gone
      expect((yield* actOnce(program, "get", note, writer))["text"]).toBe("---\nformat: \"2.0\"\nrev: 3\n---\nChanged\n")
      expect(yield* records.check()).toEqual([])
    }).pipe(Effect.provide(desk())))

  it("keeps every note inside notes and other records in their own folder", () => {
    for (const id of ["", "..", "/a", "a/../b", "a//b", "a/", "a/.", "a/B", "a\\b", "a.md", "a\n"]) expect(wrongId("note", id), id).toBeDefined()
    for (const id of ["a", "notes-2", "2026-12-23-dates", note.id]) expect(wrongId("note", id)).toBeUndefined()
    expect(idAt("backlog", "backlog/sub/WEB-001.md")).toBeUndefined()
    expect(wrongId("backlog", "sub/WEB-001")).toBeDefined()
  })

  it.effect("scans unknown values first and keeps both kinds of writer restriction", () =>
    Effect.gen(function*() {
      const secret = record.replace("left", `sk-ant-${"a1B2".repeat(12)}`).replace("2.0", "3.0")
      expect(yield* refusal(program, "put", { ...given, record: secret }, writer)).toBe("no-key")
      expect(yield* refusal(program, "put", { kind: "project", record: projectText({ colour: "red" }), rev: 1 }, writer)).toBe("not-your-record")
      expect(yield* refusal(program, "put", { kind: "decision", id: "2026-12-23-dates", record: decisionText({ colour: "red" }), rev: 0 }, { caller: cto })).toBe("not-your-record")
      expect(yield* (yield* Records).list("note")).toEqual([])
    }).pipe(Effect.provide(desk())))

  it.effect("keeps an empty evidence cell and the author when evidence is omitted", () =>
    Effect.gen(function*() {
      yield* actOnce(program, "log", { subject: "dates", decision: "Wait", why: "The date moved" }, { caller: cto })
      expect(yield* (yield* Records).decisionLog).toMatchObject([{ actor: "general-cto", decision: "Wait", evidence: "" }])
    }).pipe(Effect.provide(desk())))
})

describe("get and list", () => {
  test("checks a nested note on the records branch and lists its full id", {}, ({ put, run, records }) =>
    Effect.gen(function*() {
      const id = "research/prices"
      const text = "---\nformat: \"2.0\"\nstate: { toString: pending }\n---\n# Quotes\n"
      expect((yield* put("note", id, 0, text, as("writer", "writer/dates"))).code).toBe(0)
      expect((yield* run("list", { kind: "note" })).text).toBe("research/prices  Quotes\n")
      expect((yield* run("get", { kind: "note", id })).text).toContain("rev: 1\nstate:\n  toString: pending\n---\n# Quotes\n")
      expect(yield* records.check()).toEqual([])
    }))

  test("print a record as it is, and the decision log", { records: { "backlog/WEB-001.md": itemText("WEB-001") } }, ({ run }) =>
    Effect.gen(function*() {
      expect((yield* run("get", { kind: "backlog", id: "WEB-001" }, as("writer", "writer/dates"))).text).toBe(itemText("WEB-001"))
      expect((yield* run("list", { kind: "backlog" })).text).toBe("WEB-001  open  The dates come out wrong\n")
      expect((yield* run("list", { kind: "project" })).text).toBe("project  Facturas\n")
      yield* run("log", { subject: "WEB-001", decision: "It goes first", why: "It is waited for", evidence: "a commit" })
      expect((yield* run("get", { kind: "decision-log" })).text).toMatch(/^at\tactor\tsubject.*\n\S+\tgeneral-cto\tWEB-001\tIt goes first/)
      expect((yield* run("list", { kind: "decision-log" })).text).toContain("WEB-001: It goes first")
    }))

  test("print what came from production, and nobody writes it by hand", {
    records: {
      "infrastructure/measures.tsv": "at\tmeasure\tvalue\tunit\n2026-12-23T09:00:00.000Z\tdb-writes\t45\tper second\n",
      "infrastructure/bills.tsv": "at\tprovider\tmonth\tamount\tcurrency\n2026-12-23T09:00:00.000Z\tprovider\t2026-12\t21.5\tUSD\n",
      "infrastructure/notices.tsv": "at\tprovider\tkind\ttext\tlink\n2026-12-23T09:00:00.000Z\tprovider\tquota\t«It is near»\t\n"
    }
  }, ({ put, run }) =>
    Effect.gen(function*() {
      expect((yield* run("get", { kind: "measure" })).text).toContain("2026-12-23T09:00:00.000Z\tdb-writes\t45\tper second")
      expect((yield* run("list", { kind: "measure" })).text).toContain("db-writes: 45 per second")
      expect((yield* run("get", { kind: "measure", id: "x" })).code).toBe(2)
      expect((yield* put("measure", undefined, 0, "x")).code).toBe(2)
      expect((yield* run("get", { kind: "bill" })).text).toContain("2026-12-23T09:00:00.000Z\tprovider\t2026-12\t21.5\tUSD")
      expect((yield* run("list", { kind: "bill" })).text).toContain("provider, 2026-12: 21.5 USD")
      expect((yield* run("list", { kind: "provider-notice" })).text).toContain("provider, quota: «It is near»")
      for (const kind of ["bill", "provider-notice"]) expect((yield* put(kind as never, undefined, 0, "x")).code).toBe(2)
    }))

  const old = `---
format: "2.0"
rev: 2
state: answered
asked_by: general-cto
commit: 1a2b3c4d
group: 7f1c0000-0000-4000-8000-000000000000
known: ""
model: any
quotes: [{ says: It holds, rests: true, source: s1 }]
checks: { point: place, statements: [{ source: s1, says: It holds, result: supports }] }
---
## Question
Does it hold?
## Answer
Yes.
## Sources
- It holds «It holds.» https://example.com
## Against
`
  test("read old research without its source library", { records: {
    "research/2026-12-23-holds.md": old,
    "sources.ndjson": `{"id":"s1","url":"https://example.com","quote":"It holds.","version":null,"at":"2026-12-23T12:00:00Z","text":"${"a".repeat(64)}","checked_at":"2026-12-23T12:00:00Z","state":"same","used_by":["2026-12-23-holds"]}\n`
  } }, ({ run, records }) =>
    Effect.gen(function*() {
      expect(yield* records.check()).toEqual([])
      expect((yield* run("get", { kind: "research", id: "2026-12-23-holds" })).text).toBe(old)
      expect((yield* run("list", { kind: "research" })).text).toContain("2026-12-23-holds")
    }))

  test("refuse what is not there, and an id that cannot be", {}, ({ run }) =>
    Effect.gen(function*() {
      expect(ruleOf(yield* run("get", { kind: "backlog", id: "WEB-009" }))).toBe("no-such-record")
      expect((yield* run("get", { kind: "backlog" })).code).toBe(2)
      expect((yield* run("get", { kind: "backlog", id: "../project" })).code).toBe(2)
      expect((yield* run("get", { kind: "project", id: "x" })).code).toBe(2)
      expect((yield* run("get", { kind: "decision-log", id: "x" })).code).toBe(2)
    }))
})

describe("put", () => {
  test("writes with the name of who does it, and gives what it prints back", {}, ({ put, run, world }) =>
    Effect.gen(function*() {
      expect(yield* put("backlog", "WEB-001", 0, itemText("WEB-001"))).toEqual({ code: 0, text: "backlog WEB-001: rev 1\n" })
      const { text } = yield* run("get", { kind: "backlog", id: "WEB-001" })
      expect(yield* put("backlog", "WEB-001", 1, text.replace("priority: 10", "priority: 5"))).toMatchObject({ code: 0, text: "backlog WEB-001: rev 2\n" })
      expect(yield* world.git("log", "-1", "--format=%an %s", "mstack/records")).toBe("general-cto Write backlog WEB-001")
    }))

  test("writes a project that keeps the `started_on` that it has", { project: { started_on: "2.0" } }, ({ put, records }) =>
    Effect.gen(function*() {
      expect(yield* put("project", undefined, 1, projectText({ started_on: "2.0", goal: "Otra" }))).toMatchObject({ code: 0 })
      expect((yield* records.get("project")).value.header).toMatchObject({ rev: 2, goal: "Otra", started_on: "2.0" })
    }))

  test("takes a new one with no rev, and the same one asked twice is written once", {}, ({ put, world }) =>
    Effect.gen(function*() {
      const text = itemText("WEB-001").replace("rev: 1\n", "")
      expect(yield* put("backlog", "WEB-001", 0, text)).toMatchObject({ code: 0 })
      expect(yield* put("backlog", "WEB-001", 0, text)).toMatchObject({ code: 0, text: "backlog WEB-001: rev 1\n" })
      expect(ruleOf(yield* put("backlog", "WEB-001", 0, text.replace("priority: 10", "priority: 1")))).toBe("other-rev")
      expect(yield* world.git("rev-list", "--count", "mstack/records")).toBe("2")
    }))

  test("writes in an item the base when it was marked, and only then", {}, ({ put, records, world }) =>
    Effect.gen(function*() {
      const five = { opens: "itself", kind: "fix", goal: "Right dates", left_out: "Style", proof: "A test", touches: ["src/dates.txt"] }
      const mark = Effect.map(records.get("backlog", "WEB-001"), ({ value }) => value.header.marked_at)
      yield* put("backlog", "WEB-001", 0, itemText("WEB-001", { ...five, marked_at: "deadbeef" }))
      expect(yield* mark).toBe(world.base)
      const next = yield* world.commit({ "new.txt": "x" })
      yield* put("backlog", "WEB-001", 1, itemText("WEB-001", { ...five, priority: 2 }))
      expect(yield* mark).toBe(world.base)
      yield* put("backlog", "WEB-001", 2, itemText("WEB-001", { ...five, goal: "Other dates" }))
      expect(yield* mark).toBe(next)
      yield* put("backlog", "WEB-001", 3, itemText("WEB-001"))
      expect(yield* mark).toBeUndefined()
    }))

  test("twenty at the same time, of twenty roles, make twenty commits", {}, ({ put, world }) =>
    Effect.gen(function*() {
      const ids = Array.from({ length: 20 }, (_, at) => `WEB-${String(at + 1).padStart(3, "0")}`)
      const all = yield* Effect.forEach(ids, (id) => put("backlog", id, 0, itemText(id, { state: "proposed" }), as("writer", `writer/${id.toLowerCase()}`)), { concurrency: "unbounded" })
      expect(all.map(({ code }) => code)).toEqual(ids.map(() => 0))
      expect(yield* world.git("rev-list", "--count", "mstack/records")).toBe("21")
    }))
})

describe("put is refused", () => {
  const no = (rule: string, name: string, setting: Setting, order: Parameters<Inside["put"]>) =>
    test(`${rule}: ${name}`, setting, ({ put, world }) =>
      Effect.gen(function*() {
        expect(ruleOf(yield* put(...order))).toBe(rule)
        expect(yield* world.git("rev-list", "--count", "mstack/records")).toBe("1")
      }))
  const one = { records: { "backlog/WEB-001.md": itemText("WEB-001", { line: "web" }) } }

  no("other-rev", "it was read before", one, ["backlog", "WEB-001", 7, itemText("WEB-001")])
  no("no-key", "with a key in it", {}, ["note", "2026-12-23-key", 0, `---\nformat: "2.0"\nrev: 1\n---\n# sk-ant-${"a1B2".repeat(12)}\n`])
  no("yaml", "a header that is not YAML", {}, ["project", undefined, 1, "name: [\n"])
  no("record-header", "an item with no header", {}, ["backlog", "WEB-001", 0, "# Dates\n"])
  no("record-schema", "words that are not a record", {}, ["project", undefined, 1, "hello"])
  no("record-not-recorded", "a hole", {}, ["backlog", "WEB-001", 0, itemText("WEB-001", { request: "not recorded" })])
  no("after-unknown", "an item that is not there", {}, ["backlog", "WEB-001", 0, itemText("WEB-001", { after: ["WEB-002"] })])
  no("after-circular", "it would wait for itself", {}, ["backlog", "WEB-001", 0, itemText("WEB-001", { after: ["WEB-001"] })])
  no("backlog-opens-itself", "without what a change needs", {}, ["backlog", "WEB-001", 0, itemText("WEB-001", { opens: "itself" })])
  no("backlog-blocked", "by nothing", {}, ["backlog", "WEB-001", 0, itemText("WEB-001", { state: "blocked" })])
  no("backlog-request", "of none", {}, ["backlog", "WEB-001", 0, itemText("WEB-001", { request: null })])

  const milestones = (...some: ReadonlyArray<object>) =>
    printYaml({ format: "2.0", rev: 1, milestones: some.map((more) => ({ id: "m1", title: "One", state: "open", done_when: ["It works"], evidence: null, lesson: null, ...more })) })
  no("milestone-once", "two with one id", {}, ["milestones", undefined, 1, milestones({}, {})])

  const rule = (id: string) => ({ id, rule: "One", held_by: "review" })
  const exception = { rule: "a-rule", path: "src", until: "2999-01-01", approved_by: "general-cto", reason: "Because" }
  no("rule-once", "two with one id", {}, ["rules", undefined, 0, rulesText({ rules: [rule("a-rule"), rule("a-rule")] })])
  no("rule-exception-past", "it ended", {}, ["rules", undefined, 0, rulesText({ rules: [rule("a-rule")], exceptions: [{ ...exception, until: "2020-01-01" }] })])
  no("rule-exception-unknown", "of no rule", {}, ["rules", undefined, 0, rulesText({ exceptions: [exception] })])
  no("rule-holder", "nobody holds it", {}, ["rules", undefined, 0, rulesText({ rules: [{ id: "a-rule", rule: "One" }] })])
  no("rule-holder", "a check that is not there", {}, ["rules", undefined, 0, rulesText({ rules: [{ id: "a-rule", rule: "One", held_by: { check: "gone.sh" } }] })])

  no("not-your-record", "a writer opens an item", {}, ["backlog", "WEB-001", 0, itemText("WEB-001"), as("writer", "writer/dates")])
  no("not-your-record", "a writer changes one that is open", one, ["backlog", "WEB-001", 1, itemText("WEB-001", { state: "proposed" }), as("writer", "writer/dates")])
  no("not-your-record", "a line CTO writes in another line", one, ["backlog", "WEB-001", 1, itemText("WEB-001", { line: "core" }), as("line-cto", "line-cto/core")])
  no("not-your-record", "a line CTO writes the project", {}, ["project", undefined, 1, projectText(), as("line-cto", "line-cto/web")])
  no("not-your-record", "a documenter writes the rules", {}, ["rules", undefined, 0, rulesText(), as("documenter")])
  no("not-your-record", "what `open` writes", {}, ["change", "dates", 0, changeText("dates")])
  no("not-your-record", "what `request` writes", {}, ["request", "2026-12-23-dates", 0, requestText()])
  no("not-your-record", "what `ask-owner` writes", {}, ["decision", "2026-12-23-dates", 0, decisionText()])
  no("not-your-record", "the sheet of the product", {}, ["product", undefined, 0, sheetFile()["product.md"]!])
  no("not-your-record", "what `product ask` writes", {}, ["product-ask", "2026-12-23-menu", 0, Object.values(askFile("2026-12-23-menu", "Uno"))[0]!])
  no("not-your-record", "a round of the sheet", {}, ["product-round", "1", 0, Object.values(roundFile(1, "Uno"))[0]!])
  no("not-your-record", "the product role changes its own sheet", { records: sheetFile() }, ["product", undefined, 1, sheetFile({ appetite: "Dos etapas" })["product.md"]!, as("product", "product/2026-12-23-menu")])

  const started = { project: { started_on: "2.0" as const } }
  no("started-on", "a project that began without it gets it", {}, ["project", undefined, 1, projectText({ started_on: "2.0" })])
  no("started-on", "one that has it loses it", started, ["project", undefined, 1, projectText()])
  no("record-schema", "one that has it gets another", started, ["project", undefined, 1, projectText({ started_on: "3.0" })])

  no("level-without-decision", "nobody asked", {}, ["project", undefined, 1, projectText({ level: "product" })])
  const level = (name: string, options: ReadonlyArray<Option>, answer: object, more: Record<string, string> = {}) =>
    no("level-without-decision", name, { records: { "decisions/2026-12-23-level.md": levelText(options, answer), ...more } }, ["project", undefined, 1, projectText({ level: "product" })])
  const later = "2026-12-24T12:00:00.000Z"
  level("the owner chose the other option", [up, stay], { key: "B" })
  level("the words say it, and nothing else does", [["Pasar a product"], ["Seguir en pilot"]], { key: "A" })
  level("the option that was chosen sets none", [up, ["Esperar"]], { key: "B" })
  level("the owner answered in their own words", [up, stay], { key: "other", words: "Pasar a product" })
  level("the owner said no in a later question, whatever its words are", [up, stay], { key: "A" }, {
    "decisions/2026-12-24-cobrar.md": levelText([["Sí", "product"], ["No", "pilot"]], { key: "B", at: later }, {}, "¿Cobramos ya a los estudios?")
  })
  level("the owner took it back in the decision that replaces it", [up, stay], { key: "A" }, {
    "decisions/2026-12-24-espera.md": levelText([["Sí"], ["No"]], { key: "B", at: later }, { replaces: "2026-12-23-level" })
  })
  level("the later question was answered in the owner's words", [up, stay], { key: "A" }, {
    "decisions/2026-12-24-pasar.md": levelText([up, stay], { key: "other", at: later, words: "Más adelante" })
  })
  level("an answer with no hour is older than one that has it", [stay, up], { key: "A" }, {
    "decisions/2026-01-01-level.md": levelText([up, stay], { key: "A", at: "not recorded" }, { origin: "v1" })
  })
})

describe("the models of the team", () => {
  const { roles } = defaultProject
  const { writer, ...withoutWriter } = roles
  const put = (change: object) => actOnce(program, "put", { kind: "project", rev: 1, record: projectText(change) }, { caller: cto })
  const denied = Effect.fnUntraced(function*(change: object, keys: string) {
    const records = yield* Records
    const before = yield* records.get("project")
    const commit = yield* records.commit
    const log = yield* records.decisionLog
    expect(yield* Effect.flip(put(change))).toMatchObject({
      _tag: "Refused",
      rule: "not-your-record",
      says: "general-cto does not change the model, the effort or the pool of a role, and this changes `roles` in " + keys,
      satisfy: "Leave `roles` as it is. Propose the change to the owner with `ask_owner`: the owner's side sets it with `mstack account model`, with the owner's words"
    })
    expect(yield* records.commit).toBe(commit)
    expect(yield* records.get("project")).toEqual(before)
    expect(yield* records.decisionLog).toEqual(log)
  })

  for (const [name, changed, keys] of [
    ["the model of a role", { ...roles, writer: { ...writer, model: "gpt-4.1" } }, "writer"],
    ["the effort", { ...roles, writer: { ...writer, effort: "low" } }, "writer"],
    ["the pool", { ...roles, writer: { ...writer, pool: "spare" } }, "writer"],
    ["a new row identical to its role", { ...roles, "writer/web": writer }, "writer/web"],
    ["a removed row", withoutWriter, "writer"],
    ["a choice by kind", { ...roles, writer: { ...writer, by_kind: { fix: { effort: "low" } } } }, "writer"],
    ["a choice by danger", { ...roles, writer: { ...writer, by_danger: { model: "model-c" } } }, "writer"],
    ["several rows in one write", { ...withoutWriter, "reviewer/web": roles["reviewer"], architect: writer }, "architect, reviewer/web, writer"]
  ] as const) {
    it.effect(`refuses the general CTO changing ${name}`, () => denied({ roles: changed }, keys).pipe(Effect.provide(desk())))
  }

  it.effect("refuses a row before its line exists and again with the new line", () =>
    Effect.gen(function*() {
      const change = { roles: { ...roles, "writer/mobile": { ...writer, effort: "low" } } }
      yield* denied(change, "writer/mobile")
      yield* denied({ ...change, lines: [...defaultProject.lines, "mobile"] }, "writer/mobile")
    }).pipe(Effect.provide(desk())))

  it.effect("refuses the removed request option for project and other records", () =>
    Effect.gen(function*() {
      const request = "2026-12-23-otro"
      for (const given of [
        { kind: "project", rev: 1, record: projectText(), request },
        { kind: "backlog", id: "WEB-001", rev: 0, record: itemText("WEB-001"), request }
      ]) {
        expect(yield* Effect.flip(actOnce(program, "put", given, { caller: cto }))).toMatchObject({ _tag: "Misused", says: expect.stringContaining("request") })
      }
    }).pipe(Effect.provide(desk())))

  const noHistory = Layer.mock(Git)({ log: () => Effect.succeed([]) })
  const old = startingRecords({
    roles: { ...roles, writer: { ...writer!, after_two_failures: { model: "model-c" } }, "swarm-lead": writer! },
    limits: { open_changes: "none", review_rounds: 5 }
  })
  it.effect("lets the general CTO change the goal, lines and limits of a 2.0.3 project with the same roles", () =>
    Effect.gen(function*() {
      const change = { goal: "Otra", lines: [...defaultProject.lines, "mobile"], limits: { open_changes: 2 } }
      expect(yield* put(change)).toEqual({ kind: "project", id: "", rev: 2 })
      expect((yield* (yield* Records).get("project")).value.header).toEqual({ ...defaultProject, ...change, rev: 2 })
    }).pipe(Effect.provide(Layer.merge(noHistory, desk(old)))))

  it.effect("accepts the same table with its keys in another order", () => {
    const by_kind = { fix: { effort: "low" }, feature: { model: "model-c" } }
    const before = { ...roles, writer: { ...writer, by_kind } }
    const reversed = { ...writer, by_kind: { feature: by_kind.feature, fix: by_kind.fix } }
    const after = Object.fromEntries(Object.entries({ ...roles, writer: reversed }).reverse())
    return Effect.gen(function*() {
      expect(yield* put({ roles: after })).toEqual({ kind: "project", id: "", rev: 2 })
      expect((yield* (yield* Records).get("project")).value.header.roles).toEqual(before)
    }).pipe(Effect.provide(Layer.merge(noHistory, desk({ "project.yaml": projectText({ roles: before }) }))))
  })
})

describe("put is accepted", () => {
  const yes = (name: string, setting: Setting, order: Parameters<Inside["put"]>) =>
    test(name, setting, ({ put, records }) =>
      Effect.gen(function*() {
        expect(yield* put(...order)).toMatchObject({ code: 0 })
        expect(yield* records.check()).toEqual([])
      }))
  yes("from any role that proposes", {}, ["backlog", "WEB-001", 0, itemText("WEB-001", { state: "proposed", request: null }), as("reviewer", "reviewer/dates")])
  yes("from a line CTO in its line", {}, ["backlog", "WEB-001", 0, itemText("WEB-001", { line: "web" }), as("line-cto", "line-cto/web")])
  const level = (name: string, options: ReadonlyArray<Option>, after = "product", more: Record<string, string> = {}) =>
    yes(name, { records: { "decisions/2026-12-23-level.md": levelText(options, { key: "A" }), ...more } }, ["project", undefined, 1, projectText({ level: after })])
  level("a level that the owner chose, whatever the words are", [["Sí, cobrar desde enero", "product"], ["Todavía no", "pilot"]])
  level("a level that goes back", [["Volver atrás", "experiment"], stay], "experiment")
  level("a level, with a later answer about something else that speaks of a product", [up, stay], "product", {
    "decisions/2026-12-24-boton.md": levelText([["Llevarlo al producto"], ["Dejarlo en el piloto"]], { key: "B", at: "2026-12-24T12:00:00.000Z" })
  })
  level("a level in the decision that replaces another", [stay, up], "product", {
    "decisions/2026-12-24-ahora.md": levelText([up, stay], { key: "A", at: "2026-12-24T12:00:00.000Z" }, { replaces: "2026-12-23-level" })
  })
  yes("another goal, though a pool of the table was closed", { accounts: { pools: {} } }, ["project", undefined, 1, projectText({ goal: "Otra cosa" })])
})

describe("the contract of put", () => {
  it("has the refusals of the kinds that it takes, and of no other", () => {
    const { refusals } = contract.forms.put
    for (const rule of ["not-your-record", "level-without-decision", "project-role-line", "backlog-request", "rule-once"]) expect(refusals).toContain(rule)
    for (const rule of ["outside-table", "reviewer-other-model", "model-without-price", "change-of-account", "same-identity", "too-many-accounts", "quota-is-no-reason"]) {
      expect(refusals).not.toContain(rule)
    }
    for (const name of writtenByPrograms) {
      const others = recordKinds[name].rules.map(({ id }) => id).filter((id) => id !== "record-not-recorded")
      expect(others.filter((id) => refusals.includes(id))).toEqual([])
    }
  })
})

describe("log", () => {
  const given = { subject: "WEB-001", decision: "It goes first", why: "It is waited for", evidence: "a commit" }
  test("adds a row once, though it is asked twice", {}, ({ records, run }) =>
    Effect.gen(function*() {
      const first = yield* run("log", given, as("line-cto", "line-cto/web"))
      expect(first.code).toBe(0)
      expect(yield* run("log", given, as("line-cto", "line-cto/web"))).toEqual(first)
      yield* run("log", { ...given, decision: "It goes\tlast" }, as("line-cto", "line-cto/web"))
      expect((yield* records.decisionLog).map(({ actor, decision }) => [actor, decision])).toEqual([["line-cto/web", "It goes first"], ["line-cto/web", "It goes\tlast"]])
    }))

  test("accepts a row without evidence and refuses an empty reason or a key", {}, ({ run }) =>
    Effect.gen(function*() {
      expect((yield* run("log", { subject: given.subject, decision: given.decision, why: given.why })).code).toBe(0)
      expect(ruleOf(yield* run("log", { ...given, why: "" }))).toBe("empty-field")
      expect(ruleOf(yield* run("log", { ...given, why: `sk-ant-${"a1B2".repeat(12)}` }))).toBe("no-key")
    }))
})

describe("as a command", () => {
  const command = (world: World, args: ReadonlyArray<string>, more: { readonly stdin?: string; readonly env?: Record<string, string> } = {}) =>
    Effect.flatMap(Processes, (processes) =>
      processes.run(process.execPath, [join(import.meta.dirname, "../main.ts"), "record", ...args], {
        cwd: world.project,
        env: { ...world.env, ...more.env },
        cleanEnv: true,
        ...(more.stdin === undefined ? {} : { stdin: more.stdin })
      }))

  test("reads, and `check` ends with 1 only if there is a problem", { records: { "backlog/WEB-001.md": itemText("WEB-001") } }, ({ world }) =>
    Effect.gen(function*() {
      expect(yield* command(world, ["list", "backlog"])).toMatchObject({ exitCode: 0, stdout: "WEB-001  open  The dates come out wrong\n" })
      const { stdout } = yield* command(world, ["get", "backlog", "WEB-001", "--json"])
      expect(JSON.parse(stdout)).toMatchObject({ kind: "backlog", id: "WEB-001", rev: 1 })
      expect(yield* command(world, ["check"])).toMatchObject({ exitCode: 0, stdout: "" })
      yield* world.commitRecords({ "backlog/WEB-002.md": itemText("WEB-002", { after: ["WEB-404"] }) })
      const found = yield* command(world, ["check"])
      expect(found).toMatchObject({ exitCode: 1 })
      expect(found.stdout).toMatch(/^backlog\/WEB-002\.md: after-unknown: /)
    }))

  test("does not write for the owner's shell", {}, ({ world }) =>
    Effect.gen(function*() {
      const answer = yield* command(world, ["put", "backlog", "WEB-001", "--rev", "0"], { stdin: itemText("WEB-001"), env: { MSTACK_CALLER: "owner:terminal" } })
      expect(answer.exitCode).toBe(1)
      expect(answer.stderr).toContain("is not for owner")
    }))
})
