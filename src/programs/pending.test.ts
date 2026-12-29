import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Schema, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { pass, setClock, someDay } from "../../test/support/clock.ts"
import { layerPlatform } from "../../test/support/platform.ts"
import { RecordFiles } from "../../test/support/records.ts"
import { deliverRow } from "../bus/deliver.ts"
import { ownerAnswers } from "../core/architectures/fixtures/method.ts"
import { one } from "../core/architectures/fixtures/programs.ts"
import { assignment, finish } from "../core/architectures/messages.ts"
import { layerDuties } from "../core/duties/index.ts"
import { architectureFile, itemFile, requestFile, researchFile } from "../core/guidance/fixtures/facturas.ts"
import { nights, runbookFile } from "../core/operators/fixtures/nights.ts"
import { teamMessages } from "../core/owner/team.ts"
import { waitingDuties } from "../core/owner/waits.ts"
import { subjectOf } from "../core/pending/now.ts"
import type { Caller } from "../core/program/caller.ts"
import { runTool } from "../core/program/tool.ts"
import { requestText } from "../core/records/fixtures/values.ts"
import { refuseWriter } from "../core/records/may-put.ts"
import { Address, roleOf } from "../core/schema/address.ts"
import { defaults } from "../core/settings.ts"
import { Commit, DatedId, ItemId, Line, Slug, Time, Uuid } from "../core/schema/ids.ts"
import { readMessageBody } from "../core/schema/message-text.ts"
import { longestBody } from "../core/schema/messages.ts"
import { Duties } from "../core/services/duties.ts"
import { Files } from "../core/services/platform.ts"
import { Records } from "../core/services/records.ts"
import { Store } from "../core/services/store.ts"
import { layerFinish } from "../dsh/supervisor/finish.ts"
import { cto, dates, layerUnused, lineCto, openChange, turnEnds, world, writer } from "../dsh/supervisor/fixtures/world.ts"
import { giveAll } from "../dsh/supervisor/give.ts"
import { endSession } from "../dsh/supervisor/over.ts"
import { recover } from "../dsh/supervisor/recover.ts"
import { tasksNow } from "../dsh/supervisor/settle.ts"
import { passedUp } from "../dsh/supervisor/task.ts"
import { ownerText } from "../owner-text/index.ts"
import architecture from "./architecture.ts"
import askOwner from "./ask-owner.ts"
import pending from "./pending.ts"
import request from "./request.ts"
import review from "./review.ts"
import send from "./send.ts"
import status from "./status.ts"

const mostAttempts = defaults.duties.attempts

const controller = Address.make("controller")
const infrastructure = Address.make("infrastructure-cto")
const text = "Check dates\n\n## Evidence\nCompare both clocks."
const subject = "2026-12-22-tax"
const call = (from: Address | "supervisor") => {
  const role = from === "supervisor" ? "supervisor" : roleOf(from)
  const caller: Caller = role === "supervisor" ? { _tag: "Supervisor" }
    : role === "controller" ? { _tag: "Controller", tool: "claude", chat: "one" }
    : { _tag: "Role", address: from, role, session: "session" }
  return { caller, requestId: Uuid.make(randomUUID()) }
}
const give = (from: Address | "supervisor", address: Address, more: { about?: string; by?: Time; text?: string } = {}) =>
  pending.run("give", { address, text, ...more }, call(from))
const list = (who: Address | "supervisor", all = false) => Stream.runCollect(pending.run("list", { all }, call(who)))
const owed = Effect.map(tasksNow, (tasks) => tasks.filter(({ duty }) => duty.kind === "pending"))
const team = (files: Readonly<Record<string, string>> = {}) => {
  const { layer, goals } = world({ opens: true, records: { files } })
  const base = Layer.merge(layerUnused, layer)
  return { goals, layer: Layer.merge(layerDuties, layerFinish()).pipe(Layer.provideMerge(base)) }
}
const refused = <A, E, R>(work: Effect.Effect<A, E, R>, rule: string) =>
  Effect.map(Effect.flip(work), (error) => expect(error).toMatchObject({ _tag: "Refused", rule }))

/** Replace the product line, leaving the records of work on the old line in place. */
const changeLine = Effect.fnUntraced(function*(line: string) {
  const records = yield* Records
  const { value } = yield* records.get("project")
  const header = { ...value.header, lines: [Line.make(line), Line.make("infrastructure")] as const }
  yield* records.write({ by: cto, message: "Change line", records: [{ kind: "project", id: "", rev: header.rev, value: { ...value, header } }] })
})

/** Read the actual body that will go over the bus. */
const noticeOf = Effect.fnUntraced(function*(id: string, address: Address) {
  const store = yield* Store
  const rows = yield* store.rows("outbox", { kind: "happened", subject: subjectOf(id) })
  expect(rows).toMatchObject([{ address, from_address: "supervisor", wakes: "yes" }])
  const { body_path, body_sha256 } = rows[0]!
  const body = yield* store.readText({ path: body_path, sha256: body_sha256 })
  expect(body.length).toBeLessThanOrEqual(longestBody)
  const notice = yield* Effect.fromResult(readMessageBody("happened", body))
  expect(notice).toMatchObject({ what: "pending.ended", about: subjectOf(id), facts: { pending: id } })
  return notice
})

/** Leave the actual commit and intent in place and kill the call before it can send. */
const cut = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.gen(function*() {
  const records = yield* Records
  const stop = new Error("cut after write")
  const result = yield* Effect.exit(work.pipe(Effect.provideService(Records, {
    ...records, write: (order) => Effect.andThen(records.write(order), Effect.die(stop))
  })))
  expect(Exit.isFailure(result) && Cause.squash(result.cause)).toBe(stop)
  expect(yield* (yield* Store).rows("intent", { done_at: null })).toHaveLength(1)
})

