import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { pass } from "../../../test/support/clock.ts"
import { defaultProject } from "../../../test/support/world.ts"
import { Dsh } from "../../dsh/roles/dsh.ts"
import { Programs } from "../../dsh/roles/programs.ts"
import { openNext } from "../../dsh/supervisor/fibers/items.ts"
import architecture from "../../programs/architecture.ts"
import flag from "../../programs/flag.ts"
import open from "../../programs/open.ts"
import record from "../../programs/record.ts"
import request from "../../programs/request.ts"
import { statusLines } from "../owner/index.ts"
import { printYaml } from "../schema/codec.ts"
import { Address } from "../schema/address.ts"
import { ItemId, Time, Uuid } from "../schema/ids.ts"
import { backlogRecord } from "../schema/records/backlog.ts"
import type { BacklogItem } from "../schema/records/backlog.ts"
import { printRecord } from "../schema/records/index.ts"
import { Admission } from "../services/admission.ts"
import { Platform } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { itemFile, layerTeam, openChange, refusal } from "../stages/fixtures/team.ts"
import type { Asked } from "../stages/fixtures/team.ts"
import { asked, cto, decided, decides, drops, header, inGit, infra, ownerSaid, passes, stageText, target, web, writes } from "./fixtures/method.ts"
import { one } from "./fixtures/programs.ts"
import { finishMove } from "./move.ts"

// What stops an architecture, and what one that was decided stops, in a real repository.

const items = {
  "milestones.yaml": printYaml({
    format: "2.0",
    rev: 1,
    milestones: [{ id: "m1", title: "Se factura", state: "open", done_when: ["Sale una"], evidence: null, lesson: null }]
  }),
  ...Object.assign({}, ...[1, 2, 3, 4].map((n) => itemFile({ id: `WEB-00${n}`, milestone: "m1", touches: [`src/part-${n}.txt`] })))
}
const test = (name: string, body: Effect.Effect<unknown, unknown, any>) =>
  it.effect(name, () =>
    (body as Effect.Effect<unknown>).pipe(
      Effect.provide(Layer.mergeAll(Layer.mock(Admission)({ roomForChange: Effect.succeed(true) }), Layer.mock(Platform)({ system: "macos", home: "", mstackHome: "", timeZone: Effect.succeed("UTC") }))),
      Effect.provide(layerTeam({ realRecords: true, world: { project: { ...defaultProject, lines: ["web", "api"] }, records: { ...ownerSaid, ...items } } }) as any)
    ) as Effect.Effect<unknown>, 90_000)

const refusedWith = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.flip(run), (refused) => refused as unknown as { readonly rule: string; readonly says: string; readonly satisfy: string })
const moves = (n: number, given: Readonly<Record<string, unknown>> = {}, by: Address = infra, more: Asked = {}) =>
  Effect.andThen(pass("1 minute"), one(by, architecture, "move", { n: String(n), evidence: ["The copy runs, in the commit 1a2b3c4"], ...given }, more))

const setState = (id: string, state: "done" | "dropped" | "open") =>
  Effect.gen(function*() {
    const records = yield* Records
    const { value } = yield* records.get("backlog", ItemId.make(id))
    yield* records.write({ records: [{ kind: "backlog", id, rev: value.header.rev, value: { ...value, header: { ...value.header, state } } }], message: `${id} is ${state}`, by: "general-cto" })
  })
/** A target and its first stage. */
const inStage = Effect.fnUntraced(function*(stage: string = stageText(1), handed: Readonly<Record<string, unknown>> = {}) {
  const first = yield* target()
  yield* decided("first-stage", infra, { kind: "stage", stage: "1-launch" }, { stage, ...handed })
  return first
})
const nextStage = (given: Readonly<Record<string, unknown>> = {}, text = stageText(2)) => decided("second-stage", infra, { kind: "stage", stage: "2-growth", ...given }, { stage: text })

