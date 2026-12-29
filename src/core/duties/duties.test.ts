import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { pass, setClock, someDay } from "../../../test/support/clock.ts"
import { layerRecords } from "../../../test/support/records.ts"
import { layerMachineStore, layerStore } from "../../../test/support/store.ts"
import { deliverRow } from "../../bus/deliver.ts"
import { isWanted } from "../../dsh/supervisor/over.ts"
import sendProgram from "../../programs/send.ts"
import { runTool } from "../program/tool.ts"
import { Place } from "../program/place.ts"
import { architectureFile, researchFile } from "../guidance/fixtures/facturas.ts"
import { rolesWithoutModel } from "../guidance/missing-models.ts"
import { decisionHash } from "../owner/marks.ts"
import { Address } from "../schema/address.ts"
import { printYaml } from "../schema/codec.ts"
import { dutyMessageId } from "../schema/duties.ts"
import type { DutyKind } from "../schema/duties.ts"
import { Unavailable } from "../schema/errors.ts"
import { BatchId, ChangeName, Commit, Line, Time, TreeKey, Uuid } from "../schema/ids.ts"
import { runbookFile } from "../operators/fixtures/nights.ts"
import { Admission } from "../services/admission.ts"
import { Duties } from "../services/duties.ts"
import type { OwedNow } from "../services/duties.ts"
import { Files as PlatformFiles, Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import type { ChangeFacts, ChangeNow } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import type { NewMessage } from "../services/store.ts"
import { defaults } from "../settings.ts"
import { layerDuties } from "./index.ts"
import { keepWait, rowOf } from "./state/waits.ts"

const cto = Address.make("general-cto")
const web = Line.make("web")
const lineCto = Address.make("line-cto/web")
const dates = ChangeName.make("dates")
const mark = Commit.make("a".repeat(40))
const later = Commit.make("b".repeat(40))
const at = (minute: number) => Time.make(`2026-12-23T11:${String(minute).padStart(2, "0")}:00.000Z`)
const uuid = (digit: number) => Uuid.make(`${String(digit).repeat(8)}-0000-4000-8000-000000000000`)

type Files = Readonly<Record<string, string>>
const record = (header: object, body: string) => `---\n${printYaml({ format: "2.0", rev: 1, ...header })}---\n${body}\n`

const request = (id: string, state: string, items: ReadonlyArray<string> = []): Files => ({
  [`requests/${id}.md`]: record(
    { state, items, limit: null, limit_draft: null, evidence: state === "done" ? ["It was run"] : null, tried: null },
    "## Pedido\n\nQue la factura salga bien."
  )
})
const item = (id: string, over: object = {}): Files => ({
  [`backlog/${id}.md`]: record({
    id,
    line: "web",
    milestone: "m1",
    priority: 1,
    state: "open",
    request: "upkeep",
    after: [],
    blocked_by: null,
    serves: "The request",
    opens: "itself",
    kind: "fix",
    goal: "The date is there",
    left_out: "Everything else",
    proof: "The date is seen",
    touches: ["src/dates.ts"],
    marked_at: mark,
    ...over
  }, `# ${id} is missing`)
})
const decision = (id: string, state: string, blocks: ReadonlyArray<string>, asked_by = "general-cto"): Files => ({
  [`decisions/${id}.md`]: record({
    kind: "product",
    state,
    asked_by,
    blocks,
    options: [{ key: "A", text: "Una", cost: "Nada", recommended: true }, { key: "B", text: "Otra", cost: "Nada" }],
    answer: state === "answered" ? { key: "A", at: at(0), words: "A" } : null
  }, "# ¿Cuál va?\n\n## Caso\n\nHay dos.")
})
const milestones = (...ids: ReadonlyArray<string>): Files => ({
  "milestones.yaml": printYaml({
    format: "2.0",
    rev: 1,
    milestones: ids.map((id) => ({ id, title: "Se factura", state: "open", done_when: ["Sale una"], evidence: null, lesson: null }))
  })
})

const ask = (state: string, requests: string[], words = "") => ({
  "product/asks/2026-12-23-check.md": record({
    for: requests.length ? "sheet" : "trial", state, requests, asked_by: cto, commit: mark,
    milestone: requests.length ? null : "m1", closed: state === "closed" ? { at: at(5), words } : null
  }, "## Qué se pide\n\nCheck it\n\n## Respuesta\n\nChecked")
})

const facts = (over: Partial<ChangeFacts> = {}): ChangeFacts => ({
  change: {
    name: dates,
    item: null,
    line: web,
    kind: "fix",
    writer: Address.make("writer/dates"),
    opened_base: mark,
    into: null,
    swarm: false,
    state: "open",
    touches: "unknown",
    opened_at: at(0),
    ended_at: null
  },
  level: "product",
  hasQuick: true,
  submissions: [],
  last: undefined,
  quick: "none",
  full: "none",
  attempts: [],
  reviews: [],
  directions: [],
  approvals: [],
  batches: [],
  ...over
} as ChangeFacts)
const submission = {
  change: dates,
  number: 1,
  commit: later,
  tree: later,
  quick_key: TreeKey.make("1".repeat(64)),
  full_key: TreeKey.make("2".repeat(64)),
  conflict: null,
  report_path: "/a",
  report_sha256: "3".repeat(64),
  at: at(1)
} as never
const reviewed = (state: "passed" | "failed") => [{ id: uuid(1), subject: dates, submission: 1, round: 1, state, at: at(2) }] as never
const change = (stage: ChangeNow["stage"], its: Partial<ChangeFacts> = {}, over: Partial<ChangeNow> = {}): ChangeNow => ({
  stage,
  since: at(3),
  owes: null,
  facts: facts(its),
  round: 1,
  scope: "full",
  passed: undefined,
  ...over
} as ChangeNow)

interface Options {
  readonly files?: Files
  readonly mstackYaml?: object
  readonly changes?: ReadonlyArray<ChangeNow>
  readonly fails?: boolean
  readonly room?: boolean
  /** What the base changed since the mark. */
  readonly moved?: ReadonlyArray<string>
  readonly looked?: () => void
}

const world = ({ changes = [], fails = false, files = {}, looked, moved, mstackYaml = {}, room = true }: Options = {}) =>
  layerDuties.pipe(Layer.provideMerge(Layer.mergeAll(
    layerStore,
    layerMachineStore,
    Layer.mock(PlatformFiles)({}),
    layerRecords({ files, mstackYaml }),
    Layer.mock(Place)({ folder: "/a/project", mstackHome: "/a/home/.mstack", env: {}, project: Effect.succeed({ name: "facturas", path: "/a/project" } as never) }),
    Layer.mock(Admission)({ roomForChange: Effect.succeed(room) }),
    Layer.mock(Stages)({
      of: (name) => Effect.succeed(changes.find(({ facts }) => facts.change.name === name)!),
      open: fails ? Effect.fail(new Unavailable({ needs: "git", says: "it does not run" })) : Effect.sync(() => (looked?.(), changes)),
      ctoOf: () => Effect.succeed(lineCto)
    }),
    Layer.mock(Git)({
      resolve: (_folder, rev) => fails ? Effect.fail(new Unavailable({ needs: "git", says: "it does not run" }))
        : Effect.succeed(rev.startsWith("refs/heads/") && moved !== undefined ? later : mark),
      changedFiles: () => Effect.succeed((moved ?? []).map((path) => ({ status: "M", path })) as never)
    })
  )))

const all = Effect.flatMap(Duties, ({ now }) => now)
const owed = (kind: DutyKind) => Effect.map(all, (duties) => duties.filter((one) => one.kind === kind))
const only = (kind: DutyKind) => Effect.map(owed(kind), (duties) => {
  expect(duties).toHaveLength(1)
  return duties[0]!
})
const factsOwed = Effect.map(owed("pending"), (all) => all.filter(({ subject }) => subject.includes("-fact-")))
const missingModels = Effect.gen(function*() { return yield* rolesWithoutModel((yield* (yield* Records).get("project")).value.header) })
const kinds = Effect.map(all, (duties) => duties.map(({ kind }) => kind))
const send = (message: NewMessage) => Effect.flatMap(Store, (store) => store.transaction((tx) => tx.send(message)))
const says = (duty: OwedNow) => Effect.map(Effect.flatMap(Duties, ({ message }) => message(duty)), ({ body }) => (body as { readonly text: string }).text)

const open = (name: string, its: object = {}) =>
  Effect.flatMap(Store, (store) => store.transaction((tx) => tx.insert("change", { ...facts().change, name: ChangeName.make(name), ...its })))

describe("the duties of a change", () => {
  it.effect("each stage that waits for a role is of one role", () =>
    Effect.gen(function*() {
      expect(yield* all).toMatchObject([
        { kind: "review", address: "reviewer/dates", priority: 3 },
        { kind: "write", address: "writer/dates", priority: 6, since: at(3), given: 0, attempt: 0, waits_for: null }
      ])
    }).pipe(Effect.provide(world({
      changes: [
        change("writing"),
        change("reviewing", { last: submission }, { owes: Address.make("reviewer/dates") }),
        change("approving", { last: submission, reviews: reviewed("passed") }),
        // These wait for programs
        change("checking", { last: submission }),
        change("queued", { last: submission })
      ]
    }))))

  it.effect("the changes are looked at once for all the kinds, and again the next time", () => {
    let times = 0
    return Effect.gen(function*() {
      expect(yield* kinds).toEqual(["review", "write"])
      expect(times).toBe(1)
      yield* all
      expect(times).toBe(2)
    }).pipe(Effect.provide(world({
      changes: [change("writing"), change("reviewing", { last: submission }, { owes: Address.make("reviewer/dates") })],
      looked: () => times++
    })))
  })

  it.effect("of one class go in the order of what they unblock and of the backlog, and say it", () =>
    Effect.gen(function*() {
      for (const [name, its] of [["one", "WEB-001"], ["two", "WEB-002"], ["three", "WEB-003"]] as const) yield* open(name, { item: its })
      expect((yield* owed("write")).map(({ order, subject, unblocks }) => [subject, unblocks, order])).toEqual([["three", 1, 9], ["two", 0, 1], ["one", 0, 5]])
    }).pipe(Effect.provide(world({
      changes: ["one", "two", "three"].map((name) => change("writing", { change: { ...facts().change, name: ChangeName.make(name) } })),
      files: {
        ...item("WEB-001", { priority: 5 }),
        ...item("WEB-002", { priority: 1 }),
        ...item("WEB-003", { priority: 9 }),
        ...item("WEB-004", { after: ["WEB-003"] }),
        ...item("WEB-005", { after: ["WEB-001"], state: "dropped" })
      }
    }))))

  const blocked = item("WEB-001", { state: "blocked", blocked_by: "The upstream change has to merge first." })
  for (const [kind, stage] of [["write", change("writing")], ["review", change("reviewing", { last: submission })]] as const) {
    it.effect(`${kind} waits for the CTO while its item is blocked and resumes when it reopens`, () =>
      Effect.gen(function*() {
        yield* open("dates", { item: "WEB-001" })
        const duty = yield* only(kind)
        expect(duty).toMatchObject({ waits_for: "cto", passed_to: null })
        yield* (yield* Store).transaction((tx) => keepWait(tx, duty, duty.waits_for))

        const records = yield* Records
        const { value } = yield* records.get("backlog", "WEB-001")
        const header = { ...value.header, state: "open" as const, blocked_by: null }
        yield* records.write({ by: lineCto, message: "Unblocked", records: [
          { kind: "backlog", id: header.id, rev: header.rev, value: { ...value, header } }
        ] })
        expect(yield* only(kind)).toMatchObject({ id: duty.id, revision: duty.revision, waits_for: null, passed_to: null })
      }).pipe(Effect.provide(world({ files: blocked, changes: [stage] }))))
  }

  it.effect("write still waits for the owner when an asked decision blocks its item", () =>
    Effect.gen(function*() {
      yield* open("dates", { item: "WEB-001" })
      expect(yield* only("write")).toMatchObject({ waits_for: "owner" })
    }).pipe(Effect.provide(world({
      changes: [change("writing")],
      files: {
        ...decision("2026-12-23-color", "asked", ["WEB-001"]),
        ...item("WEB-001", { state: "blocked", blocked_by: "2026-12-23-color" })
      }
    }))))

  it.effect("the CTO still owes resolution of a stopped review while its item is blocked", () =>
    Effect.gen(function*() {
      yield* open("dates", { item: "WEB-001" })
      expect(yield* only("resolve-review")).toMatchObject({ address: lineCto, waits_for: null })
    }).pipe(Effect.provide(world({
      files: blocked,
      changes: [change("writing", { last: submission, reviewResolution: { state: "held", at: at(2), canRule: true, round: 2 } })]
    }))))

  const causes: Readonly<Record<string, readonly [Partial<ChangeFacts>, string]>> = {
    "the quick checks": [{ quick: "failed" }, "its checks failed"],
    "the full checks": [{ full: "failed", reviews: reviewed("passed") }, "its checks failed"],
    "a review": [{ full: "failed", reviews: reviewed("failed") }, "its review failed"],
    "the base of its submission": [{ last: { ...(submission as object), conflict: { base: mark } } as never }, "it does not merge"],
    "the base of its batch": [{ reviews: reviewed("passed"), batches: [{ batch: BatchId.make("b-0001"), submission: 1, result: "conflict" }] as never }, "it does not merge"],
    "the checks of its batch": [{ reviews: reviewed("passed"), batches: [{ batch: BatchId.make("b-0001"), submission: 1, result: "failed" }] as never }, "when it was merged"],
    "its CTO": [{ reviews: reviewed("failed"), directions: [{ to: "writer", submission: 1, at: at(5) }] as never }, "sent back with directions"]
  }
  for (const [name, [its, why]] of Object.entries(causes)) {
    it.effect(`a repair says that it is for ${name}, and goes before new work`, () =>
      Effect.gen(function*() {
        const duty = yield* only("write")
        expect(duty.says).toContain(why)
        expect(duty.priority).toBe(4)
      }).pipe(Effect.provide(world({ changes: [change("writing", { last: submission, ...its })] }))))
  }

  it.effect("another direction to the reviewer is another revision, and the same facts are the same one", () => {
    const review = (directions: ReadonlyArray<number>) =>
      only("review").pipe(Effect.provide(world({
        changes: [change("reviewing", { last: submission, directions: directions.map((one) => ({ to: "reviewer", submission: 1, at: at(one) })) as never })]
      })))
    return Effect.gen(function*() {
      const [one, same, other] = [yield* review([]), yield* review([]), yield* review([5])]
      expect(same.revision).toBe(one.revision)
      expect(other.id).toBe(one.id)
      expect(other.revision).not.toBe(one.revision)
    })
  })
})

describe("the duty to answer", () => {
  const ask = (from: string, to: string, subject = "dates") =>
    send({ kind: "question", from: Address.make(from), to: Address.make(to), subject, body: { text: "Which one?" } } as NewMessage)

  it.effect("is of who was asked until there is an answer, and who asked waits for it", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* ask("writer/dates", "line-cto/web")
      const duty = yield* only("answer")
      expect(duty).toMatchObject({ address: lineCto, since: someDay, waits_for: null })
      expect(yield* only("write")).toMatchObject({ waits_for: "reply" })
      yield* send({ kind: "reply", from: lineCto, to: Address.make("writer/dates"), subject: "dates", reply_to: Uuid.make(duty.subject), body: { text: "That one" } } as NewMessage)
      expect(yield* owed("answer")).toEqual([])
      expect(yield* only("write")).toMatchObject({ waits_for: null })
    }).pipe(Effect.provide(world({ changes: [change("writing")] }))))

  it.effect("a writer goes on when its question reaches the reviewer while the change is still in writing", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* open("dates")
      const reviewer = Address.make("reviewer/dates")
      const sent = yield* runTool(sendProgram, {
        word: "only",
        given: { address: reviewer, text: "Which date?" },
        caller: { _tag: "Role", role: "writer", address: "writer/dates", session: "7" }
      })
      expect(sent.code).toBe(0)
      const store = yield* Store
      const message = Uuid.make(sent.text.trim())
      const row = yield* store.row("outbox", { message })
      yield* store.transaction((tx) => deliverRow(tx, row!))
      expect(yield* only("answer")).toMatchObject({ address: reviewer, subject: message })
      expect(yield* only("write")).toMatchObject({ waits_for: "reply" })
      expect(yield* isWanted(reviewer, yield* store.rows("inbox", { address: reviewer, state: "waiting" }))).toBe(false)
      expect(yield* store.row("inbox", { message })).toMatchObject({ state: "dropped" })
      expect(yield* owed("answer")).toEqual([])
      expect(yield* only("write")).toMatchObject({ address: "writer/dates", waits_for: null })
    }).pipe(Effect.provide(world({ changes: [change("writing")] }))))

  it.effect("a question waits through the checks that open the review, but not through checks after the verdict", () => {
    const changes = [change("checking", { last: submission, quick: "running" })]
    return Effect.gen(function*() {
      yield* setClock()
      yield* open("dates")
      const store = yield* Store
      const address = Address.make("reviewer/dates")
      const wanted = Effect.flatMap(store.rows("inbox", { address, state: "waiting" }), (rows) => isWanted(address, rows))
      const message = yield* ask("writer/dates", address)
      const row = yield* store.row("outbox", { message })
      yield* store.transaction((tx) => deliverRow(tx, row!))
      expect(yield* wanted).toBe(false)
      expect(yield* store.row("inbox", { message })).toMatchObject({ state: "waiting" })
      expect(yield* only("answer")).toMatchObject({ address, subject: message })
      changes[0] = change("reviewing", { last: submission, quick: "passed" })
      expect(yield* wanted).toBe(true)
      changes[0] = change("checking", { last: submission, quick: "passed", full: "running", reviews: reviewed("passed") })
      expect(yield* wanted).toBe(false)
      expect(yield* store.row("inbox", { message })).toMatchObject({ state: "dropped" })
      expect(yield* owed("answer")).toEqual([])
    }).pipe(Effect.provide(world({ changes })))
  })

  it.effect("a note leaves the writer free and neither asks nor answers a question", () =>
    Effect.gen(function*() {
      yield* setClock()
      const writer = Address.make("writer/dates")
      yield* send({ kind: "reply", from: writer, to: lineCto, subject: "dates", body: { text: "The dates are in UTC." } })
      expect(yield* owed("answer")).toEqual([])
      expect(yield* only("write")).toMatchObject({ address: writer, waits_for: null })
      const question = yield* ask(writer, lineCto)
      yield* send({ kind: "reply", from: lineCto, to: writer, subject: "dates", body: { text: "The export is ready." } })
      expect(yield* only("answer")).toMatchObject({ address: lineCto, subject: question })
      expect(yield* only("write")).toMatchObject({ waits_for: "reply" })
    }).pipe(Effect.provide(world({ changes: [change("writing")] }))))

  it.effect("a CTO that asked goes on with what came after its question, and what it owed before waits", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-23T11:01:30.000Z")
      yield* ask("line-cto/web", "general-cto", "web")
      yield* ask("general-cto", "controller", "web")
      yield* setClock()
      const waits = Effect.map(all, (duties) => Object.fromEntries(duties.filter(({ kind }) => kind !== "answer").map(({ kind, subject, waits_for }) => [`${kind} ${subject}`, waits_for])))
      expect(yield* owed("pending")).toEqual([])
      expect(yield* waits).toEqual({
        "resolve-review before": "reply",
        "resolve-review after": null,
        "take-request 2026-12-23-fechas": "reply"
      })
      yield* send({ kind: "request.confirmed", from: Address.make("controller"), to: cto, subject: "2026-12-23-fechas", body: { text: "Yes" } })
      yield* setClock("2026-12-23T12:01:00.000Z")
      expect((yield* waits)["take-request 2026-12-23-fechas"]).toBe(null)
    }).pipe(Effect.provide(world({
      files: { ...request("2026-12-23-fechas", "confirmed"), ...item("WEB-001", { opens: "cto" }) },
      changes: [
        change("writing", { change: { ...facts().change, name: ChangeName.make("before") }, last: submission, reviewResolution: { state: "held", at: at(1), canRule: true, round: 2 } }, { since: at(1) }),
        change("writing", { change: { ...facts().change, name: ChangeName.make("after") }, last: submission, reviewResolution: { state: "held", at: at(2), canRule: true, round: 2 } }, { since: at(2) })
      ]
    }))))

  it.effect("two that ask each other both have to answer", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* ask("writer/dates", "general-cto")
      yield* ask("general-cto", "writer/dates")
      expect((yield* owed("answer")).map(({ waits_for }) => waits_for)).toEqual([null, null])
    }).pipe(Effect.provide(world())))

  it.effect("is over when the change of one of them ended", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* open("dates", { state: "merged" })
      yield* ask("writer/dates", "general-cto")
      expect(yield* owed("answer")).toEqual([])
    }).pipe(Effect.provide(world())))
})