describe("pending", () => {
  it.effect("only a superior, the supervisor or the holder can give work, and only its program writes the record", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* refused(give(infrastructure, writer), "not-your-address")
      yield* refused(give(controller, writer), "not-your-address")
      yield* refused(give(writer, lineCto), "not-your-address")
      yield* refused(give(cto, Address.make("writer/missing")), "no-such-address")
      yield* give(lineCto, writer)
      yield* give(controller, cto)
      yield* give("supervisor", writer)
      yield* give(writer, writer)
      expect((yield* list(writer)).map(({ given_by }) => given_by)).toEqual([lineCto, "supervisor", writer])
      expect(yield* list(lineCto)).toHaveLength(1)
      expect(yield* list(infrastructure, true)).toEqual([])
      expect(yield* (yield* Store).rows("outbox", { kind: "pending", wakes: "no" })).toMatchObject([{ address: writer, from_address: writer }])
      const records = yield* (yield* Records).list("pending")
      expect(records).toHaveLength(4)
      expect(refuseWriter(call(cto).caller, "pending", undefined, records[0]!.value)?.rule).toBe("not-your-record")
      expect(Schema.is(pending.Input.give)({ address: cto, text, about: "request/bad" })).toBe(false)
      expect(Schema.is(pending.Input.give)({ address: cto, text, about: "change/a/b" })).toBe(false)
    }).pipe(Effect.provide(team().layer)))

  it.effect("the role tool prints the id and repeating the same call returns it without giving twice", () =>
    Effect.gen(function*() {
      const caller = { _tag: "Role", role: "general-cto", address: cto, session: "s" } as const
      const tool = { caller, word: "give", given: { address: lineCto, text }, requestId: Uuid.make(randomUUID()) }
      const first = yield* runTool(pending, tool)
      expect(first.code).toBe(0)
      const id = DatedId.make(first.text.trim())
      expect(yield* runTool(pending, tool)).toEqual(first)
      expect(yield* list(lineCto)).toMatchObject([{ id, text }])
      expect(yield* (yield* Store).rows("outbox")).toHaveLength(1)
    }).pipe(Effect.provide(team().layer)))

  it.effect("a fresh store with only the record recovers who owes what, when and to whom", () =>
    Effect.gen(function*() {
      yield* setClock()
      const by = Time.make(someDay)
      const { id } = yield* give(controller, cto, { by })
      const record = yield* (yield* Records).get("pending", id)
      yield* Effect.gen(function*() {
        const store = yield* Store
        expect(yield* store.rows("outbox")).toEqual([])
        expect(yield* store.rows("duty_state")).toEqual([])
        expect(yield* list(cto)).toMatchObject([{ given_by: controller, by, text, id }])
        const tasks = yield* owed
        expect(tasks).toMatchObject([{ who: cto, duty: { since: by, attempt: 0 } }])
        expect((yield* (yield* Duties).message(tasks[0]!.duty)).body).toMatchObject({ pending: id, by, text })
        expect(yield* passedUp(tasks[0]!, "undone")).toMatchObject({ to: controller })
      }).pipe(Effect.provide(team({ [record.path]: record.text }).layer, { local: true }))
    }).pipe(Effect.provide(team().layer)))

  it.effect("the controller sees what the supervisor gave and a single notice when it drops it", () =>
    Effect.gen(function*() {
      const { id } = yield* give("supervisor", controller)
      expect(yield* teamMessages).toMatchObject([{ row: { kind: "pending", subject: subjectOf(id) } }])
      yield* pending.run("drop", { id, text: "Already checked" }, call("supervisor"))
      expect(yield* teamMessages).toMatchObject([{ row: { kind: "happened", subject: subjectOf(id) } }])
      expect(yield* list(controller)).toEqual([])
    }).pipe(Effect.provide(team().layer)))

  it.effect("two gives have distinct ids, only the holder can finish, and no second close sends a note", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const { id } = yield* give(controller, cto)
      const second = yield* give(controller, cto)
      expect(id).toBe("2026-12-23-check-dates-evidence-compare-both")
      expect(second.id).toBe(`${id}-2`)
      const done = { id, text: "Both clocks agree.\n" }
      yield* refused(pending.run("done", done, call(controller)), "not-your-pending")
      yield* refused(pending.run("drop", done, call(cto)), "not-your-pending")
      yield* refused(pending.run("drop", { ...done, id: DatedId.make(subject) }, call(controller)), "no-such-pending")
      yield* pending.run("done", done, call(cto))
      yield* refused(pending.run("done", done, call(cto)), "pending-closed")
      yield* refused(pending.run("drop", done, call(controller)), "pending-closed")
      expect(yield* list(cto)).toMatchObject([{ id: second.id, text }])
      expect(yield* list(controller, true)).toMatchObject([
        { id, state: "done", rev: 2, closed: { at: someDay, by: cto, line: "Both clocks agree." }, text }, { state: "open" }
      ])
      expect(yield* store.rows("outbox", { kind: "reply" })).toMatchObject([{ from_address: cto, address: controller, subject: subjectOf(id), reply_to: null }])
      expect(yield* teamMessages).toHaveLength(1)
    }).pipe(Effect.provide(team().layer)))

  it.effect("rejects a secret, an empty or long message and a multiline close before even the intent", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const bad = [[" ", "empty-text"], ["password: abc123456", "no-key"], ["a".repeat(longestBody + 1), "message-too-long"]] as const
      for (const [text, rule] of bad) yield* refused(give(cto, lineCto, { text }), rule)
      expect(yield* store.rows("intent")).toEqual([])
      expect(yield* (yield* Records).list("pending")).toEqual([])
      const { id } = yield* give(cto, lineCto)
      for (const [text, rule] of [...bad, ["two\nlines", "one-line"] as const]) {
        yield* refused(pending.run("done", { id, text }, call(lineCto)), rule)
        yield* refused(pending.run("drop", { id, text }, call(cto)), rule)
      }
      expect(yield* store.rows("intent")).toHaveLength(1)
      expect(yield* store.rows("outbox")).toHaveLength(1)
      expect(yield* list(cto)).toMatchObject([{ rev: 1, state: "open" }])
    }).pipe(Effect.provide(team().layer)))

  it.effect("lists before the hour without a wake, then wakes once with the complete record", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const by = Time.make("2026-12-23T12:00:01Z")
      const about = "change/dates"
      yield* openChange
      const { id } = yield* give(cto, lineCto, { by, about })
      expect(yield* list(lineCto)).toMatchObject([{ by, about, text, state: "open" }])
      expect(yield* owed).toEqual([])
      yield* giveAll
      expect(yield* store.rows("outbox", { wakes: "yes" })).toEqual([])
      yield* pass("1 second")
      expect(yield* owed).toMatchObject([{ who: lineCto, duty: { since: by, attempt: 0 } }])
      yield* giveAll
      yield* giveAll
      const rows = yield* store.rows("outbox", { wakes: "yes", kind: "pending" })
      expect(rows).toHaveLength(1)
      const row = rows[0]!
      const body = yield* store.readText({ path: row.body_path, sha256: row.body_sha256 })
      expect(yield* Effect.fromResult(readMessageBody("pending", body))).toEqual({ pending: id, text, by, about })
    }).pipe(Effect.provide(team().layer)))

  it.effect("the holder puts off a pending and owes it again at the hour", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { id } = yield* give(cto, lineCto)
      expect(yield* owed).toMatchObject([{ who: lineCto }])
      const by = Time.make("2026-12-23T13:00:00Z")
      const caller = { _tag: "Role", role: "line-cto", address: lineCto, session: "s" } as const
      const tool = { caller, word: "later", given: { id, by, text: "Waiting for the owner.\n" }, requestId: Uuid.make(randomUUID()) }
      const answer = yield* runTool(pending, tool)
      expect(answer.code).toBe(0)
      expect(JSON.parse(answer.text)).toEqual({ id, state: "open", by })
      expect(yield* runTool(pending, tool)).toEqual(answer)
      expect(yield* list(lineCto)).toMatchObject([
        { id, rev: 2, state: "open", by, closed: null, text: `${text}\n\n${someDay} ${lineCto}: Waiting for the owner.` }
      ])
      yield* pass("59 minutes")
      expect(yield* owed).toEqual([])
      yield* giveAll
      expect(yield* (yield* Store).rows("outbox")).toHaveLength(1)
      yield* pass("1 minute")
      expect(yield* owed).toMatchObject([{ who: lineCto, duty: { since: by, attempt: 0 } }])
    }).pipe(Effect.provide(team().layer)))

  it.effect("the giver can put off a pending without a note and another role cannot", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { id } = yield* give(cto, lineCto)
      const by = Time.make("2026-12-23T13:00:00Z")
      yield* refused(pending.run("later", { id, by }, call(infrastructure)), "not-your-pending")
      yield* pending.run("later", { id, by }, call(cto))
      expect(yield* list(cto)).toMatchObject([{ id, rev: 2, by, text, state: "open" }])
    }).pipe(Effect.provide(team().layer)))

  it.effect("later needs a future UTC time, one safe line if given and an open pending", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { id } = yield* give(cto, lineCto)
      const by = Time.make("2026-12-23T13:00:00Z")
      expect(Schema.is(pending.Input.later)({ id })).toBe(false)
      expect(Schema.is(pending.Input.later)({ id, by: "2026-12-23T13:00:00" })).toBe(false)
      for (const at of ["2026-12-23T11:00:00Z", someDay]) {
        expect(yield* Effect.flip(pending.run("later", { id, by: Time.make(at) }, call(lineCto)))).toMatchObject({ _tag: "Misused" })
      }
      yield* refused(pending.run("later", { id, by, text: "two\nlines" }, call(cto)), "one-line")
      yield* refused(pending.run("later", { id, by, text: "password: abc123456" }, call(cto)), "no-key")
      expect(yield* (yield* Store).rows("intent")).toHaveLength(1)
      yield* pending.run("done", { id, text: "Checked" }, call(lineCto))
      yield* refused(pending.run("later", { id, by }, call(lineCto)), "pending-closed")
    }).pipe(Effect.provide(team().layer)))

  it.effect("the controller sees only the new reminder when its pending comes due again", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { id } = yield* give("supervisor", controller)
      const by = Time.make("2026-12-23T13:00:00Z")
      yield* pending.run("later", { id, by }, call(controller))
      expect(yield* teamMessages).toEqual([])
      yield* pass("1 hour")
      yield* giveAll
      expect(yield* teamMessages).toMatchObject([{ row: { kind: "pending", message: (yield* owed)[0]!.id } }])
    }).pipe(Effect.provide(team().layer)))

  it.effect("a retry before supervisor recovery finishes the cut note once on the holder's channel", () =>
    Effect.gen(function*() {
      yield* openChange
      const { id } = yield* give(lineCto, writer)
      const done = { id, text: "Checked" }
      yield* cut(pending.run("done", done, call(writer)))
      yield* refused(pending.run("done", done, call(writer)), "pending-closed")
      yield* recover
      const rows = yield* (yield* Store).rows("outbox", { subject: subjectOf(id) })
      expect(rows).toHaveLength(2)
      expect(rows).toContainEqual(expect.objectContaining({ kind: "pending", channel: "change/dates", address: writer }))
      expect(rows).toContainEqual(expect.objectContaining({ kind: "reply", channel: "change/dates", address: lineCto }))
    }).pipe(Effect.provide(team().layer)))

  it.effect("the duty says a cut give, and recovery does not say it twice", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* cut(give(cto, lineCto))
      expect(yield* store.rows("outbox")).toEqual([])
      const [task] = yield* owed
      yield* giveAll
      expect(yield* store.rows("outbox")).toMatchObject([{ kind: "pending", from_address: "supervisor", message: task!.id }])
      yield* recover
      yield* recover
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
      expect(yield* store.rows("outbox")).toHaveLength(1)
      expect(yield* owed).toHaveLength(1)
    }).pipe(Effect.provide(team().layer)))

  for (const word of ["done", "drop"] as const) {
    it.effect(`finishes a cut ${word} with exactly one note, even after recovery and another call`, () =>
      Effect.gen(function*() {
        const store = yield* Store
        const { id } = yield* give(cto, lineCto)
        const [from, address] = word === "done" ? [lineCto, cto] : [cto, lineCto]
        const close = pending.run(word, { id, text: "No difference" }, call(from))
        yield* cut(close)
        expect(yield* store.rows("outbox", { kind: "reply" })).toEqual([])
        yield* recover
        yield* recover
        yield* refused(close, "pending-closed")
        expect(yield* store.rows("intent", { done_at: null })).toEqual([])
        expect(yield* store.rows("outbox", { kind: "reply" })).toMatchObject([{ from_address: from, address, subject: subjectOf(id) }])
        expect(yield* list(cto, true)).toMatchObject([{ state: word === "done" ? "done" : "dropped", closed: { by: from, line: "No difference" } }])
        expect(yield* owed).toEqual([])
      }).pipe(Effect.provide(team().layer)))
  }
})