test("takes a request without starting either implementation until the probe has evidence", Effect.gen(function*() {
  const id = "2026-12-20-grande"
  const manual = ItemId.make("WEB-001")
  const automatic = ItemId.make("WEB-002")
  const probe = ItemId.make("WEB-003")
  const outstanding = `${probe}: measure how many notices can be sent each second`
  const records = yield* Records
  const store = yield* Store
  const writeItem = (item: ItemId, patch: Partial<BacklogItem>) => Effect.gen(function*() {
    const { value } = yield* records.get("backlog", item)
    const text = yield* Effect.fromResult(printRecord(backlogRecord, { ...value, header: { ...value.header, ...patch } }))
    yield* one(cto, record, "put", { kind: "backlog", id: item, rev: value.header.rev, record: text })
  })
  const sweep = openNext(new Map()).pipe(Effect.provide(Layer.mergeAll(
    Layer.succeed(Programs, { load: () => Effect.succeed(open) }),
    Layer.mock(Dsh)({ logger: { error: (text: string) => { throw new Error(text) } } } as never)
  )))
  yield* writeItem(manual, { state: "blocked", blocked_by: outstanding, opens: "cto" })
  yield* writeItem(automatic, { state: "blocked", blocked_by: outstanding, opens: "itself" })
  yield* one(cto, request, "take", { id, items: [manual, automatic, probe] })
  expect(yield* refusedWith(openChange("manual-notices", { item: manual }))).toMatchObject({ rule: "item-not-ready", says: expect.stringContaining(outstanding) })
  yield* sweep
  expect(yield* store.rows("change")).toEqual([])
  expect(yield* openChange("measure-notices", { item: probe })).toMatchObject({ change: "measure-notices" })

  const evidence = "The synthetic trial measured 14 notices per second, above the threshold of 10."
  yield* one(cto, record, "log", { subject: probe, decision: "Proceed with the measured implementation.", why: "The probe passed.", evidence })
  expect((yield* records.decisionLog).find(({ subject }) => subject === probe)).toMatchObject({ evidence })
  yield* writeItem(manual, { state: "open", blocked_by: null })
  yield* writeItem(automatic, { state: "open", blocked_by: null })
  expect(yield* openChange("manual-notices", { item: manual })).toMatchObject({ change: "manual-notices" })
  yield* sweep
  const opened = yield* store.row("change", { item: automatic })
  expect(opened).toMatchObject({ item: automatic, state: "open" })
  expect(yield* inGit("change", opened!.name)).toContain("by: supervisor")
}))

