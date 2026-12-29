import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import answer from "../../programs/answer.ts"
import architecture from "../../programs/architecture.ts"
import askOwner from "../../programs/ask-owner.ts"
import inbox from "../../programs/inbox.ts"
import { act, actOnce, desk, refusal as refused } from "../../programs/owner-side/fixtures/desk.ts"
import pending from "../duties/pending.ts"
import { architectureFile, facturas, itemFile, requestFile, uuid } from "../guidance/fixtures/facturas.ts"
import type { DatedId } from "../schema/ids.ts"
import { Admission } from "../services/admission.ts"
import { Records } from "../services/records.ts"
import { refusal } from "../stages/fixtures/team.ts"
import { asked, cto, drops, header, infra, passes, pointText, puts, stageText, targetText, web } from "./fixtures/method.ts"
import { one, owedOf, submits } from "./fixtures/programs.ts"
import { architectOf } from "./messages.ts"

const text = "## Delivery\nKeep the PDF.\n\n## Options\n```\n## Proposed\n```"
const words = "Sí, así.\nGuardá el PDF tal cual."
const files = (risk: "High" | "Medium") => ({
  ...requestFile("2026-12-20-dates", "Dates", { risk }),
  ...itemFile("WEB-014", "Dates", { request: "2026-12-20-dates" })
})
const proposal = Effect.fnUntraced(function*(kind: "target" | "change") {
  yield* setClock()
  const id = yield* asked("dates", cto, { kind, items: ["WEB-014"] })
  yield* puts(id, "pdf", pointText([], {}, "Keep this copy."))
  yield* passes(id, { text, points: ["pdf"] })
  return id
})
const approve = Effect.fnUntraced(function*(slug: DatedId, option = "A") {
  const { id: decision } = yield* one(cto, askOwner, "only", { architecture: slug })
  const given = { decision, option, words }
  expect(yield* refused(answer, "only", given)).toBe("never-shown")
  const entry = yield* actOnce(inbox, "only", {})
  expect(entry["text"]).toContain(text)
  expect(entry["text"]).toContain("Keep this copy.")
  yield* actOnce(inbox, "only", { shown: entry["mark"] })
  yield* actOnce(answer, "only", given)
  return decision as DatedId
})

describe("who can close an architecture", () => {
  it.effect("dropping one takes back its question to the owner, also when it was dropped before", () =>
    Effect.gen(function*() {
      const slug = yield* proposal("change")
      const { id: decision } = yield* one(cto, askOwner, "only", { architecture: slug })
      expect((yield* actOnce(inbox, "only", {}))["text"]).toContain(text)
      yield* drops(slug, cto)
      expect(yield* header("decision", decision as DatedId)).toMatchObject({ state: "withdrawn", answer: null })
      expect((yield* act(inbox, "only", {})).filter((one) => String(one["mark"]).startsWith("decision/"))).toEqual([])
      // One that an earlier program dropped still has the question
      const records = yield* Records
      const { value } = yield* records.get("decision", decision as DatedId)
      yield* records.write({ records: [{ kind: "decision", id: decision as DatedId, rev: value.header.rev, value: { ...value, header: { ...value.header, state: "asked" } } }], removes: [], message: "As it was left", by: cto })
      yield* drops(slug, cto)
      expect(yield* header("decision", decision as DatedId)).toMatchObject({ state: "withdrawn" })
    }).pipe(Effect.provide(desk(files("High")))))

  for (const kind of ["target", "change"] as const) {
    const room = desk(files(kind === "target" ? "Medium" : "High"))
    it.effect(`only the owner's answer closes a ${kind} requiring approval`, () =>
      Effect.gen(function*() {
        const slug = yield* proposal(kind)
        expect(yield* refusal(one(cto, architecture, "decide", { slug, why: words }))).toBe("waits-for-owner")
        const decision = yield* approve(slug)
        expect(yield* refusal(one(web, architecture, "decide", { slug, decision }))).toBe("not-the-decider")
        yield* one(cto, architecture, "decide", { slug, decision, why: "Different words" })
        expect(yield* header("architecture", slug)).toMatchObject({ state: "decided", closed: { by: "owner", at: expect.any(String), words, decision } })
      }).pipe(Effect.provide(room)))

    it.effect(`a change to the ${kind} or its point invalidates the answer`, () =>
      Effect.gen(function*() {
        const slug = yield* proposal(kind)
        const decision = yield* approve(slug)
        if (kind === "target") yield* puts(slug, "pdf", pointText([], {}, "Discard this copy."), 1)
        else yield* passes(slug, { text: "Discard the PDF." })
        expect(yield* refusal(one(cto, architecture, "decide", { slug, decision }))).toBe("text-changed")
        expect((yield* header("architecture", slug)).state).toBe("proposed")
      }).pipe(Effect.provide(room)))
  }

  it.effect("a refusal cannot be used as approval", () =>
    Effect.gen(function*() {
      const slug = yield* proposal("change")
      const decision = yield* approve(slug, "B")
      expect(yield* refusal(one(cto, architecture, "decide", { slug, decision }))).toBe("waits-for-owner")
    }).pipe(Effect.provide(desk(files("High")))))

  it.effect("only the asking CTO closes a Medium change", () =>
    Effect.gen(function*() {
      const slug = yield* proposal("change")
      const why = "One signed copy is enough."
      for (const by of [web, infra]) expect(yield* refusal(one(by, architecture, "decide", { slug, why }))).toBe("not-the-decider")
      yield* one(cto, architecture, "decide", { slug, why })
      expect(yield* header("architecture", slug)).toMatchObject({ state: "decided", closed: { by: cto, words: why, at: expect.any(String) } })
      expect(yield* pending.owes).toEqual([])
    }).pipe(Effect.provide(desk(files("Medium")))))
})

