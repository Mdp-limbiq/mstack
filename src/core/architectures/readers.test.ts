import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import architecture from "../../programs/architecture.ts"
import { desk, refusal as refused } from "../../programs/owner-side/fixtures/desk.ts"
import work from "../../programs/pending.ts"
import review from "../../programs/review.ts"
import pending from "../duties/pending.ts"
import { facturas } from "../guidance/fixtures/facturas.ts"
import { finishIntent } from "../owner/intents.ts"
import { Store } from "../services/store.ts"
import { Address } from "../schema/address.ts"
import { Guidance } from "../services/guidance.ts"
import { Records } from "../services/records.ts"
import { news, refusal, sessionOf } from "../stages/fixtures/team.ts"
import { nameOf } from "../workspaces/names.ts"
import { asked, cto, decides, passes, pointText, puts, web } from "./fixtures/method.ts"
import { one } from "./fixtures/programs.ts"
import { architectOf, finish } from "./messages.ts"

it.effect("only submission, a report and a decision finish the corresponding assignments", () =>
  Effect.gen(function*() {
    yield* setClock()
    const slug = yield* asked("dates")
    const records = yield* Records
    const check = Effect.fnUntraced(function*(address: Address, command: string) {
      const duty = (yield* pending.owes).find((one) => one.address === address)!
      const id = duty.subject.slice("pending/".length)
      expect(duty.also).toContain(command)
      expect(duty.also).not.toContain("pending_done")
      expect((yield* records.get("pending", id)).text).toContain(command)
      expect(yield* Effect.flip(one(address, work, "done", { id, text: "Tried" }))).toMatchObject({
        _tag: "Refused", rule: "fact-holds", satisfy: expect.stringContaining(command)
      })
      expect(yield* pending.owes).toContainEqual(duty)
      return id
    })
    const draft = yield* check(architectOf(slug), "architecture submit")
    yield* passes(slug)
    expect((yield* records.get("pending", draft)).value.header.state).toBe("done")
    const proposal = yield* check(web, "architecture decide")
    const { reader } = yield* one(web, architecture, "read", { slug })
    const id = yield* check(reader, "review --architecture")
    expect((yield* pending.owes).find(({ address }) => address === web)?.waits_for).toBe("reply")
    yield* one(reader, review, "only", { architecture: slug, text: "Use one copy" })
    expect((yield* records.get("pending", id)).value.header.state).toBe("done")
    const resumed = yield* pending.owes
    expect(resumed).toMatchObject([{ address: web, subject: `pending/${proposal}` }])
    expect(resumed[0]!.waits_for).toBeUndefined()
    yield* decides(slug)
    expect(yield* pending.owes).toEqual([])
  }).pipe(Effect.provide(desk())))

it.effect("a premature completion is repaired once without rewriting the proposal", () =>
  Effect.gen(function*() {
    yield* setClock()
    const slug = yield* asked("dates")
    yield* passes(slug)
    const records = yield* Records
    const before = yield* records.get("architecture", slug)
    const id = before.value.header.pending![0]!
    const prior = yield* records.get("pending", id)
    yield* records.write({ by: web, message: "Tried", records: [yield* finish(prior, "Tried")] })
    for (let n = 0; n < 2; n++) {
      expect(yield* pending.owes).toMatchObject([{ address: web, subject: `pending/${id}`, facts: { rev: 3 } }])
      expect(yield* records.get("architecture", slug)).toEqual(before)
      expect((yield* records.get("pending", id)).value.header).toMatchObject({ state: "open", closed: null })
    }
  }).pipe(Effect.provide(desk())))

it.effect("a reading marked done before a report comes back once, even if the holder said Reported", () =>
  Effect.gen(function*() {
    yield* setClock()
    const slug = yield* asked("dates")
    yield* passes(slug)
    const { reader, pending: id } = yield* one(web, architecture, "read", { slug })
    const records = yield* Records
    yield* records.write({ by: reader, message: "Tried", records: [yield* finish(yield* records.get("pending", id), "Reported")] })
    for (let n = 0; n < 2; n++) {
      const open = yield* pending.owes
      expect(open).toHaveLength(2)
      expect(open.find(({ address }) => address === reader)).toMatchObject({ facts: { rev: 3 } })
      expect(open.find(({ address }) => address === web)?.waits_for).toBe("reply")
    }
    yield* one(reader, review, "only", { architecture: slug, text: "Ready" })
    expect(yield* pending.owes).toMatchObject([{ address: web }])
  }).pipe(Effect.provide(desk())))