describe("the limit of a request", () => {
  const night = "2026-12-23T23:00:00.000Z"
  const morning = "2026-12-24T08:00:00.000Z"
  const limited = (state: string, items: ReadonlyArray<string> = []): Files => ({
    "requests/2026-12-22-fechas.md": record(
      { state, items, limit: { words: "de noche no", not_between: ["22:00", "08:00"], time_zone: "UTC", until_used_percent: null }, limit_draft: null, evidence: null, tried: null },
      "## Pedido\n\nQue la factura salga bien."
    )
  })
  const waits = Effect.map(all, (duties) => Object.fromEntries(duties.map(({ kind, subject, waits_for }) => [`${kind} ${subject}`, waits_for])))

  it.effect("holds what is owed of it, by itself and until its hour, and nothing of another one", () =>
    Effect.gen(function*() {
      yield* setClock(night)
      yield* open("dates", { item: "WEB-001" })
      yield* send({ kind: "question", from: Address.make("writer/dates"), to: cto, subject: "format", body: { text: "Which one?" } } as NewMessage)
      const question = (yield* only("answer")).subject
      const held = { "take-request 2026-12-23-otra": null, "write dates": "limit", [`answer ${question}`]: "limit" }
      expect(yield* waits).toEqual(held)
      yield* setClock(morning)
      expect(yield* waits).toEqual({ ...held, "write dates": "reply", [`answer ${question}`]: null })
    }).pipe(Effect.provide(world({
      files: { ...limited("taken", ["WEB-001"]), ...request("2026-12-23-otra", "confirmed"), ...item("WEB-001", { request: "2026-12-22-fechas" }) },
      changes: [change("writing", { change: { ...facts().change, item: "WEB-001" as never } })]
    }))))

  it.effect("holds what passed up to a role of the team, and not what the owner has to see", () =>
    Effect.gen(function*() {
      yield* setClock(night)
      yield* open("dates", { item: "WEB-001" })
      const duty = yield* only("write")
      const passes = (to: string) => Effect.flatMap(Store, (store) => store.transaction((tx) =>
        tx.put("duty_state", { duty: duty.id, revision: duty.revision, since: duty.since, given: 0, attempt: 2, waits_for: null, waits_since: null, passed_to: Address.make(to) })))
      yield* passes("general-cto")
      expect(yield* only("write")).toMatchObject({ waits_for: "limit", passed_to: cto })
      yield* passes("controller")
      expect(yield* only("write")).toMatchObject({ waits_for: "cto", passed_to: "controller" })
    }).pipe(Effect.provide(world({
      files: { ...limited("taken", ["WEB-001"]), ...item("WEB-001", { request: "2026-12-22-fechas" }) },
      changes: [change("writing", { change: { ...facts().change, item: "WEB-001" as never } })]
    }))))

  it.effect("takes its items out of a duty about several, and they come back at its hour", () =>
    Effect.gen(function*() {
      yield* setClock(night)
      const duty = yield* only("pending")
      expect(duty).toMatchObject({ address: lineCto, waits_for: null })
      const text = yield* says(duty)
      expect(duty.says + text).toContain("WEB-002")
      expect(duty.says + text).not.toContain("WEB-001")
      expect(yield* (yield* Duties).holds(duty)).toBe(true)
      yield* setClock(morning)
      const whole = yield* only("pending")
      expect(whole.id).not.toBe(duty.id)
      expect(yield* (yield* Duties).holds(duty)).toBe(false)
      expect(yield* says(whole)).toMatch(/WEB-001[^]*WEB-002/)
    }).pipe(Effect.provide(world({
      files: { ...limited("taken", ["WEB-001"]), ...item("WEB-001", { request: "2026-12-22-fechas", opens: "cto" }), ...item("WEB-002", { opens: "cto" }) }
    }))))
})