it.effect("ask, submit and drop keep the role, secrets and one pending per handoff", () =>
  Effect.gen(function*() {
    yield* setClock()
    const key = `sk-ant-api03-${"a".repeat(40)}`
    expect(yield* refusal(asked("dates", web, { problem: key }))).toBe("no-key")
    const ask = () => one(web, architecture, "ask", { slug: "dates", problem: "Dates" }, { requestId: uuid(1) })
    const { id } = yield* ask()
    expect(yield* ask()).toMatchObject({ id })
    expect(yield* pending.owes).toMatchObject([{ address: architectOf(id) }])
    expect(yield* refusal(submits(architectOf("2026-12-23-other" as DatedId), id))).toBe("not-your-architecture")
    expect(yield* refusal(passes(id, { text: key }))).toBe("no-key")
    for (let n = 0; n < 2; n++) yield* submits(architectOf(id), id, { text }, { requestId: uuid(2) })
    expect(yield* pending.owes).toMatchObject([{ address: web }])
    expect((yield* (yield* Records).list("pending"))).toHaveLength(2)
    for (const word of ["decide", "drop"]) expect(yield* refusal(one(web, architecture, word, { slug: id, why: key }))).toBe("no-key")
    expect(yield* refusal(drops(id, cto))).toBe("no-such-architecture")
    yield* drops(id)
    expect(yield* pending.owes).toEqual([])
  }).pipe(Effect.provide(desk())))

it.effect("the first duty sweep recovers 2.0.3 drafts and proposals once, without reviving readers", () =>
  Effect.gen(function*() {
    yield* setClock()
    const records = yield* Records
    for (let n = 0; n < 2; n++) {
      const work = yield* owedOf("pending")
      expect(work.map(({ address }) => address).sort()).toEqual(["architect/2026-12-20-drafting", infra])
      expect((yield* records.list("pending")).map(({ value }) => value.header.about).sort()).toEqual(["architecture/2026-12-20-drafting", "architecture/2026-12-20-proposed"])
    }
    const all = yield* records.list("architecture")
    expect(all).toHaveLength(4)
    for (const { text, value } of all) {
      expect(value.header.fresh_read).toBe(uuid(1))
      for (const part of ["old-inventory", "### Round 1, failed", "to-confirm", "old-verdict"]) expect(text).toContain(part)
    }
  }).pipe(Effect.provide(Layer.mock(Admission)({ roomForChange: Effect.succeed(true) })), Effect.provide(facturas({ records: Object.assign({}, ...["drafting", "proposed", "decided", "superseded"].map((state) =>
    architectureFile(`2026-12-20-${state}`, { state, decided_by: infra, fresh_read: uuid(1), inventory: ["old-inventory"], verdicts: ["old-verdict"] },
      "# Dates\n\n## Fresh read\n### Round 1, failed\n\nto-confirm\n"))) }))))

it.effect("only the approved file becomes the target, and only infrastructure moves the stages", () =>
  Effect.gen(function*() {
    const slug = yield* proposal("target")
    yield* passes(slug, { text, target: targetText() })
    const decision = yield* approve(slug)
    yield* one(cto, architecture, "decide", { slug, decision })
    expect(yield* header("architecture-target")).toMatchObject({ from: slug, rev: 1 })
    const next = yield* asked("again", cto, { kind: "target" })
    expect(yield* refusal(passes(next, { target: targetText() }))).toBe("other-rev")
    for (const [n, stage] of [[1, "1-launch"], [2, "2-growth"]] as const) {
      const id = yield* asked("stage", web, { kind: "stage", stage })
      yield* passes(id, { stage: stageText(n) })
      expect((yield* pending.owes).map(({ address }) => address).sort()).toEqual([architectOf(next), infra, web])
      expect(yield* refusal(one(web, architecture, "decide", { slug: id, why: "I asked." }))).toBe("not-the-decider")
      yield* one(infra, architecture, "decide", { slug: id, why: "Ready." })
    }
    const replacement = yield* asked("replacement", infra, { kind: "stage", stage: "1-launch" })
    expect(yield* refusal(passes(replacement, { stage: stageText(1) }))).toBe("other-rev")
    expect((yield* header("architecture-target")).stage).toBe("1-launch")
    expect(yield* refusal(one(infra, architecture, "move", { n: "2", evidence: [] }))).toBe("empty-field")
    yield* one(infra, architecture, "move", { n: "2", evidence: ["The copy runs"] })
    expect((yield* header("architecture-target")).stage).toBe("2-growth")
  }).pipe(Effect.provide(desk(files("Medium")))))
