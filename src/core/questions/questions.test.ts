import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pass } from "../../../test/support/clock.ts"
import { defaultProject } from "../../../test/support/world.ts"
import research from "../../programs/research.ts"
import { facturas, researchFile, uuid } from "../guidance/fixtures/facturas.ts"
import { Address } from "../schema/address.ts"
import { longestBody } from "../schema/messages.ts"
import type { DatedId } from "../schema/ids.ts"
import { uuidV5 } from "../schema/hash.ts"
import { Uuid } from "../schema/ids.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { one, owed, owedOf, owes, run } from "../architectures/fixtures/programs.ts"
import { cto, news, refusal } from "../stages/fixtures/team.ts"
import type { Asked } from "../stages/fixtures/team.ts"
import { tellAnswered } from "./answer.ts"
import { askedMessage, researcherOf } from "./messages.ts"
import { secondOpinion } from "./second-opinion.ts"

const question = (text: string, more: object = {}) => ({ question: text, known: "the store keeps UTC", ...more })
const three = [question("Where is the zone of a customer?"), question("Who makes the PDF?"), question("What does the list show?")]
const answer = { answer: "It is in the table of customers." }

const ask = (questions: ReadonlyArray<object>, by = cto, asked: Asked = {}) => run(by, research, "ask", { questions }, asked)
const answers = (id: DatedId, given: object = {}, asked: Asked = {}) =>
  Effect.andThen(pass("1 minute"), one(researcherOf(id), research, "answer", { ...answer, ...given }, { ...asked, filled: { id, ...asked.filled } }))
const idsOf = (all: ReadonlyArray<{ readonly id: DatedId }>) => all.map(({ id }) => id)
const answersSent = Effect.flatMap(Store, (store) => store.rows("outbox", { kind: "research.answered" }))

const test = (name: string, body: Effect.Effect<unknown, unknown, any>) => it.effect(name, () => body.pipe(Effect.provide(facturas())), 30_000)

describe("three questions at once", () => {
  test("each have their own researcher", Effect.gen(function*() {
    const ids = idsOf(yield* ask(three))
    const today = ids[0]!.slice(0, 10)
    expect(ids).toEqual([`${today}-where-is-the-zone-of`, `${today}-who-makes-the-pdf`, `${today}-what-does-the-list-show`])
    const records = yield* Records
    const all = yield* records.list("research")
    for (const one of all) expect(Object.keys(one.value.header).toSorted()).toEqual(["asked_by", "format", "known", "model", "rev", "state"])
    expect(all.map(({ value }) => value.header.state)).toEqual(["asked", "asked", "asked"])
    expect(yield* news(ids[1]!)).toMatchObject([{ kind: "research.asked", from: cto, to: `researcher/${ids[1]}`, body: { question: "Who makes the PDF?", known: "the store keeps UTC" } }])
    expect((yield* owes("research")).toSorted()).toEqual(ids.map((id) => `researcher/${id}: ${id}`).toSorted())
  }))

  test("wake only who asked as each answer arrives", Effect.gen(function*() {
    const ids = idsOf(yield* ask(three))
    yield* answers(ids[2]!)
    expect(yield* answersSent).toMatchObject([{ address: cto, subject: ids[2], copy_to: null, wakes: "yes", from_address: "supervisor" }])
    yield* answers(ids[0]!)
    expect(yield* owes("research")).toEqual([`researcher/${ids[1]}: ${ids[1]}`])
    expect(yield* answers(ids[1]!, { answer: "The server makes it." })).toEqual({ id: ids[1], to: cto })
    expect(yield* answersSent).toHaveLength(3)
    for (const [at, id] of ids.entries()) {
      const sent = (yield* news(id)).filter(({ kind }) => kind === "research.answered")
      expect(sent).toMatchObject([{ to: cto, copy_to: null, body: { answers: [{ research: id, question: three[at]!.question, answer: at === 1 ? "The server makes it." : answer.answer }] } }])
    }
    expect(yield* owes("research")).toEqual([])
    expect(yield* tellAnswered).toBe(0)
  }))

  test("also when the last two end at the same time", Effect.gen(function*() {
    const ids = idsOf(yield* ask(three))
    yield* answers(ids[0]!)
    yield* Effect.all([answers(ids[1]!), answers(ids[2]!)], { concurrency: "unbounded" })
    expect((yield* answersSent).map(({ subject }) => subject).toSorted()).toEqual(ids.toSorted())
  }))

  test("and when the program of the last one died before it said so, the supervisor does", Effect.gen(function*() {
    const [first] = idsOf(yield* ask([three[0]!]))
    const records = yield* Records
    const { value } = yield* records.get("research", first!)
    const sections = value.sections.map((one) => one.heading === "Question" ? one : { ...one, text: "\n- src/zones.txt:3\n" })
    yield* records.write({ records: [{ kind: "research", id: first!, rev: 1, value: { ...value, header: { ...value.header, state: "answered" }, sections } }], message: "Answer", by: "a test" })
    expect(yield* answersSent).toEqual([])
    expect(yield* tellAnswered).toBe(1)
    expect(yield* tellAnswered).toBe(0)
    expect(yield* answersSent).toHaveLength(1)
  }))

  test("a store that was made again from the records tells nobody again", Effect.gen(function*() {
    const [first] = idsOf(yield* ask([three[0]!]))
    yield* answers(first!)
    yield* (yield* Store).transaction((tx) => tx.remove("outbox", {}))
    expect(yield* tellAnswered).toBe(0)
  }))
})