describe("`architecture move`", () => {
  test("is refused with no target, before the first stage, and to one that is not the next", Effect.gen(function*() {
    expect(yield* refusal(moves(1))).toBe("no-target")
    yield* target()
    expect(yield* refusal(moves(1))).toBe("not-the-next")
    yield* decided("first-stage", infra, { kind: "stage", stage: "1-launch" }, { stage: stageText(1) })
    expect(yield* refusedWith(moves(3))).toMatchObject({ rule: "not-the-next", satisfy: "The next one is `2-growth`" })
    expect(yield* refusal(moves(9))).toBe("not-the-next")
    expect(yield* refusedWith(moves(2))).toMatchObject({ rule: "no-such-stage", says: "nobody wrote `2-growth` yet" })
    expect(yield* refusal(moves(2, {}, web))).not.toMatchObject({ did: expect.anything() })
  }))

  test("waits for another architecture of that stage to be decided", Effect.gen(function*() {
    yield* inStage()
    yield* nextStage()
    const again = yield* asked("again", infra, { kind: "stage", stage: "2-growth" })
    expect(yield* refusal(moves(2))).toBe("stage-being-written")
    yield* passes(again, { stage: stageText(2, { rev: 1 }) })
    expect(yield* refusedWith(moves(2))).toMatchObject({ rule: "stage-being-written", says: expect.stringContaining(`\`${again}\`, that is \`proposed\``) })
    yield* decides(again, infra)
    expect(yield* moves(2)).toEqual({ stage: "2-growth", left: "1-launch" })
  }))

  test("or dropped", Effect.gen(function*() {
    yield* inStage()
    yield* nextStage()
    const again = yield* asked("again", infra, { kind: "stage", stage: "2-growth" })
    expect(yield* refusal(moves(2))).toBe("stage-being-written")
    yield* drops(again, infra)
    expect(yield* moves(2)).toMatchObject({ stage: "2-growth" })
  }))

  test("does not start before its transition is done", Effect.gen(function*() {
    yield* inStage()
    const second = yield* asked("second-stage", infra, { kind: "stage", stage: "2-growth", items: ["WEB-003", "WEB-004"] })
    yield* passes(second, { stage: stageText(2) })
    yield* decides(second, infra)
    expect(yield* refusedWith(moves(2))).toMatchObject({ rule: "transition", says: "the transition to `2-growth` is not finished: WEB-003 is `open`, WEB-004 is `open`" })
    yield* setState("WEB-003", "done")
    yield* setState("WEB-004", "dropped")
    expect(yield* moves(2)).toMatchObject({ stage: "2-growth" })
  }))

  test("asks for its evidence, with the triggers of the stage that starts", Effect.gen(function*() {
    yield* inStage()
    yield* nextStage({}, stageText(2, { triggers: [{ ...writes, id: "reads" }] }))
    expect(yield* refusal(moves(2, { evidence: [] }))).toBe("empty-field")
    expect(yield* refusal(moves(2, { evidence: ["The copy runs", " "] }))).toBe("empty-field")
    // Nothing that was refused left something to finish
    expect(yield* (yield* Store).rows("intent", { kind: "infrastructure" })).toEqual([])

    expect(yield* moves(2)).toMatchObject({ stage: "2-growth" })
    expect(yield* header("architecture-target")).toMatchObject({ stage: "2-growth" })
    expect(yield* header("architecture-stage", "1-launch")).toMatchObject({ state: "past" })
    expect(yield* header("architecture-stage", "2-growth")).toMatchObject({ state: "current" })
    expect((yield* (yield* Records).decisionLog).at(-1)).toMatchObject({ actor: "infrastructure-cto", subject: "2-growth", evidence: "The copy runs, in the commit 1a2b3c4" })
    expect(yield* (yield* Records).check()).toEqual([])
    expect((yield* statusLines()).filter(({ about }) => about === "stage" || about === "trigger")).toMatchObject([
      { about: "stage", subject: "2-growth", state: "current", value: "Ten firms, with a copy" },
      { about: "trigger", subject: "2-growth/reads", state: "nothing yet" }
    ])
  }))

  test("is done once when it is called again, and what was cut is finished", Effect.gen(function*() {
    yield* inStage()
    yield* nextStage()
    const store = yield* Store
    const event = Uuid.make("7f1b0c9e-0000-4000-8000-000000000002")
    yield* store.transaction((tx) => tx.insert("infra_event", { id: event, kind: "trigger.near", subject: "1-launch/writes", facts: {}, at: tx.at, answered_at: null, did: null }))
    yield* moves(2)
    expect(yield* store.row("infra_event", { id: event })).toMatchObject({ did: "The project moved to `2-growth`" })
    const { rev } = yield* header("architecture-target")
    // The same call, that kept no answer
    expect(yield* moves(2)).toEqual({ stage: "2-growth", left: "1-launch" })
    expect(yield* header("architecture-target")).toMatchObject({ rev })

    // Cut after the records, before the store
    yield* store.transaction((tx) => tx.update("infra_event", { id: event }, { answered_at: null, did: null }))
    const cut = yield* store.transaction((tx) => tx.intend({ kind: "infrastructure", subject: "2-growth", data: { left: "1-launch" } }))
    yield* finishMove((yield* store.row("intent", { id: cut }))!)
    expect(yield* store.row("infra_event", { id: event })).toMatchObject({ did: "The project moved to `2-growth`" })
    expect(yield* store.rows("intent", { done_at: null })).toEqual([])
    // Cut before them: it did not move, and there is nothing to finish
    yield* store.transaction((tx) => tx.update("infra_event", { id: event }, { answered_at: null, did: null }))
    const early = yield* store.transaction((tx) => tx.intend({ kind: "infrastructure", subject: "3-country", data: { left: "2-growth" } }))
    yield* finishMove((yield* store.row("intent", { id: early }))!)
    expect(yield* store.row("infra_event", { id: event })).toMatchObject({ answered_at: null })
    expect(yield* store.rows("intent", { done_at: null })).toEqual([])
  }))
})