describe("the duties of the records", () => {
  it.effect("a request that was confirmed has to be taken, and one that was taken has not", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* only("take-request")).toMatchObject({ address: cto, subject: "2026-12-23-fechas", priority: 1, since: someDay })
    }).pipe(Effect.provide(world({ files: { ...request("2026-12-23-fechas", "confirmed"), ...request("2026-12-23-otra", "taken", ["WEB-001"]), ...item("WEB-001") } }))))

  it.effect("a request whose items are all done has to be closed, and not before", () =>
    Effect.gen(function*() {
      const duties = yield* Duties
      const work = yield* factsOwed
      expect(work.find(({ says }) => says.includes("2026-12-23-hecha"))?.says).toContain("request done")
      const messages = yield* Effect.forEach(work, duties.message)
      expect(messages.filter(({ body }) => "about" in body && body.about !== null)).toMatchObject([
        { kind: "pending", from: "supervisor", to: cto, body: { about: "request/2026-12-23-hecha", text: expect.stringContaining("request done") } }
      ])
    }).pipe(Effect.provide(world({
      files: {
        ...request("2026-12-23-hecha", "taken", ["WEB-001"]),
        ...request("2026-12-23-otra", "taken", ["WEB-001", "WEB-002"]),
        ...item("WEB-001", { state: "done" }),
        ...item("WEB-002", { state: "blocked", blocked_by: "A reason" })
      }
    }))))

  it.effect("an answer of the owner has to be applied by who asked, while an item is blocked by it", () =>
    Effect.gen(function*() {
      expect((yield* owed("apply-answer")).map(({ address, subject }) => [subject, address]).sort()).toEqual([
        ["2026-12-23-color", "line-cto/api"],
        ["2026-12-23-sola", "general-cto"]
      ])
    }).pipe(Effect.provide(world({
      files: {
        "project.yaml": projectWith({ lines: ["web", "api"] }),
        ...decision("2026-12-23-color", "answered", ["WEB-001"], "line-cto/api"),
        ...decision("2026-12-23-sola", "answered", ["WEB-002"], "supervisor"),
        ...decision("2026-12-23-lista", "answered", ["WEB-003"]),
        ...decision("2026-12-23-abierta", "asked", ["WEB-004"]),
        ...item("WEB-001", { state: "blocked", blocked_by: "2026-12-23-color" }),
        ...item("WEB-002", { state: "blocked", blocked_by: "2026-12-23-sola" }),
        ...item("WEB-003", { state: "done" }),
        ...item("WEB-004", { state: "blocked", blocked_by: "2026-12-23-abierta" })
      }
    }))))

  it.effect("the CTO of the only product line applies its answer while a missing line falls back to the general CTO", () =>
    Effect.gen(function*() {
      expect((yield* owed("apply-answer")).map(({ address, subject }) => [subject, address]).sort()).toEqual([
        ["2026-12-23-color", lineCto],
        ["2026-12-23-sola", cto]
      ])
    }).pipe(Effect.provide(world({
      files: {
        ...decision("2026-12-23-color", "answered", ["WEB-001"], "line-cto/web"),
        ...decision("2026-12-23-sola", "answered", ["WEB-002"], "line-cto/gone"),
        ...item("WEB-001", { state: "blocked", blocked_by: "2026-12-23-color" }),
        ...item("WEB-002", { state: "blocked", blocked_by: "2026-12-23-sola" })
      }
    }))))

  it.effect("neither an open sheet nor a trial waiting for product or the owner wakes the general CTO", () =>
    Effect.gen(function*() {
      const id = "2026-12-23-hecha"
      for (const state of ["asked", "answered"]) {
        const trial = { ...item("WEB-001", { state: "done" }), ...ask(state, []) }
        const sheet = { ...item("WEB-001", { state: "done", milestone: null }), ...request(id, "taken", ["WEB-001"]), ...ask(state, [id]) }
        for (const files of [trial, sheet]) expect(yield* owed("pending").pipe(Effect.provide(world({ files })))).toEqual([])
      }
    }))

  it.effect("the trial keeps the owner's exact words until the milestone is closed", () => {
    const words = "La fecha salió bien, incluso al volver a abrir la factura.\nProbé también con dos pedidos juntos."
    return Effect.gen(function*() {
      const work = yield* only("pending")
      expect(yield* says(work)).toContain(words)
      const records = yield* Records
      const { value } = yield* records.get("milestones")
      const milestones = value.header.milestones.map((one) => ({ ...one, state: "done" as const, evidence: [words] }))
      yield* records.write({ by: cto, message: "Closed", records: [
        { kind: "milestones", id: "", rev: value.header.rev, value: { ...value, header: { ...value.header, milestones } } }
      ] })
      expect(yield* owed("pending")).toEqual([])
      expect(yield* records.list("pending")).toMatchObject([{ value: { header: { state: "dropped", closed: { by: "supervisor" } } } }])
    }).pipe(Effect.provide(world({ files: { ...item("WEB-001", { state: "done" }), ...ask("closed", [], words) } })))
  })

  it.effect("the milestone has to be closed when its last item is done", () =>
    Effect.gen(function*() {
      const work = yield* only("pending")
      expect(work.address).toBe(cto)
      expect(work.says).toContain("record put milestones")
      expect(yield* says(work)).toMatch(/milestone m1.*done_when.*record put milestones/)
    }).pipe(Effect.provide(world({ files: { ...item("WEB-001", { state: "done" }), ...item("WEB-002", { state: "dropped" }) } }))))

  it.effect("and not while one is not done, nor when it has none and none waits for it", () =>
    Effect.gen(function*() {
      expect(yield* owed("pending").pipe(Effect.provide(world({ files: { ...item("WEB-001", { state: "done" }), ...item("WEB-002") } })))).toEqual([])
      expect(yield* owed("pending").pipe(Effect.provide(world()))).toEqual([])
    }))

  it.effect("one with no items is owed when a later one waits for it", () =>
    Effect.gen(function*() {
      expect(yield* says(yield* only("pending"))).toMatch(/milestone m1.*no items/)
    }).pipe(Effect.provide(world({ files: { ...milestones("m1", "m2"), ...item("WEB-001", { milestone: "m2", opens: "cto" }) } }))))

  it.effect("a role with no model waits for the owner and gives the general CTO no duty", () =>
    Effect.gen(function*() {
      expect(yield* kinds).toEqual([])
      expect(yield* missingModels).toEqual(["infrastructure-cto", "line-cto", "reviewer"])
    }).pipe(Effect.provide(world({
      files: { "project.yaml": projectWith({ roles: { "general-cto": role, writer: role } }) }
    }))))

  it.effect("a runbook needs a model for who runs it", () =>
    Effect.gen(function*() {
      expect(yield* missingModels).toEqual(["operator"])
    }).pipe(Effect.provide(world({
      files: { "project.yaml": projectWith({ roles: { "general-cto": role, "infrastructure-cto": role, "line-cto": role, writer: role, reviewer: role } }), ...runbookFile("copies") }
    }))))

  it.effect("the runbooks that every project has need none", () =>
    Effect.gen(function*() {
      expect(yield* missingModels).toEqual([])
    }).pipe(Effect.provide(world({
      files: { "project.yaml": projectWith({ roles: { "general-cto": role, "infrastructure-cto": role, "line-cto/web": role, writer: role, reviewer: role } }), ...runbookFile("leak"), ...runbookFile("bootstrap") }
    }))))

  it.effect("a project that began with this mstack needs a model for the product role", () =>
    Effect.gen(function*() {
      const table = { "general-cto": role, "infrastructure-cto": role, "line-cto": role, writer: role, reviewer: role }
      const missing = (over: object) => missingModels.pipe(
        Effect.provide(world({ files: { "project.yaml": projectWith({ roles: table, ...over }) } }))
      )
      expect(yield* missing({ started_on: "2.0" })).toEqual(["product"])
      expect(yield* missing({ started_on: "2.0", roles: { ...table, product: role } })).toEqual([])
      expect(yield* missing({})).toEqual([])
    }))

  it.effect("what the owner did not see has to be shown, until the chat shows that text", () =>
    Effect.gen(function*() {
      const duty = yield* only("show")
      expect(duty).toMatchObject({ address: "controller", subject: "2026-12-23-color" })
      const { message } = yield* Duties
      expect(yield* message(duty)).toMatchObject({ kind: "decision.asked", to: "controller", body: { decision: "2026-12-23-color" } })
      const store = yield* Store
      const text_hash = decisionHash((yield* (yield* Records).get("decision", "2026-12-23-color")).value)
      yield* store.transaction((tx) => tx.insert("shown", { item: "decision/2026-12-23-color", text_hash, at: tx.at }))
      expect(yield* owed("show")).toEqual([])
    }).pipe(Effect.provide(world({ files: decision("2026-12-23-color", "asked", []) }))))

  it.effect("what the team answered has to be shown too, and a question and what passed up are owed already", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const controller = Address.make("controller")
      const asked = yield* send({ kind: "question", from: controller, to: cto, subject: "web", body: { text: "How is it going?" } })
      yield* send({ kind: "question", from: cto, to: controller, subject: "web", body: { text: "Which one?" } })
      expect(yield* owed("show")).toEqual([])
      const reply = yield* send({ kind: "reply", from: cto, to: controller, subject: "web", reply_to: asked, body: { text: "Well" } })
      expect(yield* only("show")).toMatchObject({ address: "controller", subject: reply, since: someDay, waits_for: null })
      const { body_sha256 } = (yield* store.row("outbox", { message: reply }))!
      yield* store.transaction((tx) => tx.insert("shown", { item: `reply/${reply}`, text_hash: body_sha256, at: tx.at }))
      expect(yield* owed("show")).toEqual([])
    }).pipe(Effect.provide(world())))
})

