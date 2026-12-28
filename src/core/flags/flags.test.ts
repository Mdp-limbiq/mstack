import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { pass } from "../../../test/support/clock.ts"
import { startingRecords } from "../../../test/support/world.ts"
import flag from "../../programs/flag.ts"
import { one, owed, owedOf } from "../architectures/fixtures/programs.ts"
import { raiseFlag } from "../duties/state/raise-flag.ts"
import { Address } from "../schema/address.ts"
import { BatchId, ChangeName, Commit, Time, Uuid } from "../schema/ids.ts"
import { longestBody } from "../schema/messages.ts"
import { Admission } from "../services/admission.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { Computer, cto, itemFile, layerTeam, openChange, refusal } from "../stages/fixtures/team.ts"
import type { Asked } from "../stages/fixtures/team.ts"

const web = Address.make("line-cto/web")
const api = Address.make("line-cto/api")
/** Whether another change fits in the computer. */
let room = true
const world = Layer.merge(
  layerTeam({ records: { files: { ...startingRecords({ lines: ["web", "api"] }), ...itemFile() } } }),
  Layer.mock(Admission)({ roomForChange: Effect.sync(() => room) })
)
const test = (name: string, body: Effect.Effect<unknown, unknown, any>) =>
  it.effect(name, () => {
    room = true
    return (body as Effect.Effect<unknown>).pipe(Effect.provide(world as any)) as Effect.Effect<unknown>
  }, 30_000)

const raise = Effect.fnUntraced(function*(subject: string, text = "The tool ran three times with the same input.\n\nLook at it.") {
  const store = yield* Store
  yield* pass("1 minute")
  yield* raiseFlag(store, { facts: [subject, text], subject, text })
  return (yield* store.row("flag", { subject, state: "open" }))!
})
const settles = (id: string, by = cto, found = "The writer had a wrong path. It has the right one", asked: Asked = {}) =>
  Effect.andThen(pass("1 minute"), one(by, flag, "settle", { id, found }, asked))
const log = Effect.flatMap(Records, (records) => records.decisionLog)

describe("a flag", () => {
  test("is owed by the CTO of its line until it says what it found, and that stays in the decision log", Effect.gen(function*() {
    const { at, id } = yield* raise("WEB-001")
    const [duty] = yield* owedOf("flag")
    expect(duty).toMatchObject({ address: web, subject: "WEB-001", since: at })
    expect(yield* owed((duties) => duties.message(duty!))).toMatchObject({ kind: "flag", to: web, body: { flag: id, text: expect.stringContaining("three times") } })

    expect(yield* settles(id, web)).toEqual({ id, state: "settled" })
    expect(yield* (yield* Store).row("flag", { id })).toMatchObject({ state: "settled", settled_by: web })
    expect(yield* log).toMatchObject([{ actor: web, subject: "WEB-001", decision: "Settled the flag: The tool ran three times with the same input.", why: "The writer had a wrong path. It has the right one", evidence: `flag ${id}` }])
    expect(yield* owedOf("flag")).toEqual([])
  }))

  test("of the project is of the general CTO, that can settle the ones of the lines too", Effect.gen(function*() {
    const ofAll = yield* raise("disk")
    expect((yield* owedOf("flag"))[0]).toMatchObject({ address: cto })
    expect(yield* refusal(settles(ofAll.id, web))).toBe("not-your-line")
    expect(yield* settles((yield* raise("WEB-001")).id)).toMatchObject({ state: "settled" })
  }))

  test("a call that is repeated, and one that was cut after the log, write it once", Effect.gen(function*() {
    const { id } = yield* raise("disk")
    const asked = { requestId: Uuid.make("00000000-0000-4000-8000-000000000001") }
    const first = yield* settles(id, cto, "It was cleaned", asked)
    expect(yield* settles(id, cto, "It was cleaned", asked)).toEqual(first)
    yield* (yield* Store).transaction((tx) => tx.update("flag", { id }, { state: "open", settled_by: null }))
    yield* settles(id, cto, "It was cleaned")
    expect(yield* log).toHaveLength(1)
  }))

  test("with a long text goes in one message, that says where the rest is", Effect.gen(function*() {
    yield* raise("disk", "A long line of a log.\n".repeat(900))
    const [duty] = yield* owedOf("flag")
    const { body } = yield* owed((duties) => duties.message(duty!))
    expect(JSON.stringify(body).length).toBeLessThan(longestBody)
  }))
})