/** Deliver through the same inbox and turn accounting as any other duty. */
const deliver = Effect.gen(function*() {
  const store = yield* Store
  const messages = yield* store.rows("outbox", { kind: "pending" })
  yield* store.transaction((tx) => Effect.forEach(messages, (row) => deliverRow(tx, row), { discard: true }))
  yield* giveAll
})

/** The holder uses all its turns without finishing the pending. */
const leaveUndone = Effect.fnUntraced(function*(holder: Address) {
  yield* giveAll
  yield* deliver
  for (let attempt = 0; attempt < mostAttempts; attempt++) {
    yield* turnEnds(holder, { _tag: "Ended" })
    yield* giveAll
  }
})

/** Read the wait as the controller sees it, with no local account settings. */
const statusOfPending = (id: string) => Stream.runCollect(status.run("only", { name: subjectOf(id) }, call(controller))).pipe(
  Effect.provide(Layer.mock(Files)({ readIfThere: () => Effect.succeed(undefined) })),
  Effect.provide(layerPlatform({ home: "/home" }))
)

describe("what the supervisor remembers", () => {
  it.effect("a pending that passed up waits with nobody and returns to its holder with fresh attempts", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const { id } = yield* give(controller, cto)
      yield* deliver
      for (let attempt = 0; attempt < mostAttempts; attempt++) {
        yield* turnEnds(cto, { _tag: "Ended" })
        yield* giveAll
      }
      expect(yield* owed).toMatchObject([{ who: controller, duty: { attempt: mostAttempts, passed_to: controller } }])
      const outbox = store.rows("outbox", {}, { order: ["message"] })
      const before = yield* outbox
      const by = Time.make("2026-12-23T13:00:00Z")
      yield* pending.run("later", { id, by }, call(controller))
      expect(yield* owed).toEqual([])
      expect(yield* waitingDuties).toEqual([])
      expect(yield* teamMessages).toEqual([])
      yield* giveAll
      expect(yield* store.rows("duty_state", { passed_to: { not: null } })).toEqual([])
      expect(yield* outbox).toEqual(before)
      yield* pass("1 hour")
      const tasks = yield* owed
      expect(tasks).toMatchObject([{ who: cto, duty: { since: by, attempt: 0, given: 0, passed_to: null } }])
      yield* giveAll
      expect(yield* store.row("outbox", { message: tasks[0]!.id })).toMatchObject({ address: cto, wakes: "yes" })
    }).pipe(Effect.provide(Layer.mock(Files)({ readIfThere: () => Effect.succeed(undefined) })), Effect.provide(team().layer)))

  it.effect("a pending given again by an older supervisor stays waiting even with a reminder on its way", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const { id } = yield* give(controller, cto)
      yield* leaveUndone(cto)
      const { duty } = (yield* owed)[0]!
      const returned = { given: 1, attempt: 0, passed_to: null, waits_for: null }
      yield* store.transaction((tx) => tx.update("duty_state", { duty: duty.id }, { ...returned, waits_since: null }))
      const message = yield* (yield* Duties).message({ ...duty, ...returned })
      yield* store.transaction((tx) => tx.send(message))
      yield* deliver
      expect(yield* store.rows("session", { state: "busy" })).toEqual([])
      expect(yield* statusOfPending(id)).toMatchObject([{ about: "duty", state: "waiting", waits: "cto" }])
    }).pipe(Effect.provide(team().layer)))

  it.effect("what the owner saw before the bus brought it does not wait in the inbox of the controller", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const { id } = yield* give(controller, cto)
      yield* leaveUndone(cto)
      const [first] = yield* store.rows("outbox", { kind: "duty.escalated", subject: subjectOf(id) })
      expect(first).toMatchObject({ address: controller })
      yield* store.transaction((tx) => tx.remove("inbox", { message: first!.message }))
      // The chat reads what was sent, so it can show it while the bus is down
      yield* store.transaction((tx) => tx.insert("shown", { item: `duty/${first!.message}`, text_hash: first!.body_sha256, at: tx.at }))
      yield* store.transaction((tx) => deliverRow(tx, first!))
      expect(yield* store.row("inbox", { message: first!.message, address: controller })).toMatchObject({ state: "done" })
    }).pipe(Effect.provide(team().layer)))

  it.effect("a reply from the controller does not start another escalation until the pending changes", () => {
    const { layer, goals } = team()
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const { id } = yield* give(controller, cto)
      const escalations = store.rows("outbox", { kind: "duty.escalated", subject: subjectOf(id) })
      yield* leaveUndone(cto)
      const [first] = yield* escalations
      expect(first).toMatchObject({ address: controller })
      yield* send.run("only", { address: cto, reply_to: first!.message, text: "Wait for both clocks" }, call(controller))
      expect(yield* statusOfPending(id)).toMatchObject([{ about: "duty", state: "waiting", waits: "cto" }])
      const reply = yield* store.row("outbox", { reply_to: first!.message })
      yield* store.transaction((tx) => deliverRow(tx, reply!))
      yield* recover
      for (let turn = 0; turn < 2 * mostAttempts; turn++) {
        yield* pass("1 hour")
        yield* giveAll
        yield* deliver
        if (goals.size > 0 || (yield* store.row("session", { address: cto, state: "busy" }))) yield* turnEnds(cto, { _tag: "Ended" })
      }
      expect(yield* escalations).toEqual([first])
      expect(yield* store.rows("outbox", { kind: "pending" })).toHaveLength(1)
      expect(yield* list(cto)).toMatchObject([{ id, state: "open", rev: 1 }])
      expect(yield* owed).toMatchObject([{ waits: "cto" }])

      const records = yield* Records
      const { value } = yield* records.get("pending", id)
      yield* records.write({ by: controller, message: "Check the third clock", records: [
        { kind: "pending", id, rev: value.header.rev, value: { ...value, before: "Check all three clocks\n" } }
      ] })
      yield* leaveUndone(cto)
      expect(yield* escalations).toMatchObject([{ address: controller }, { address: controller }])
      expect(yield* statusOfPending(id)).toMatchObject([{ about: "duty", waits: "cto", owes: controller }])
      yield* pending.run("done", { id, text: "Compared" }, call(cto))
      yield* giveAll
      expect(yield* owed).toEqual([])
    }).pipe(Effect.provide(layer))
  })

  for (const from of [cto, lineCto, "supervisor"] as const) {
    it.effect(`the pending from ${from} gives the general CTO one message and no reminder`, () => {
      const { layer, goals } = team()
      return Effect.gen(function*() {
        yield* setClock()
        const store = yield* Store
        const { id } = yield* give(from, lineCto)
        yield* leaveUndone(lineCto)
        const escalations = store.rows("outbox", { kind: "duty.escalated", subject: subjectOf(id) })
        const [first] = yield* escalations
        expect(first).toMatchObject({ address: cto })
        yield* store.transaction((tx) => deliverRow(tx, first!))
        yield* giveAll
        expect(yield* store.row("inbox", { message: first!.message })).toMatchObject({ state: "given" })
        if (from === cto) yield* recover
        else yield* turnEnds(cto, { _tag: "Ended" })
        for (let turn = 0; turn < 2 * mostAttempts; turn++) {
          yield* giveAll
          expect(goals.size).toBe(0)
          expect(yield* store.rows("session", { state: "busy" })).toEqual([])
        }
        expect(yield* escalations).toEqual([first])
        expect(yield* owed).toMatchObject([{ waits: "cto", duty: { attempt: mostAttempts, passed_to: cto } }])
      }).pipe(Effect.provide(layer))
    })
  }

  it.effect("a fresh service sees the attempt, a new session gets the rest, and the last attempt passes to the giver", () => {
    const { layer, goals } = team()
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* give(controller, cto)
      yield* deliver
      const first = (yield* store.row("session", { address: cto, state: "busy" }))!
      expect(first).toBeDefined()
      yield* turnEnds(cto, { _tag: "Ended" })
      const before = yield* owed
      expect(before).toMatchObject([{ duty: { attempt: 1, passed_to: null } }])
      yield* store.transaction((tx) => endSession(tx, first, "closed"))
      expect(yield* owed.pipe(Effect.provide(layerDuties, { local: true }))).toEqual(before)
      yield* giveAll
      yield* deliver
      const next = (yield* store.row("session", { address: cto, state: "busy" }))!
      expect(next.id).not.toBe(first.id)
      for (let attempt = 1; attempt < mostAttempts; attempt++) {
        expect(yield* owed).toMatchObject([{ duty: { attempt, passed_to: null } }])
        yield* turnEnds(cto, { _tag: "Ended" })
        if (attempt + 1 < mostAttempts) {
          yield* giveAll
          expect(goals.get(next.id)?.rounds).toBe(mostAttempts - attempt - 1)
        }
      }
      expect(yield* owed).toMatchObject([{ who: controller, duty: { attempt: mostAttempts, passed_to: controller } }])
      const passed = yield* store.rows("outbox", { kind: "duty.escalated" })
      expect(passed).toMatchObject([{ address: controller }])
      yield* send.run("only", { address: cto, reply_to: passed[0]!.message, text: "Try again" }, call(controller))
      expect(yield* owed).toMatchObject([{ who: cto, duty: { attempt: 0, given: 1, passed_to: null } }])
    }).pipe(Effect.provide(layer))
  })

  for (const from of [cto, "supervisor", writer] as const) {
    it.effect(`the pending from ${from} passes up and reports completion to the right address`, () =>
      Effect.gen(function*() {
        yield* openChange
        const { id } = yield* give(from, writer)
        const [task] = yield* owed
        const to = from === cto ? cto : lineCto
        expect(yield* passedUp(task!, "undone")).toMatchObject({ to })
        expect(task!.duty.says).toContain(`pending_done ${id}`)
        yield* pending.run("done", { id, text: "Compared" }, call(writer))
        expect(yield* (yield* Store).rows("outbox", { kind: "reply" })).toMatchObject([{ address: to, from_address: writer }])
      }).pipe(Effect.provide(team().layer)))
  }

  it.effect("a general CTO has no CTO to notify for its own pending", () =>
    Effect.gen(function*() {
      const { id } = yield* give(cto, cto)
      yield* pending.run("done", { id, text: "Compared" }, call(cto))
      expect(yield* (yield* Store).rows("outbox", { wakes: "yes" })).toEqual([])
    }).pipe(Effect.provide(team().layer)))

  for (const state of ["merged", "abandoned"] as const) {
    it.effect(`a change that was ${state} ends what named it silently and passes up its writer's unrelated work`, () =>
      Effect.gen(function*() {
        const store = yield* Store
        yield* openChange
        const { id } = yield* give(cto, lineCto, { about: "change/dates" })
        const other = yield* give(cto, writer)
        const both = yield* give(cto, writer, { about: "change/dates" })
        expect(yield* owed).toHaveLength(3)
        yield* store.transaction((tx) => tx.update("change", { name: dates }, { state, ended_at: tx.at }))
        expect(yield* list(cto)).toEqual([])
        expect(yield* list(cto, true)).toMatchObject(Array(3).fill({ state: "ended" }))
        expect(yield* owed).toEqual([])
        expect(yield* list(cto, true)).toMatchObject([
          { id, state: "ended" }, { id: other.id, state: "dropped" }, { id: both.id, state: "ended", rev: 1, closed: null }
        ])
        expect(yield* store.rows("outbox", { kind: "happened" })).toMatchObject([{ address: cto, subject: subjectOf(other.id) }])
        yield* refused(pending.run("done", { id, text: "Done" }, call(lineCto)), "pending-closed")
        expect((yield* (yield* Records).get("pending", id)).value.header).toMatchObject({ rev: 1, state: "open", closed: null })
        yield* deliver
        expect(yield* store.rows("session")).toEqual([])
      }).pipe(Effect.provide(team().layer)))
  }

  for (const state of ["accepted", "withdrawn", "decided", "superseded"] as const) {
    const request = state === "accepted" || state === "withdrawn"
    const kind = request ? "request" : "architecture"
    it.effect(`a ${kind} that is ${state} ends its pending and no other`, () =>
      Effect.gen(function*() {
        const records = yield* Records
        const { id } = yield* give(cto, lineCto, { about: `${kind}/${subject}` })
        const other = yield* give(cto, lineCto)
        const tasks = yield* owed
        expect(tasks).toHaveLength(request ? 2 : 3)
        if (!request) expect(tasks.filter(({ who }) => who === `architect/${subject}`)).toHaveLength(1)
        const part = { id: subject, rev: 1 }
        if (request) {
          const value = (yield* records.get("request", subject)).value
          yield* records.write({ by: cto, message: state, records: [
            { ...part, kind: "request", value: { ...value, header: { ...value.header, state } } }
          ] })
        } else {
          const value = (yield* records.get("architecture", subject)).value
          yield* records.write({ by: cto, message: state, records: [
            { ...part, rev: value.header.rev, kind: "architecture", value: { ...value, header: { ...value.header, state } } }
          ] })
        }
        expect(yield* owed).toMatchObject([{ duty: { subject: subjectOf(other.id) } }])
        expect(yield* list(lineCto)).toMatchObject([{ id: other.id }])
        expect((yield* records.get("pending", id)).value.header.rev).toBe(1)
      }).pipe(Effect.provide(team(request
        ? { [`requests/${subject}.md`]: requestText({ state: "done", items: ["WEB-001"], evidence: ["checked"] }) }
        : architectureFile(subject, { fresh_read: randomUUID() })).layer)))
  }

  it.effect("a request limit leaves a pending about an unrelated architecture with the same id alone", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { id } = yield* give(cto, lineCto, { about: `architecture/${subject}` })
      yield* give(cto, lineCto, { about: `request/${subject}` })
      const tasks = yield* owed
      expect(tasks).toHaveLength(3)
      const ready = tasks.filter(({ waits }) => waits === null)
      expect(ready).toHaveLength(2)
      expect(ready.filter(({ who }) => who === lineCto)).toMatchObject([{ duty: { subject: subjectOf(id) } }])
      expect(ready.filter(({ who }) => who === `architect/${subject}`)).toHaveLength(1)
    }).pipe(Effect.provide(team({
      ...architectureFile(subject, { fresh_read: randomUUID() }),
      [`requests/${subject}.md`]: requestText({
        limit: { words: "at noon", not_between: ["12:00", "13:00"], time_zone: "UTC", until_used_percent: null }
      })
    }).layer)))

  it.effect("holds a pending and its message during the request's quiet hours", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* give(cto, lineCto, { about: `request/${subject}` })
      yield* deliver
      expect(yield* owed).toMatchObject([{ waits: "limit" }])
      expect(yield* (yield* Store).rows("session")).toEqual([])
      yield* pass("1 hour")
      yield* giveAll
      expect(yield* owed).toMatchObject([{ waits: null }])
      expect(yield* (yield* Store).row("session", { address: lineCto })).toMatchObject({ state: "busy" })
    }).pipe(Effect.provide(team({
      [`requests/${subject}.md`]: requestText({
        limit: { words: "at noon", not_between: ["12:00", "13:00"], time_zone: "UTC", until_used_percent: null }
      })
    }).layer)))
})