const role = { model: "model-a", effort: "high", pool: "main" }
function projectWith(over: object) {
  const every = Object.fromEntries(["general-cto", "infrastructure-cto", "line-cto", "writer", "reviewer"].map((name) => [name, role]))
  return printYaml({
    format: "2.0",
    rev: 1,
    name: "Facturas",
    goal: "Facturar",
    reality_test: "Una factura",
    level: "product",
    owner_language: "es",
    lines: ["web", "infrastructure"],
    roles: every,
    limits: { open_changes: "none" },
    retention_days: 90,
    ...over
  })
}

describe("the facts of an adoption", () => {
  const audit = "2026-12-23-audit"
  const files = {
    "project.yaml": projectWith({ roles: { "general-cto": role, architect: role, "infrastructure-cto": role } }),
    ...request(audit, "taken", ["WEB-001"]),
    ...item("WEB-001", { state: "done", request: audit })
  }
  const cases = [
    ["an item ready to open", item("WEB-002", { opens: "cto" }), lineCto, "There is room on web"],
    ["a completed milestone", {}, cto, "At the end of the milestone m1"],
    ["a stalled milestone", item("WEB-002", { state: "blocked", blocked_by: "Waiting for a clock" }), cto, "Nothing can start in milestone m1"]
  ] as const
  for (const [what, extra, address, text] of cases) {
    it.effect(`only the audit request is due until one line can build, even with ${what}`, () =>
      Effect.gen(function*() {
        const records = yield* Records
        const { value } = yield* records.get("project")
        const { roles } = value.header
        const row = Object.values(roles)[0]!
        const team = (rev: number, rows: Readonly<Record<string, typeof row>>) => records.write({
          by: "owner", message: "Choose the team", records: [
            { kind: "project", id: "", rev, value: { ...value, header: { ...value.header, roles: { ...roles, ...rows } } } }
          ]
        })
        const end = yield* only("pending")
        expect(end).toMatchObject({ address: cto, says: expect.stringContaining(`Check the end of the request ${audit}`) })
        expect(yield* records.list("pending")).toHaveLength(1)

        const reviewer = { ...row, model: "model-b" }
        yield* team(1, { "writer/infrastructure": row, "reviewer/web": reviewer })
        expect(yield* factsOwed).toEqual([end])
        // One line is enough for the whole project, even for items on web.
        yield* team(2, { "writer/infrastructure": row, reviewer })
        const work = yield* factsOwed
        expect(work).toContainEqual(end)
        const others = work.filter(({ id }) => id !== end.id)
        expect(others).toMatchObject([{ address, says: expect.stringContaining(text) }])

        yield* team(3, {})
        expect(yield* factsOwed).toEqual([end])
        expect(yield* (yield* Duties).holds(others[0]!)).toBe(false)
        const withdrawn = (yield* records.list("pending")).filter(({ value }) => value.header.state === "dropped")
        expect(withdrawn).toMatchObject([{ value: { header: { closed: { by: "supervisor" } } } }])
      }).pipe(Effect.provide(world({ files: { ...files, ...extra } }))))
  }
})