describe("the same question", () => {
  test("asked by another role never returns the first answer", Effect.gen(function*() {
    const web = Address.make("line-cto/web")
    const [first] = idsOf(yield* ask([three[0]!]))
    yield* answers(first!)
    const again = yield* ask([three[0]!], web)
    expect(again).toEqual([{ id: `${first}-2`, question: three[0]!.question }])
    const second = again[0].id
    expect(yield* owes("research")).toEqual([`researcher/${second}: ${second}`])
    yield* answers(second, { answer: "Another answer." })
    expect(yield* answersSent).toHaveLength(2)
    for (const [id, to, text] of [[first!, cto, answer.answer], [second, web, "Another answer."]] as const) {
      const sent = (yield* news(id)).filter(({ kind }) => kind === "research.answered")
      expect(sent).toMatchObject([{ to, copy_to: null, body: { answers: [{ research: id, answer: text }] } }])
    }
  }))

  test("even when still open gets a separate session, including a second opinion", Effect.gen(function*() {
    const ids = idsOf(yield* ask([three[0]!, three[0]!, { ...three[0]!, model: "other" }]))
    expect(ids).toEqual([ids[0], `${ids[0]}-2`, `${ids[0]}-3`])
    expect((yield* (yield* Records).get("research", ids[2]!)).value.header.model).toBe("other")
    expect((yield* owes("research")).toSorted()).toEqual(ids.map((id) => `researcher/${id}: ${id}`).toSorted())
  }))

  test("a call that is repeated with its id gives the same, and asks once", Effect.gen(function*() {
    const requestId = Uuid.make("00000000-0000-4000-8000-000000000001")
    const first = yield* ask(three, cto, { requestId })
    expect(yield* ask(three, cto, { requestId })).toEqual(first)
    // As after a cut between writing the records and keeping the call.
    const store = yield* Store
    yield* store.transaction((tx) => Effect.gen(function*() {
      yield* tx.remove("call", { request_id: requestId })
      yield* tx.remove("outbox", { kind: "research.asked" })
    }))
    expect(yield* ask(three, cto, { requestId })).toEqual(first)
    expect(yield* (yield* Records).list("research")).toHaveLength(3)
    expect(yield* store.rows("outbox", { kind: "research.asked" })).toHaveLength(3)
  }))
})