describe("what is refused", () => {
  test("no-such-flag, not-your-line, empty-text, no-key", Effect.gen(function*() {
    expect(yield* refusal(settles("00000000-0000-4000-8000-000000000009"))).toBe("no-such-flag")
    const { id } = yield* raise("WEB-001")
    expect(yield* refusal(settles(id, api))).toBe("not-your-line")
    expect(yield* refusal(settles(id, web, " "))).toBe("empty-text")
    expect(yield* refusal(settles(id, web, `The key sk-ant-api03-${"a".repeat(40)}`))).toBe("no-key")
    yield* settles(id, web)
    expect(yield* refusal(settles(id, web))).toBe("no-such-flag")
    expect(yield* log).toHaveLength(1)
  }))

  test("still-true: an item that is prepared and does not open", Effect.gen(function*() {
    const { id } = yield* raise("WEB-001")
    const records = yield* Records
    const { value } = yield* records.get("backlog", "WEB-001")
    const { project } = yield* Computer
    const head = Commit.make((yield* (yield* Computer).git("rev-parse", "HEAD")).trim())
    expect(project).not.toBe("")
    yield* records.write({ records: [{ kind: "backlog", id: "WEB-001", rev: value.header.rev, value: { ...value, header: { ...value.header, milestone: "m1", marked_at: head } } }] as never, message: "Mark", by: "a test" })
    expect(yield* refusal(settles(id))).toBe("still-true")
    // With no room for it, not opening is right. Then a flag about it can be settled
    room = false
    expect(yield* settles(id)).toMatchObject({ state: "settled" })
    room = true
    const other = yield* raise("WEB-001", "Another one")
    expect(yield* refusal(settles(other.id))).toBe("still-true")
    // Its CTO takes the mark away, and then it is of who opens it by hand
    const now = yield* records.get("backlog", "WEB-001")
    yield* records.write({ records: [{ kind: "backlog", id: "WEB-001", rev: now.value.header.rev, value: { ...now.value, header: { ...now.value.header, marked_at: null } } }] as never, message: "Unmark", by: "a test" })
    expect(yield* settles(other.id)).toMatchObject({ state: "settled" })
  }))

  test("still-true: a change that is open in one place only, a batch that is halfway, and what was cut", Effect.gen(function*() {
    const store = yield* Store
    yield* openChange("late")
    const ofChange = yield* raise("late")
    const change = ChangeName.make("late")
    yield* store.transaction((tx) => tx.update("change", { name: change }, { state: "merged", ended_at: tx.at }))
    expect(yield* refusal(settles(ofChange.id))).toBe("still-true")
    yield* store.transaction((tx) => tx.update("change", { name: change }, { state: "open", ended_at: null }))
    expect(yield* settles(ofChange.id)).toMatchObject({ state: "settled" })

    const batch = BatchId.make("b-0101")
    const commit = Commit.make("a".repeat(40))
    const at = Time.make("2026-12-23T00:00:00.000Z")
    yield* store.transaction((tx) => tx.insert("batch", { id: batch, base_commit: commit, tip_commit: commit, tip_tree: commit, state: "publishing", at }))
    const ofBatch = yield* raise(batch)
    expect(yield* refusal(settles(ofBatch.id))).toBe("still-true")
    yield* store.transaction((tx) => tx.update("batch", { id: batch }, { state: "merged" }))
    expect(yield* settles(ofBatch.id)).toMatchObject({ state: "settled" })

    const intent = Uuid.make("00000000-0000-4000-8000-000000000003")
    yield* store.transaction((tx) => tx.insert("intent", { id: intent, kind: "answer", subject: "D-1", data: {}, at: tx.at, done_at: null }))
    const ofCut = yield* raise("D-1")
    expect(yield* refusal(settles(ofCut.id))).toBe("still-true")
    yield* store.transaction((tx) => tx.update("intent", { id: intent }, { done_at: tx.at }))
    expect(yield* settles(ofCut.id)).toMatchObject({ state: "settled" })
  }))
})