describe("work given by the supervisor from the facts", () => {
  const ready = (id: string) => itemFile(id, "Dates", { request: "upkeep" })

  it.effect("a cut between the record and the wake, two sweeps and a rebuild leave the same work and attempt", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const records = yield* Records
      const [task] = yield* owed
      const [work] = yield* records.list("pending")
      expect(work!.value.header).toMatchObject({ holder: lineCto, given_by: "supervisor", about: null, state: "open" })
      expect(yield* store.rows("outbox")).toEqual([])
      yield* pass("1 day")
      yield* giveAll.pipe(Effect.provide(layerDuties, { local: true }))
      yield* giveAll
      expect(yield* store.rows("outbox")).toMatchObject([{ message: task!.id, kind: "pending", address: lineCto }])
      expect(yield* records.list("pending")).toEqual([work])
      yield* Effect.gen(function*() {
        yield* giveAll
        expect(yield* owed).toEqual([task])
        expect(yield* (yield* Store).rows("outbox")).toMatchObject([{ message: task!.id }])
        expect(yield* (yield* Records).list("pending")).toEqual([work])
      }).pipe(Effect.provide(team({ ...ready("WEB-001"), [work!.path]: work!.text }).layer, { local: true }))
    }).pipe(Effect.provide(team(ready("WEB-001")).layer)))

  for (const stillReady of [true, false]) {
    it.effect(`a removed line's pending is ${stillReady ? "passed up once while the fact holds" : "withdrawn silently when the fact is gone"}`, () =>
      Effect.gen(function*() {
        const records = yield* Records
        const store = yield* Store
        expect(yield* owed).toMatchObject([{ who: lineCto }])
        const { id, text: work } = (yield* list(lineCto))[0]!
        yield* changeLine("core")
        if (!stillReady) {
          yield* openChange
          yield* store.transaction((tx) => tx.update("change", { name: dates }, { item: ItemId.make("WEB-001") }))
        }
        expect(yield* owed).toEqual([])
        expect(yield* owed.pipe(Effect.provide(layerDuties, { local: true }))).toEqual([])
        expect(yield* records.list("pending")).toHaveLength(1)
        expect(yield* list(lineCto, true)).toMatchObject([{ id, state: "dropped", rev: 2, closed: { by: "supervisor" } }])
        if (!stillReady) {
          expect(yield* store.rows("outbox")).toEqual([])
          return
        }
        expect((yield* noticeOf(id, cto)).facts).toMatchObject({ holder: lineCto, text: work })
        yield* changeLine("web")
        yield* refused(pending.run("done", { id, text: "Back" }, call(lineCto)), "pending-closed")
      }).pipe(Effect.provide(team(ready("WEB-001")).layer)))
  }

  it.effect("opening items replaces the line's pending, closes the last one and leaves other work alone", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const other = yield* give("supervisor", lineCto)
      yield* owed
      const first = (yield* list(lineCto)).find(({ id }) => id !== other.id)!
      expect(first.text).toMatch(/WEB-001[^]*WEB-002/)
      yield* openChange
      const open = (item: string) => store.transaction((tx) => tx.update("change", { name: dates }, { item: ItemId.make(item) }))
      yield* open("WEB-001")
      yield* owed
      const next = (yield* list(lineCto)).find(({ id }) => id !== other.id)!
      expect(next.id).not.toBe(first.id)
      expect(next.text).not.toContain("WEB-001")
      expect(next.text).toContain("WEB-002")
      expect(yield* list(lineCto, true)).toContainEqual(expect.objectContaining({
        id: first.id, state: "dropped", closed: expect.objectContaining({ by: "supervisor", line: expect.any(String) })
      }))
      expect(yield* pending.run("done", { id: first.id, text: "Opened it" }, call(lineCto))).toEqual({ id: first.id, state: "done" })
      const error = yield* Effect.flip(pending.run("done", { id: next.id, text: "Prepared it" }, call(lineCto)))
      expect(error).toMatchObject({ rule: "fact-holds", satisfy: expect.stringMatching(/`open`.*record put backlog.*blocked_by/) })
      expect((yield* owed).map(({ duty }) => duty.subject).sort()).toEqual([subjectOf(next.id), subjectOf(other.id)].sort())
      const records = yield* Records
      const update = Effect.fnUntraced(function*(blocked: boolean) {
        const { value } = yield* records.get("backlog", "WEB-002")
        const header = { ...value.header, state: blocked ? "blocked" as const : "open" as const, blocked_by: blocked ? "Needs the clock" : null }
        yield* records.write({ by: lineCto, message: "Change availability", records: [
          { kind: "backlog", id: header.id, rev: header.rev, value: { ...value, header } }
        ] })
      })
      yield* update(true)
      expect(yield* owed).toMatchObject([{ duty: { subject: subjectOf(other.id) } }])
      expect(yield* list(lineCto)).toMatchObject([{ id: other.id }])
      expect(yield* list(lineCto, true)).toHaveLength(3)
      yield* update(false)
      yield* store.transaction((tx) => tx.update("change", { name: dates }, { item: null }))
      yield* owed
      const back = (yield* list(lineCto)).filter(({ id }) => id !== other.id)
      expect(back).toMatchObject([{ text: expect.stringMatching(/WEB-001[^]*WEB-002/) }])
      expect(back[0]!.id).not.toBe(first.id)
    }).pipe(Effect.provide(team({ ...ready("WEB-001"), ...ready("WEB-002") }).layer)))

  it.effect("a return gives the general CTO fresh work even if no sweep saw the request done", () =>
    Effect.gen(function*() {
      yield* setClock()
      const records = yield* Records
      const change = Effect.fnUntraced(function*(state: "done" | "taken") {
        const { value } = yield* records.get("request", subject)
        const header = { ...value.header, state, evidence: state === "done" ? ["Checked"] : null }
        yield* records.write({ by: state === "done" ? cto : controller, message: state, records: [
          { kind: "request", id: subject, rev: header.rev, value: { ...value, header } }
        ] })
      })
      const [first] = yield* owed
      expect(yield* list(cto)).toMatchObject([{ about: `request/${subject}` }])
      // A new revision of a taken request alone is not a return.
      yield* change("taken")
      expect(yield* owed).toEqual([first])
      yield* change("done")
      yield* change("taken")
      const [again] = yield* owed
      expect(again!.id).not.toBe(first!.id)
      expect(yield* owed).toEqual([again])
      expect(yield* owed.pipe(Effect.provide(layerDuties, { local: true }))).toEqual([again])
      yield* change("done")
      expect(yield* owed).toEqual([])
      expect(yield* list(cto, true)).toMatchObject(Array(2).fill({ state: "dropped", closed: { by: "supervisor" } }))
    }).pipe(Effect.provide(team({
      ...requestFile(subject, "Dates", { state: "taken", evidence: null }),
      ...itemFile("WEB-014", "Dates", { request: subject, state: "done", milestone: null })
    }).layer)))

  it.effect("a fact marked done by an earlier build gets exactly one new occurrence", () =>
    Effect.gen(function*() {
      yield* setClock()
      const records = yield* Records
      const [first] = yield* owed
      const [work] = yield* records.list("pending")
      yield* records.write({ by: lineCto, message: "Prepared it", records: [yield* finish(work!, "Prepared it")] })
      const again = yield* owed
      expect(again).toMatchObject([{ who: lineCto, duty: { subject: first!.duty.subject.replace(/-1$/, "-2"), attempt: 0 } }])
      expect(yield* owed.pipe(Effect.provide(layerDuties, { local: true }))).toEqual(again)
      expect(yield* list(lineCto, true)).toMatchObject([{ id: work!.id, state: "done" }, { state: "open" }])
    }).pipe(Effect.provide(team(ready("WEB-001")).layer)))

  const doneRequest = {
    ...requestFile(subject, "Dates", { state: "taken", evidence: null }),
    ...itemFile("WEB-014", "Dates", { request: subject, state: "done", milestone: null })
  }

  for (const [what, holder, to, files, command] of [
    ["items", lineCto, cto, ready("WEB-001"), "`open`"],
    ["request", cto, controller, doneRequest, "request done"],
    ["milestone", cto, controller, itemFile("WEB-001", "Dates", { state: "done" }), "record put milestones"],
    ["stalled milestone", cto, controller, itemFile("WEB-001", "Dates", { state: "blocked", blocked_by: "Waiting for a clock" }), "record put backlog"]
  ] as const) {
    it.effect(`an unanswered pending of ${holder} passes to ${to} after the last reminder (${what})`, () => {
      const { layer, goals } = team(files)
      return Effect.gen(function*() {
        yield* setClock()
        const store = yield* Store
        const records = yield* Records
        yield* giveAll
        yield* deliver
        const { id } = (yield* list(holder))[0]!
        const name = subjectOf(id)
        const caller = { _tag: "Role", role: holder === cto ? "general-cto" : "line-cto", address: holder, session: "s" } as const
        const result = yield* runTool(pending, { caller, word: "done", given: { id, text: "Tried" } })
        expect(result).toMatchObject({ code: 1, text: expect.stringContaining("refused: fact-holds") })
        expect(result.text).toContain(command)
        for (let attempt = 0; attempt < mostAttempts; attempt++) {
          expect(yield* owed).toMatchObject([{ who: holder, duty: { subject: name, attempt, passed_to: null } }])
          expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toEqual([])
          if (attempt > 0) {
            const goal = [...goals.values()][0]!
            expect(goal.text).toContain(command)
            expect(goal.text).not.toContain("pending_done")
          }
          yield* turnEnds(holder, { _tag: "Ended" })
          yield* giveAll
        }
        expect(yield* owed).toMatchObject([{ who: to, duty: { subject: name, attempt: mostAttempts, passed_to: to } }])
        expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toMatchObject([{ address: to, subject: name }])
        if (what === "items") return
        const inbox = teamMessages.pipe(Effect.provide(Layer.mock(Files)({ readIfThere: () => Effect.succeed(undefined) })))
        expect(yield* inbox).toMatchObject([{ row: { kind: "duty.escalated", subject: name } }])
        if (what === "request") {
          yield* request.run("done", { id: DatedId.make(subject), evidence: ["Checked"] }, call(cto))
        } else if (what === "milestone") {
          const { value } = yield* records.get("milestones")
          const milestones = value.header.milestones.map((one) => ({ ...one, state: "done" as const, evidence: ["Checked"] }))
          yield* records.write({ by: cto, message: "Close milestone", records: [
            { kind: "milestones", id: "", rev: value.header.rev, value: { ...value, header: { ...value.header, milestones } } }
          ] })
        } else {
          const { value } = yield* records.get("backlog", "WEB-001")
          yield* records.write({ by: cto, message: "Unblock", records: [
            { kind: "backlog", id: "WEB-001", rev: value.header.rev, value: { ...value, header: {
              ...value.header, state: "open", request: "upkeep", blocked_by: null
            } } }
          ] })
        }
        expect((yield* owed).some(({ duty }) => duty.subject === name)).toBe(false)
        expect((yield* records.get("pending", id)).value.header).toMatchObject({ state: "dropped", closed: { by: "supervisor" } })
        expect(yield* inbox).toEqual([])
      }).pipe(Effect.provide(layerPlatform({ home: "/home" })), Effect.provide(ownerText("es")), Effect.provide(layer))
    })
  }
})