describe("a second opinion", () => {
  const roles = defaultProject.roles
  const row = roles["general-cto"]!
  const inProject = (name: string, rows: object, body: Effect.Effect<unknown, unknown, any>) =>
    it.effect(name, () =>
      body.pipe(Effect.provide(facturas({ project: { roles: rows as never } }))), 30_000)
  const other = { ...three[0]!, model: "other" }

  inProject("is refused when the project has only the model of who asks", { "general-cto": row, researcher: row }, Effect.gen(function*() {
    const refused = yield* Effect.flip(ask([three[1]!, other])) as unknown as Effect.Effect<{ readonly rule: string; readonly says: string }>
    expect(refused.rule).toBe("research-question")
    expect(refused.says).toContain(`no other model than yours, ${row.model}`)
    expect(yield* (yield* Records).list("research")).toEqual([])
    expect(yield* ask([three[1]!])).toHaveLength(1)
  }))

  it("is of the researcher when its model is another one, then of the reviewer, then of any", () => {
    const of = (rows: Readonly<Record<string, string>>, asker: Address = cto) =>
      secondOpinion({ ...defaultProject, roles: Object.fromEntries(Object.entries(rows).map(([role, model]) => [role, { ...row, model }])) } as never, asker)?.model
    expect(of({ "general-cto": "a", researcher: "b", reviewer: "c" })).toBe("b")
    expect(of({ "general-cto": "a", researcher: "a", reviewer: "c" })).toBe("c")
    expect(of({ "general-cto": "a", researcher: "a", reviewer: "a", writer: "d" })).toBe("d")
    expect(of({ "general-cto": "a", researcher: "a" })).toBeUndefined()
    // The one of its line
    expect(of({ "line-cto": "a", "line-cto/web": "b", researcher: "b", reviewer: "c" }, Address.make("line-cto/web"))).toBe("c")
    expect(of({ architect: "a", researcher: "a", reviewer: "c" }, Address.make("architect/2026-12-23-dates"))).toBe("c")
  })
})

describe("the duty", () => {
  test("says the question with the message that was sent, and another one if that was lost", Effect.gen(function*() {
    const [first] = idsOf(yield* ask([three[0]!]))
    const store = yield* Store
    const [duty] = yield* owedOf("research")
    const message = yield* owed((duties) => duties.message(duty!))
    expect(yield* store.row("outbox", { message: message.id! })).toMatchObject({ kind: "research.asked", address: `researcher/${first}` })
    expect(message.body).toEqual(three[0])
  }))
})

describe("a long answer", () => {
  test("goes cut in the message, that says where all of it is", Effect.gen(function*() {
    const ids = idsOf(yield* ask(three))
    const long = Array.from({ length: 590 }, () => "internationalization").join(" ")
    for (const id of ids) yield* answers(id, { answer: long })
    const { body } = (yield* Effect.forEach(ids, news)).flat().find(({ kind }) => kind === "research.answered")!
    expect(body.answers).toHaveLength(1)
    expect(JSON.stringify(body).length).toBeLessThan(longestBody)
    expect(body.answers[0].answer).toContain(`All of it is in the record research/${body.answers[0].research}.md`)
    expect(under((yield* (yield* Records).get("research", ids[0]!)).value, "Answer")).toBe(long)
  }))
})

describe("an answer", () => {
  test("keeps the whole text once, even on retry and with its own headings", Effect.gen(function*() {
    const [id] = idsOf(yield* ask([three[0]!]))
    const given = { answer: "  One.  \n\n## Question\nTwo.\n## Answer\n# Three\n\n" }
    const first = yield* answers(id!, given, { requestId: uuid(1) })
    expect(first).toEqual({ id, to: cto })
    expect(yield* answers(id!, given, { requestId: uuid(1) })).toEqual(first)
    expect(yield* answers(id!, given)).toEqual(first)
    expect(yield* refusal(answers(id!, { answer: given.answer.trimEnd() }))).toBe("already-answered")
    const { text, value } = yield* (yield* Records).get("research", id!)
    expect(value.header.rev).toBe(2)
    expect(text.endsWith(`## Answer\n${given.answer}\n`)).toBe(true)
    expect(yield* answersSent).toHaveLength(1)
    expect((yield* news(id!)).at(-1)?.body.answers).toEqual([{ research: id, question: three[0]!.question, answer: given.answer }])
  }))

  test("refuses a key in a quoted link, a sentence or beyond the message limit", Effect.gen(function*() {
    const [id] = idsOf(yield* ask([three[0]!]))
    for (const text of ["https://example.com?api_key=a1b2c3d4e5f6", "password: hunter2hunter2", "x".repeat(longestBody) + "\npassword: hunter2hunter2"]) {
      expect(yield* refusal(answers(id!, { answer: text }))).toBe("no-key")
    }
    expect(yield* answersSent).toEqual([])
    expect((yield* (yield* Records).get("research", id!)).value.header).toMatchObject({ state: "asked", rev: 1 })
  }))
})