describe("what somebody else writes between the read and the write", () => {
  /** `other` is done once, right before `run` writes. */
  const between = (run: Effect.Effect<any, any, any>, other: Effect.Effect<any, any, any>) =>
    Effect.gen(function*() {
      const records = yield* Records
      let wasDone = false
      const write: typeof records.write = (order) =>
        Effect.suspend(() => {
          if (wasDone) return records.write(order)
          wasDone = true
          return Effect.andThen(Effect.orDie(Effect.provideService(other, Records, records)) as Effect.Effect<unknown>, records.write(order))
        })
      return yield* Effect.provideService(run, Records, { ...records, write })
    })

  test("stops a move to a stage that somebody begins to write again", Effect.gen(function*() {
    yield* inStage()
    yield* nextStage()
    const again = asked("again", infra, { kind: "stage", stage: "2-growth" })
    expect(yield* refusal(between(moves(2), again))).toBe("stage-being-written")
    expect(yield* header("architecture-target")).toMatchObject({ stage: "1-launch" })
    // It had begun, and there is nothing to finish
    expect(yield* (yield* Store).rows("intent", { kind: "infrastructure", done_at: null })).toEqual([])
  }))

  test("stops a move whose transition has an item again", Effect.gen(function*() {
    yield* inStage()
    yield* nextStage({ items: ["WEB-004"] })
    yield* setState("WEB-004", "done")
    expect(yield* refusal(between(moves(2), setState("WEB-004", "open")))).toBe("transition")
  }))

})

describe("an event of production", () => {
  const id = Uuid.make("7f1b0c9e-0000-4000-8000-000000000003")
  const near = Effect.gen(function*() {
    yield* inStage()
    yield* (yield* Store).transaction((tx) => tx.insert("infra_event", { id, kind: "trigger.near", subject: "1-launch/writes", facts: {}, at: Time.make(tx.at), answered_at: null, did: null }))
  })
  const settles = (by: Address, found = "It was one night of a trial") => Effect.andThen(pass("1 minute"), one(by, flag, "settle", { id, found }))

  test("is not answered by asking for the next stage: who asked says it in its record", Effect.gen(function*() {
    yield* near
    yield* asked("second-stage", infra, { kind: "stage", stage: "2-growth" })
    expect(yield* Effect.flatMap(Store, (store) => store.row("infra_event", { id }))).toMatchObject({ answered_at: null })
  }))

  test("or closed by who answers for it, with why, that stays in the records", Effect.gen(function*() {
    yield* near
    for (const other of [web, cto]) expect(yield* refusal(settles(other))).toBe("not-your-line")
    expect(yield* settles(infra)).toEqual({ id, state: "settled" })
    expect(yield* (yield* Store).row("infra_event", { id })).toMatchObject({ did: "It was one night of a trial" })
    expect((yield* (yield* Records).decisionLog).at(-1)).toMatchObject({ actor: "infrastructure-cto", subject: "1-launch/writes", why: "It was one night of a trial", evidence: `event ${id}` })
    expect(yield* refusal(settles(infra))).toBe("no-such-flag")
  }))
})