describe("a proposal waiting for an answer", () => {
  const slug = DatedId.make(subject)
  const files = architectureFile(subject, { state: "proposed" })
  const deciding = Effect.map(owed, (tasks) => tasks.find(({ who }) => who === lineCto)!)

  it.effect("a proposal put off by its decider is owed from the new hour", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* owed
      const { id } = (yield* list(lineCto))[0]!
      const by = Time.make("2026-12-23T13:00:00Z")
      yield* pending.run("later", { id, by }, call(lineCto))
      expect(yield* owed).toEqual([])
      yield* pass("1 hour")
      expect(yield* deciding).toMatchObject({ duty: { subject: subjectOf(id), since: by, attempt: 0 } })
    }).pipe(Effect.provide(team(files).layer)))

  it.effect("a reader's report lets the same proposal pass up once more", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const first = yield* deciding
      const escalations = store.rows("outbox", { kind: "duty.escalated", subject: first.duty.subject })
      yield* leaveUndone(lineCto)
      expect(yield* escalations).toHaveLength(1)
      const { reader } = yield* one(lineCto, architecture, "read", { slug })
      expect((yield* deciding).waits).toBe("reply")
      yield* pass("1 minute")
      yield* one(reader, review, "only", { architecture: slug, text: "Ready" })
      expect((yield* deciding).duty.revision).not.toBe(first.duty.revision)
      yield* leaveUndone(lineCto)
      yield* recover
      yield* giveAll
      expect(yield* escalations).toMatchObject([{ address: cto }, { address: cto }])
    }).pipe(Effect.provide(team(files).layer)))

  for (const waits of ["reply", "owner"] as const) {
    it.effect(`the decider waits for ${waits} without reminders and gets fresh attempts after the last answer`, () => {
      const { goals, layer } = team(files)
      return Effect.gen(function*() {
        yield* setClock()
        const store = yield* Store
        yield* giveAll
        yield* deliver
        const first = yield* deciding
        const { id } = (yield* list(lineCto))[0]!
        expect(first.duty.says).not.toContain("pending_done")
        for (const command of ["architecture decide", "architecture read", "architecture drop", "ask-owner"]) expect(first.duty.says).toContain(command)
        expect(yield* Effect.flip(pending.run("done", { id, text: "Considered" }, call(lineCto)))).toMatchObject({
          rule: "fact-holds", satisfy: expect.stringContaining("architecture decide")
        })
        expect(yield* deciding).toEqual(first)
        yield* turnEnds(lineCto, { _tag: "Ended" })
        yield* giveAll
        expect((yield* deciding).duty.attempt).toBe(1)
        expect(goals.size).toBe(1)

        const ask = () => one(lineCto, architecture, "read", { slug })
        const answer = waits === "owner"
          ? yield* one(cto, askOwner, "only", { architecture: slug })
          : yield* ask()
        if (waits === "reply") {
          const second = yield* ask()
          yield* one(second.reader, review, "only", { architecture: slug, text: "No issues" })
        }
        yield* turnEnds(lineCto, { _tag: "Ended" })
        for (let n = 0; n <= mostAttempts; n++) {
          yield* giveAll
          expect(yield* deciding).toMatchObject({ waits, duty: { id: first.duty.id, waits_for: waits, passed_to: null } })
          expect(goals.size).toBe(0)
        }
        expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toEqual([])
        expect(yield* store.rows("outbox", { kind: "pending", address: lineCto })).toHaveLength(1)
        const at = yield* pass("1 minute")
        if (waits === "owner") yield* ownerAnswers(answer.id, "No", "answered", "B")
        else yield* one(answer.reader, review, "only", { architecture: slug, text: "Ready" })
        yield* giveAll
        const resumed = yield* deciding
        expect(resumed).toMatchObject({ waits: null, duty: { id: first.duty.id, attempt: 0, passed_to: null } })
        expect(resumed.duty.since).toBe(waits === "owner" ? (yield* (yield* Records).get("decision", answer.id)).value.header.answer!.at : at)
        expect(resumed.id).not.toBe(first.id)
        expect(yield* deciding.pipe(Effect.provide(layerDuties, { local: true }))).toEqual(resumed)
        expect(yield* store.rows("outbox", { kind: "pending", address: lineCto })).toHaveLength(2)
        yield* one(lineCto, architecture, "decide", { slug, why: "Keep it" })
        expect(yield* owed).toEqual([])
      }).pipe(Effect.provide(layer))
    })
  }

  it.effect("ending a reader's address releases only its proposal", () =>
    Effect.gen(function*() {
      yield* setClock()
      const other = DatedId.make("2026-12-22-other")
      const before = yield* owed
      expect(before).toHaveLength(2)
      const { pending: id, reader } = yield* one(lineCto, architecture, "read", { slug })
      const waiting = yield* owed
      const same = before.find(({ duty }) => duty.subject.includes(other))!
      expect(waiting).toContainEqual(same)
      const proposal = waiting.find(({ duty }) => duty.waits_for === "reply")!
      expect(proposal.duty.subject).toContain(slug)
      const at = yield* pass("1 minute")
      yield* pending.run("drop", { id, text: "Reader no longer needed" }, call("supervisor"))
      const resumed = yield* owed
      expect(resumed).toHaveLength(2)
      expect(resumed).toContainEqual(same)
      expect(resumed.find(({ duty }) => duty.id === proposal.duty.id)).toMatchObject({ waits: null, duty: { attempt: 0, since: at } })
      expect(yield* list(reader)).toEqual([])
    }).pipe(Effect.provide(team({ ...files, ...architectureFile("2026-12-22-other", { state: "proposed" }) }).layer)))

  it.effect("an owner question saved before the architecture field still holds its proposal", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* owed
      const { id } = yield* one(cto, askOwner, "only", { architecture: slug })
      const records = yield* Records
      const { value } = yield* records.get("decision", id)
      const { architecture, ...header } = value.header
      expect(architecture).toBe(slug)
      yield* records.write({ by: cto, message: "Earlier question", records: [
        { kind: "decision", id, rev: header.rev, value: { ...value, header } }
      ] })
      expect((yield* deciding).waits).toBe("owner")
      yield* ownerAnswers(id, "Yes")
      expect((yield* deciding).waits).toBeNull()
    }).pipe(Effect.provide(team(files).layer)))

  it.effect("a supervisor's other work about the same proposal can still be finished", () =>
    Effect.gen(function*() {
      const first = yield* deciding
      const { id } = yield* give("supervisor", lineCto, { about: `architecture/${subject}` })
      expect((yield* owed).find(({ duty }) => duty.subject === subjectOf(id))!.duty.says).toContain(`pending_done ${id}`)
      yield* pending.run("done", { id, text: "Compared" }, call(lineCto))
      expect(yield* owed).toEqual([first])
    }).pipe(Effect.provide(team(files).layer)))
})