describe("what is refused", () => {
  const key = `sk-ant-api03-${"a".repeat(40)}`
  test("ask: no-questions, research-question, no-key", Effect.gen(function*() {
    expect(yield* refusal(ask([]))).toBe("no-questions")
    expect(yield* refusal(ask([question("¿?")]))).toBe("research-question")
    expect(yield* refusal(ask([question(`Where is ${key}?`)]))).toBe("no-key")
    expect(yield* refusal(ask([question("Where?", { known: `the key is ${key}` })]))).toBe("no-key")
    expect(yield* (yield* Records).list("research")).toEqual([])
  }))

  test("nothing for a question that says only what is known", Effect.gen(function*() {
    expect(yield* ask([{ question: "Where?", known: "nothing" }])).toMatchObject([{ question: "Where?" }])
  }))

  test("answer: not-your-question, already-answered, no-key", Effect.gen(function*() {
    const [first, second] = idsOf(yield* ask(three))
    expect(yield* refusal(one(researcherOf(first!), research, "answer", { ...answer, id: second }))).toBe("not-your-question")
    expect(yield* refusal(one(cto, research, "answer", { ...answer, id: first }))).toBe("not-yours")
    expect(yield* refusal(answers("2026-12-23-unknown" as DatedId))).toBe("not-your-question")
    expect(yield* answersSent).toEqual([])
    expect(yield* owes("research")).toHaveLength(3)
    expect(yield* refusal(answers(first!, { answer: `curl -H ${key}` }))).toBe("no-key")
    yield* one(researcherOf(first!), research, "answer", { id: first!, answer: answer.answer })
    expect(yield* refusal(answers(first!, { answer: "Another thing." }))).toBe("already-answered")
  }))
})

describe("a 2.0.3 project", () => {
  const first = "2026-12-23-first"
  const second = "2026-12-23-second"
  const old = (id: string, state: "asked" | "answered") => {
    const path = `research/${id}.md`
    const file = researchFile(id, "Where?", { state, asked_by: cto, group: uuid(900) })[path]!
    return { [path]: file + `## Answer\n${state === "asked" ? "" : "Here."}\n## Sources\n\n## Against\n` }
  }
  const sent = Effect.gen(function*() {
    const records = yield* Records
    const store = yield* Store
    for (const id of [first, second]) {
      const message = askedMessage(yield* records.get("research", id))
      yield* store.transaction((tx) => tx.send({ ...message, body: { ...message.body, decides: "where", enough: "a line" } }))
    }
  })

  it.effect("keeps the open duty and recovers the other answer without waiting for it", () => Effect.gen(function*() {
    yield* sent
    expect((yield* news(second))[0]?.body).toMatchObject({ decides: "where", enough: "a line" })
    expect(yield* owes("research")).toEqual([`researcher/${second}: ${second}`])
    expect(yield* tellAnswered).toBe(1)
    expect(yield* answersSent).toMatchObject([{ subject: first, address: cto }])
    yield* answers(second as DatedId)
    expect(yield* owes("research")).toEqual([])
    expect(yield* answersSent).toHaveLength(2)
    expect(yield* tellAnswered).toBe(0)
    expect((yield* (yield* Records).get("research", second)).value.header).toMatchObject({ group: uuid(900), state: "answered", decides: "whether the date is made on the server" })
  }).pipe(Effect.provide(facturas({ records: { ...old(first, "answered"), ...old(second, "asked") } }))))

  it.effect("does not send either answer again when a group message is in flight", () => Effect.gen(function*() {
    yield* sent
    const id = uuidV5(Uuid.make("2f0c9a5e-7d41-5b86-9c3a-6b1e4d7f8a02"), uuid(900))
    const entry = (research: string) => ({ research: research as DatedId, question: "Where?", answer: "Here." })
    yield* (yield* Store).transaction((tx) => tx.send({
      kind: "research.answered", id, from: "supervisor", to: cto, subject: first, body: { answers: [entry(first), entry(second)] }
    }))
    expect(yield* tellAnswered).toBe(0)
    expect(yield* answersSent).toHaveLength(1)
    expect((yield* news(first)).at(-1)?.body.answers).toEqual([entry(first), entry(second)])
  }).pipe(Effect.provide(facturas({ records: { ...old(first, "answered"), ...old(second, "answered") } }))))
})