it.effect("each requested reader has a separate address and session and sees only its point and decision", () =>
  Effect.gen(function*() {
    yield* setClock()
    const slug = yield* asked("dates")
    const architect = architectOf(slug)
    yield* puts(slug, "pdf", pointText([], {}, "One signed copy.").replace("## Options", "## Options\nSecret reasoning"))
    yield* puts(slug, "tax", pointText([], {}, "Another point."))
    yield* passes(slug, { text: "Rest of it", points: ["pdf", "tax"] })
    const readers = []
    for (const by of [architect, web, cto]) {
      const { reader } = yield* one(by, architecture, "read", { slug, point: "pdf" })
      readers.push(Address.make(reader))
    }
    expect(new Set([architect, web, cto, ...readers].map(nameOf)).size).toBe(6)
    const sessions = yield* Effect.forEach([architect, web, cto, ...readers], (address) => sessionOf(address, { change: null }))
    expect(new Set(sessions.map(({ id }) => id)).size).toBe(6)
    const reader = readers[0]!
    expect(reader).toMatch(/^reviewer\/architecture\/[^/]+\/point-pdf\//)
    const brief = yield* (yield* Guidance).brief(reader, new Set())
    for (const shows of ["A notice is sent twice.", "One signed copy."]) expect(brief.text).toContain(shows)
    for (const hidden of ["Secret reasoning", "Another point.", "Rest of it", "What dates needs.", "architecture/adr", "architecture/points"]) expect(brief.text).not.toContain(hidden)
    for (const { id: session } of sessions.slice(0, 3)) {
      expect(yield* refused(review, "only", { architecture: slug, text: "Wrong session" },
        { caller: { _tag: "Role", address: reader, role: "reviewer", session } })).toBe("other-eyes")
    }
    expect(yield* refusal(one(Address.make("line-cto/api"), architecture, "read", { slug }))).toBe("not-your-architecture")
    expect(yield* refusal(one(web, architecture, "read", { slug, point: "other" }))).toBe("not-your-record")
  }).pipe(Effect.provide(facturas())))

it.effect("the report is saved once, reaches both roles, and survives correction and decision", () =>
  Effect.gen(function*() {
    yield* setClock()
    const slug = yield* asked("dates")
    const architect = architectOf(slug)
    yield* passes(slug, { text: "First proposal." })
    const { reader, pending: id } = yield* one(web, architecture, "read", { slug, whole: true })
    const fresh = yield* one(architect, architecture, "read", { slug })
    expect(fresh.reader).toContain("/fresh/")
    expect(reader).toContain("/whole/")
    expect(yield* pending.owes).toHaveLength(3)
    const says = (text: string) => one(reader, review, "only", { architecture: slug, text })
    expect(yield* refusal(says(`sk-ant-api03-${"a".repeat(40)}`))).toBe("no-key")
    const records = yield* Records
    expect((yield* records.get("pending", id)).value.header.state).toBe("open")
    yield* news(slug)
    const text = "Two notices after a retry.\n## Text\nOne lost receipt."
    yield* says(text)
    expect(yield* refusal(says(text))).toBe("not-your-review")
    expect((yield* records.get("pending", id)).value.header.state).toBe("done")
    const sent = yield* news(slug)
    expect(sent.map(({ to }) => to).sort()).toEqual([architect, web])
    for (const message of sent) expect(message).toMatchObject({ kind: "happened", body: { what: "architecture.read", facts: { reader, text } } })
    yield* passes(slug, { text: "Corrected the retry." })
    yield* decides(slug)
    const kept = yield* records.get("architecture", slug)
    for (const line of ["First proposal.", reader, text, "Corrected the retry."]) expect(kept.text).toContain(line)
    expect(yield* pending.owes).toEqual([])
    expect(yield* refusal(one(fresh.reader, review, "only", { architecture: slug, text }))).toBe("not-your-review")
  }).pipe(Effect.provide(desk())))

it.effect("a cut after saving the report loses neither notification, even after another reading", () =>
  Effect.gen(function*() {
    yield* setClock()
    const slug = yield* asked("notices")
    yield* passes(slug)
    const first = yield* one(web, architecture, "read", { slug })
    const second = yield* one(web, architecture, "read", { slug })
    const store = yield* Store
    const cut = Store.of({
      ...store,
      transaction: (body) => store.transaction((tx) => body({
        ...tx, send: (message) => message.kind === "happened" ? Effect.interrupt : tx.send(message)
      }))
    })
    const says = (reader: Address, text: string) => one(reader, review, "only", { architecture: slug, text })
    expect((yield* Effect.exit(says(first.reader, "First report").pipe(Effect.provideService(Store, cut))))._tag).toBe("Failure")
    const records = yield* Records
    expect((yield* records.get("architecture", slug)).text).toContain("First report")
    const open = yield* store.rows("intent", { done_at: null })
    expect(open).toHaveLength(1)
    yield* says(second.reader, "Second report")
    for (const left of yield* store.rows("intent", { done_at: null })) yield* finishIntent(left)
    expect(yield* store.rows("intent", { done_at: null })).toEqual([])
    const sent = yield* news(slug)
    for (const to of [web, architectOf(slug)]) {
      expect(sent.filter((one) => one.to === to)).toMatchObject([
        { kind: "happened", body: { facts: { text: "First report" } } },
        { kind: "happened", body: { facts: { text: "Second report" } } }
      ])
    }
    const kept = (yield* records.get("architecture", slug)).text
    for (const line of ["First report", "Second report"]) expect(kept.split(line)).toHaveLength(2)
  }).pipe(Effect.provide(desk())))

it.effect("simultaneous readings keep both reports and point to the file when the report exceeds the bus limit", () =>
  Effect.gen(function*() {
    yield* setClock()
    const slug = yield* asked("invoices")
    yield* passes(slug)
    const ask = () => one(web, architecture, "read", { slug, whole: true })
    const [first, second] = yield* Effect.all([ask(), ask()], { concurrency: 2 })
    expect(first.reader).not.toBe(second.reader)
    const large = "Repeated after a crash.\n".repeat(500)
    const says = (reader: Address, text: string) => one(reader, review, "only", { architecture: slug, text })
    yield* Effect.all([says(first.reader, large), says(second.reader, "Independent finding")], { concurrency: 2 })
    const kept = yield* (yield* Records).get("architecture", slug)
    expect(kept.text).toContain(large)
    expect(kept.text).toContain("Independent finding")
    const sent = yield* news(slug)
    for (const to of [web, architectOf(slug)]) {
      const both = sent.filter((message) => message.to === to)
      expect(both).toHaveLength(2)
      expect(both).toEqual(expect.arrayContaining([
        expect.objectContaining({ body: expect.objectContaining({ facts: { reader: first.reader, text: expect.stringContaining(kept.path) } }) }),
        expect.objectContaining({ body: expect.objectContaining({ facts: { reader: second.reader, text: "Independent finding" } }) })
      ]))
    }
  }).pipe(Effect.provide(desk())))