describe("an item that could start", () => {
  it.effect("is nobody's when it opens by itself", () =>
    Effect.gen(function*() {
      expect(yield* all).toEqual([])
    }).pipe(Effect.provide(world({ files: item("WEB-001") }))))

  const exceptions: Readonly<Record<string, readonly [Options, string]>> = {
    "it is not prepared": [{ files: item("WEB-001", { opens: "cto", goal: undefined, touches: "unknown" }) }, "it has no goal, touches"],
    "its CTO kept it": [{ files: item("WEB-001", { opens: "cto" }) }, "no mark to open by itself"],
    "nobody marked it": [{ files: item("WEB-001", { marked_at: null }) }, "no mark to open by itself"],
    "it is of the infrastructure, and nobody decided an architecture": [{ files: item("WEB-001"), mstackYaml: { danger_infrastructure: ["src/"] } }, "no architecture that is decided"],
    "an error there costs, and nobody decided an architecture": [{ files: item("WEB-001"), mstackYaml: { danger: ["src/"] } }, "no architecture that is decided"],
    "something else was merged there": [{ files: item("WEB-001"), moved: ["src/dates.ts", "README.md"] }, "src/dates.ts changed since it was marked"]
  }
  for (const [why, [options, text]] of Object.entries(exceptions)) {
    it.effect(`is of its CTO when ${why}`, () =>
      Effect.gen(function*() {
        const duty = yield* only("pending")
        expect(duty).toMatchObject({ address: lineCto, subject: expect.stringMatching(/^pending\//) })
        const said = yield* says(duty)
        expect(said).toContain("WEB-001")
        expect(said).toContain(text)
        expect(said).toContain("open")
      }).pipe(Effect.provide(world(options))))
  }

  it.effect("is of its CTO when another change that is open has its files", () =>
    Effect.gen(function*() {
      yield* open("dates", { touches: ["src"] })
      expect(yield* says(yield* only("pending"))).toContain("src/dates.ts with dates")
    }).pipe(Effect.provide(world({ files: item("WEB-001") }))))

  /** Its message, sent: a text that the board refuses fails here. */
  const sent = Effect.fnUntraced(function*(duty: OwedNow) {
    const message = yield* (yield* Duties).message(duty)
    yield* send(message)
    return (message.body as { readonly text: string }).text
  })
  const many = (howMany: number, over: (at: number) => object = () => ({})) =>
    Object.assign({}, ...Array.from({ length: howMany }, (_, at) => item(`WEB-${String(at + 1).padStart(3, "0")}`, over(at)))) as Files

  it.effect("however many there are, all of them are given: what does not fit is in a file", () =>
    Effect.gen(function*() {
      const duty = yield* only("pending")
      expect(duty.says.length).toBeLessThan(1000)
      const text = yield* sent(duty)
      expect(text).toContain("Open each one with `open`")
      expect(text).toContain("- WEB-001: ")
      const path = /\.mstack\/state\/(\S+) of the project/.exec(text)![1]!
      const store = yield* Store
      const whole = yield* store.readText({ path, sha256: path.split("/")[1] as never })
      expect(whole.match(/^- WEB-/gm)).toHaveLength(300)
    }).pipe(Effect.provide(world({ files: many(300, () => ({ opens: "cto" })) }))))

  it.effect("the ones that share many files with the changes that are open are given too", () =>
    Effect.gen(function*() {
      yield* Effect.forEach(Array.from({ length: 10 }, (_, at) => at), (at) => open(`change-${at}`, { touches: ["src"] }))
      expect(yield* sent(yield* only("pending"))).toContain("Open each one with `open`")
    }).pipe(Effect.provide(world({
      files: many(30, () => ({ touches: Array.from({ length: 10 }, (_, at) => `src/a-folder-with-a-long-name/file-${at}.ts`) }))
    }))))

  it.effect("a plan of many items is given too", () =>
    Effect.gen(function*() {
      const duty = yield* only("pending")
      expect((yield* (yield* Records).list("pending"))[0]!.text.match(/^- WEB-/gm)).toHaveLength(300)
      expect(duty.says.length).toBeLessThan(1000)
      const text = yield* sent(duty)
      expect(text).toContain("- WEB-001 waits for the request 2026-12-22-fechas, that is not confirmed\n")
      expect(text).toContain(".mstack/state/")
    }).pipe(Effect.provide(world({
      files: { ...milestones("m1"), ...request("2026-12-22-fechas", "rejected"), ...many(300, () => ({ request: "2026-12-22-fechas" })) }
    }))))

  it.effect("a merge somewhere else does not hold it", () =>
    Effect.gen(function*() {
      expect(yield* all).toEqual([])
    }).pipe(Effect.provide(world({ files: item("WEB-001"), moved: ["README.md"] }))))

  it.effect("waits with no duty when there is no room, when it is being done, and when another one goes before", () =>
    Effect.gen(function*() {
      const kept = item("WEB-001", { opens: "cto" })
      expect(yield* owed("pending").pipe(Effect.provide(world({ files: kept, room: false })))).toEqual([])
      expect(yield* Effect.andThen(open("dates", { item: "WEB-001" }), kinds).pipe(Effect.provide(world({ files: kept })))).toEqual([])
      const after = { ...item("WEB-001"), ...item("WEB-002", { opens: "cto", after: ["WEB-001"] }) }
      expect(yield* owed("pending").pipe(Effect.provide(world({ files: after })))).toEqual([])
    }))

  it.effect("when none can start, the plan is owed, with what each one waits for", () =>
    Effect.gen(function*() {
      const duty = yield* only("pending")
      expect(duty).toMatchObject({ address: cto, subject: expect.stringMatching(/^pending\//), waits_for: null })
      expect(duty.says).toContain("record put backlog")
      expect(yield* says(duty)).toContain("WEB-001 waits for WEB-002")
      expect(yield* says(duty)).toContain("WEB-003 waits for the request 2026-12-23-fechas")
    }).pipe(Effect.provide(world({
      files: {
        ...request("2026-12-23-fechas", "draft"),
        ...item("WEB-001", { after: ["WEB-002"] }),
        ...item("WEB-002", { state: "blocked", blocked_by: "The key did not come" }),
        ...item("WEB-003", { request: "2026-12-23-fechas" })
      }
    }))))

  it.effect("the plan waits for the owner when all of it waits for an answer", () =>
    Effect.gen(function*() {
      expect(yield* owed("pending")).toEqual([])
    }).pipe(Effect.provide(world({
      files: {
        ...decision("2026-12-23-color", "asked", ["WEB-002"]),
        ...item("WEB-001", { after: ["WEB-002"] }),
        ...item("WEB-002", { state: "blocked", blocked_by: "2026-12-23-color" })
      }
    }))))

  it.effect("an item that is open does not start while the owner has a question that stops it", () =>
    Effect.gen(function*() {
      expect(yield* owed("pending")).toEqual([])
      expect(yield* (yield* Records).list("pending")).toEqual([])
    }).pipe(Effect.provide(world({
      files: { ...decision("2026-12-23-color", "asked", ["WEB-001"]), ...item("WEB-001") }
    }))))

  it.effect("the plan waits for the owner when what is left is of a request that was not confirmed", () =>
    Effect.gen(function*() {
      expect(yield* owed("pending")).toEqual([])
    }).pipe(Effect.provide(world({
      files: { ...request("2026-12-23-fechas", "draft"), ...item("WEB-001", { request: "2026-12-23-fechas" }) }
    }))))

  const held = (over: object = {}) => ({ ...item("WEB-001", { state: "done" }), ...item("WEB-002", { state: "blocked", blocked_by: "lo que se encuentre en las fuentes", ...over }) })

  it.effect("with nothing open, what waits for a sentence has nobody else to move it", () =>
    Effect.gen(function*() {
      const duty = yield* only("pending")
      expect(duty).toMatchObject({ address: cto, subject: expect.stringMatching(/^pending\//), waits_for: null })
      expect(yield* sent(duty)).toContain("- WEB-002 waits for lo que se encuentre en las fuentes")
    }).pipe(Effect.provide(world({ files: held() }))))

  it.effect("the supervisor withdraws the stalled milestone's pending when an item can start", () =>
    Effect.gen(function*() {
      const work = yield* only("pending")
      const records = yield* Records
      const { value } = yield* records.get("backlog", "WEB-002")
      const header = { ...value.header, state: "open" as const, blocked_by: null }
      yield* records.write({ by: cto, message: "Unblocked", records: [
        { kind: "backlog", id: header.id, rev: header.rev, value: { ...value, header } }
      ] })
      expect(yield* owed("pending")).toEqual([])
      expect(yield* (yield* Duties).holds(work)).toBe(false)
      expect(yield* records.list("pending")).toMatchObject([{ value: { header: { state: "dropped", closed: { by: "supervisor" } } } }])
    }).pipe(Effect.provide(world({ files: held() }))))

  it.effect("it waits for a reply while somebody writes what the sentence may speak of", () =>
    Effect.gen(function*() {
      const waits = (files: Files) => Effect.map(factsOwed.pipe(Effect.provide(world({ files: { ...held(), ...files } }))), (all) => all.map(({ waits_for }) => waits_for))
      for (const [state, waits_for] of [["asked", "reply"], ["dropped", null]]) expect(yield* waits(researchFile("2026-12-23-fuentes", "¿Hay datos?", { state }))).toEqual(waits_for === "reply" ? [] : [null])
      for (const [state, waits_for] of [["drafting", "reply"], ["proposed", "reply"], ["superseded", null]]) {
        expect(yield* waits(architectureFile("2026-12-23-datos", { state }))).toEqual(waits_for === "reply" ? [] : [null])
      }
    }))

  it.effect("what waits for a decision or for the product role has its own duty, and what is of another milestone or being done is nobody's", () =>
    Effect.gen(function*() {
      const none = (files: Files) => Effect.map(factsOwed.pipe(Effect.provide(world({ files }))), (all) => expect(all).toEqual([]))
      yield* none({ ...decision("2026-12-23-color", "asked", ["WEB-002"]), ...held({ blocked_by: "2026-12-23-color" }) })
      yield* none(held({ blocked_by: "product/2026-12-23-porciones" }))
      for (const files of [{ ...milestones("m1", "m2"), ...held({ milestone: "m2" }) }, held({ state: "dropped" })]) {
        expect(yield* factsOwed.pipe(Effect.provide(world({ files })))).toMatchObject([{ says: expect.stringContaining("end of the milestone m1") }])
      }
      expect(yield* Effect.andThen(open("dates", { item: "WEB-002" }), factsOwed).pipe(Effect.provide(world({ files: held() })))).toEqual([])
    }))
})

describe("what the supervisor knows of a duty", () => {
  const here = () => world({ changes: [change("writing")] })

  it.effect("its message has the id of its attempt", () =>
    Effect.gen(function*() {
      const duties = yield* Duties
      const duty = yield* only("write")
      const ids = []
      for (let attempt = 0; attempt < defaults.duties.attempts; attempt++) ids.push((yield* duties.message({ ...duty, attempt })).id)
      expect(new Set(ids).size).toBe(defaults.duties.attempts)
      expect(ids[0]).toBe(dutyMessageId({ duty: duty.id, revision: duty.revision, given: 0, attempt: 0 }))
      expect(yield* duties.message(duty)).toMatchObject({ kind: "duty", to: "writer/dates", change: "dates", body: { text: `You owe ${duty.says}.` } })
    }).pipe(Effect.provide(here())))

  it.effect("holds only with the revision that was given", () =>
    Effect.gen(function*() {
      const { holds } = yield* Duties
      const duty = yield* only("write")
      expect(yield* holds(duty)).toBe(true)
      expect(yield* holds({ ...duty, revision: "0".repeat(64) as never })).toBe(false)
    }).pipe(Effect.provide(here())))

  it.effect("a wait is kept with its hour, goes up one class each quarter of an hour, and says how long it was", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const wait = (waits_for: "account" | null) => Effect.flatMap(only("write"), (duty) => store.transaction((tx) => keepWait(tx, duty, waits_for)))
      expect(yield* wait("account")).toBe(true)
      expect(yield* only("write")).toMatchObject({ waits_for: "account", priority: 6 })
      yield* pass("15 minutes")
      expect(yield* wait("account")).toBe(false)
      expect(yield* only("write")).toMatchObject({ waits_for: "account", priority: 5 })
      // One more each time, and what it is stays the same
      yield* pass("30 minutes")
      expect(yield* only("write")).toMatchObject({ priority: 3, class: 6 })
      yield* wait(null)
      expect(yield* only("write")).toMatchObject({ waits_for: null, priority: 6 })
      expect(yield* store.rows("event", { kind: "duty.waited" })).toMatchObject([{ data: { waits_for: "account", seconds: 2700, role: "writer" } }])
    }).pipe(Effect.provide(here())))

  it.effect("whoever read it before it passed up does not take it from its CTO", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const duty = yield* only("write")
      yield* store.transaction((tx) => tx.insert("duty_state", { ...rowOf(duty), attempt: 3, waits_for: "cto", waits_since: tx.at, passed_to: cto }))
      expect(yield* store.transaction((tx) => keepWait(tx, duty, null))).toBe(false)
      expect(yield* only("write")).toMatchObject({ waits_for: "cto", passed_to: cto })
    }).pipe(Effect.provide(here())))

  it.effect("one that passed up waits for a CTO", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const duty = yield* only("write")
      yield* store.transaction((tx) => tx.insert("duty_state", { ...rowOf(duty), attempt: 3, waits_for: "cto", waits_since: tx.at, passed_to: cto }))
      expect(yield* only("write")).toMatchObject({ waits_for: "cto", passed_to: cto, attempt: 3 })
    }).pipe(Effect.provide(here())))

  it.effect("a failure reading the base raises a flag without hiding independent pending work", () =>
    Effect.gen(function*() {
      expect((yield* only("pending")).subject).toBe("pending/2026-12-23-check")
      expect(yield* (yield* Store).rows("flag")).toMatchObject([{ subject: "duties", state: "open" }])
    }).pipe(Effect.provide(world({ fails: true, files: {
      ...item("WEB-001"),
      "pending/2026-12-23-check.md": record({
        given_at: at(0), given_by: cto, holder: lineCto, about: null, by: null, state: "open", closed: null
      }, "Check it")
    } }))))

  it.effect("a kind that fails is one flag, and hides no other", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      // The flag that says it is owed too
      expect(yield* kinds).toEqual(["take-request", "flag"])
      yield* kinds
      expect(yield* store.rows("flag")).toMatchObject([{ subject: "duties", state: "open" }])
      expect(yield* store.rows("outbox", { kind: "flag" })).toMatchObject([{ address: cto }])
    }).pipe(Effect.provide(world({ fails: true, files: request("2026-12-23-fechas", "confirmed") }))))
})