describe("a holder whose work ended", () => {
  const reading = DatedId.make("2026-12-22-whole")
  const architecture = DatedId.make(subject)
  const reader = Address.make(`reviewer/architecture/${architecture}/whole/${reading}`)
  const architect = Address.make(`architect/${architecture}`)
  const researcher = Address.make(`researcher/${subject}`)
  const product = Address.make(`product/${subject}`)
  const reviewer = Address.make("reviewer/dates")
  const files = {
    ...architectureFile(subject, { state: "proposed", pending: [reading] }),
    ...researchFile(subject, "Which dates?")
  }

  for (const holder of [architect, researcher, reader, product, reviewer]) {
    it.effect(`drops even future work on ${holder} and tells the giver or asker once across a restart and rebuild`, () =>
      Effect.gen(function*() {
        yield* setClock()
        const records = yield* Records
        const store = yield* Store
        if (holder === reviewer) yield* openChange
        if (holder === reader) yield* records.write({ by: "supervisor", message: "Read", records: [
          yield* assignment(architecture, reading, reader, "Read it")
        ] })
        if (holder === product) yield* records.write({ by: lineCto, message: "Ask", records: [{
          kind: "product-ask", id: subject, rev: 0, value: {
            header: { format: "2.0", rev: 1, state: "asked", asked_by: lineCto, for: "question", commit: Commit.make("abcd1234"), requests: [], milestone: null, closed: null },
            before: "", sections: [{ heading: "Qué se pide", text: "Which dates?\n" }, { heading: "Respuesta", text: "" }]
          }
        }] })
        const about = `request/${subject}`
        const { id } = yield* give(lineCto, holder, { by: Time.make("2026-12-25T00:00:00Z"), about })
        const self = yield* give(holder, holder, { about, text: "Check my clock" })
        const automatic = yield* give("supervisor", holder, { about, text: "Check the server" })
        const work = [[id, text], [self.id, "Check my clock"], [automatic.id, "Check the server"]] as const
        expect(yield* list(lineCto)).toMatchObject([{ id, state: "open" }])
        expect((yield* owed).filter(({ who }) => who === holder).length).toBeGreaterThanOrEqual(2)
        const at = yield* pass("1 minute")
        if (holder === reader) {
          yield* records.write({ by: reader, message: "Report", records: [yield* finish(yield* records.get("pending", reading), "Reported")] })
        } else if (holder === reviewer) {
          yield* store.transaction((tx) => tx.insert("review", {
            id: Uuid.make(randomUUID()), session: Uuid.make(randomUUID()), at: tx.at, subject_kind: "change", subject: Slug.make(dates),
            submission: 1, architecture_rev: null, mode: null, point: null, round: 1, scope: "full", state: "passed", text_path: null, text_sha256: null
          }))
        } else {
          const kind = holder === architect ? "architecture" : holder === researcher ? "research" : "product-ask"
          const { value } = yield* records.get(kind, subject)
          const header = { ...value.header, state: holder === architect ? "decided" : "answered" }
          yield* records.write({ by: holder, message: "Ended", records: [{ kind, id: subject, rev: header.rev, value: { ...value, header } } as never] })
        }
        expect(yield* list(lineCto)).toEqual([])
        expect(yield* list(lineCto, true)).toMatchObject([{ id, state: "ended" }])
        yield* refused(pending.run("done", { id, text: "Too late" }, call(holder)), "pending-closed")
        expect((yield* records.get("pending", id)).value.header).toMatchObject({ state: "open", rev: 1 })
        expect(yield* store.rows("outbox", { kind: "happened" })).toEqual([])
        const closed = { at, by: "supervisor", line: `Nobody is at ${holder} any more.` }
        const check = Effect.gen(function*() {
          expect((yield* owed).filter(({ who }) => who === holder)).toEqual([])
          expect(yield* list(lineCto, true)).toMatchObject([{ id, state: "dropped", closed }])
          for (const [name, asked] of work) {
            const { value } = yield* (yield* Records).get("pending", name)
            expect(value.header).toMatchObject({ rev: 2, state: "dropped", closed })
            expect(yield* noticeOf(name, lineCto)).toMatchObject({
              facts: { holder, about, text: asked }, line: expect.stringContaining(holder)
            })
          }
          const rows = yield* (yield* Store).rows("outbox", { kind: "happened" }, { order: ["subject"] })
          expect(rows).toHaveLength(work.length)
          return rows
        })
        const { commits, files } = yield* RecordFiles
        const before = commits.length
        const first = yield* check
        yield* pass("1 minute")
        expect(yield* check).toEqual(first)
        expect(yield* check.pipe(Effect.provide(layerDuties, { local: true }))).toEqual(first)
        expect(commits.slice(before)).toMatchObject([{ by: "supervisor", paths: work.map(([name]) => `pending/${name}.md`) }])
        yield* Effect.gen(function*() {
          expect(yield* (yield* Store).rows("outbox")).toEqual([])
          expect(yield* check).toEqual(first)
          expect(yield* check).toEqual(first)
          expect((yield* RecordFiles).commits).toEqual([])
        }).pipe(Effect.provide(team(Object.fromEntries(files)).layer, { local: true }))
      }).pipe(Effect.provide(team(files).layer)))
  }

  it.effect("a cut after dropping the record recovers its one notice even if the holder came back", () =>
    Effect.gen(function*() {
      const records = yield* Records
      const store = yield* Store
      yield* openChange
      const { id } = yield* give("supervisor", writer)
      yield* store.transaction((tx) => tx.update("change", { name: dates }, { state: "abandoned", ended_at: tx.at }))
      const stop = new Error("cut after the drop")
      const result = yield* Effect.exit(owed.pipe(
        Effect.provide(layerDuties, { local: true }),
        Effect.provideService(Records, { ...records, write: (order) => Effect.andThen(records.write(order), Effect.die(stop)) })
      ))
      expect(Exit.isFailure(result) && Cause.squash(result.cause)).toBe(stop)
      const record = yield* records.get("pending", id)
      expect(record.value.header).toMatchObject({ rev: 2, state: "dropped", closed: { by: "supervisor" } })
      expect(yield* store.rows("outbox", { kind: "happened" })).toEqual([])
      yield* store.transaction((tx) => tx.update("change", { name: dates }, { state: "open", ended_at: null }))
      yield* refused(pending.run("done", { id, text: "Back" }, call(writer)), "pending-closed")
      expect(yield* owed).toEqual([])
      expect(yield* owed).toEqual([])
      expect((yield* noticeOf(id, lineCto)).facts).toMatchObject({ holder: writer, text })
      const notice = (yield* store.row("outbox", { kind: "happened" }))!
      yield* store.transaction((tx) => deliverRow(tx, notice))
      yield* giveAll
      expect(yield* store.rows("session")).toMatchObject([{ address: lineCto, state: "busy" }])
      expect(yield* store.row("inbox", { message: notice.message })).toMatchObject({ state: "given" })
      expect(yield* records.get("pending", id)).toEqual(record)
    }).pipe(Effect.provide(team().layer)))

  it.effect("a long pending fits one notice and names the record holding the full text", () =>
    Effect.gen(function*() {
      const long = "Check both clocks. " + "x".repeat(longestBody - 220)
      yield* openChange
      const { id } = yield* give(writer, writer, { text: long })
      yield* (yield* Store).transaction((tx) => tx.update("change", { name: dates }, { state: "merged", ended_at: tx.at }))
      expect(yield* owed).toEqual([])
      const notice = yield* noticeOf(id, lineCto)
      expect(notice.facts["text"]).toMatch(/^Check both clocks\. x+/)
      expect(notice.facts["text"]).toContain(`pending/${id}.md`)
      expect(yield* list(writer, true)).toMatchObject([{ state: "dropped", text: long }])
    }).pipe(Effect.provide(team().layer)))

  it.effect("a missing giver or asker leaves one notice for the general CTO", () =>
    Effect.gen(function*() {
      const records = yield* Records
      const first = yield* give(lineCto, researcher)
      const second = yield* give(researcher, researcher)
      yield* changeLine("core")
      const { value } = yield* records.get("research", subject)
      yield* records.write({ by: researcher, message: "Answer", records: [
        { kind: "research", id: subject, rev: value.header.rev, value: { ...value, header: { ...value.header, state: "answered" } } }
      ] })
      expect(yield* owed).toEqual([])
      for (const { id } of [first, second]) expect((yield* noticeOf(id, cto)).facts).toMatchObject({ holder: researcher, text })
      expect(yield* (yield* Store).rows("outbox", { address: controller })).toEqual([])
    }).pipe(Effect.provide(team(files).layer)))

  it.effect("the operator's CTO is remembered when its last runbook leaves the area", () =>
    Effect.gen(function*() {
      const { id } = yield* give(nights, nights)
      yield* (yield* Records).write({ by: cto, message: "Remove runbook", removes: [{ kind: "runbook", id: "copies", rev: 1 }] })
      expect(yield* owed).toEqual([])
      expect((yield* noticeOf(id, infrastructure)).facts).toMatchObject({ holder: nights, text })
    }).pipe(Effect.provide(team(runbookFile("copies", { cto: infrastructure })).layer)))
})
