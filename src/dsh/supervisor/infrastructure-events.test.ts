import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { infrastructureState } from "../../../test/support/world.ts"
import { deliverRow } from "../../bus/deliver.ts"
import { layerDuties } from "../../core/duties/index.ts"
import { answersFor, eventId, tellEvent } from "../../core/infrastructure/events.ts"
import type { InfraEvent } from "../../core/infrastructure/events.ts"
import { bringEvents, closeAnswered, openEvents } from "../../core/infrastructure/state.ts"
import { putRecord } from "../../core/records/put.ts"
import { Address } from "../../core/schema/address.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { Day, Time } from "../../core/schema/ids.ts"
import { InfraEventKind } from "../../core/schema/infra-events.ts"
import { readMessageBody } from "../../core/schema/message-text.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { layerUnused, turnEnds, world } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"

const at = Time.make("2026-12-23T12:00:00.000Z")
const due = Day.make("2026-12-23")
const deployment = { environment: "production", result: "Ended", health: null, log: null }
const events: ReadonlyArray<InfraEvent> = ([
  { kind: "trigger.near", subject: "1-launch/db", facts: { measure: "writes", unit: "per second", when: "over", near: 40, full: 60, lead: "", values: [{ at, value: 45 }], reached: "near", next: null } },
  { kind: "credential.due", subject: "MAIL_KEY", facts: { due, how: "Rotate", by: "owner" } },
  { kind: "deploy.finished", subject: "first", facts: deployment },
  { kind: "deploy.failed", subject: "second", facts: deployment },
  { kind: "leak.detected", subject: "unknown", facts: { where: ["Line 3"] } },
  { kind: "provider.notice", subject: "provider", facts: { at, kind: "quota", text: "Low", link: null } },
  { kind: "spend.over", subject: "provider", facts: { month: "2026-12", bill: 20, expected: 10, currency: "USD" } },
  { kind: "restore.due", subject: "restore", facts: { due, last: null, showed: null } },
  { kind: "goal.changed", subject: "project", facts: { was: "One", is: "Two", by: "controller" } }
] as const).map((one) => ({ ...one, id: eventId(one.kind, one.subject, one.facts) }))

it.effect("each infrastructure fact reaches its CTO once and is reminded until acknowledged by id", () => {
  const { asked, goals, layer } = world({ opens: true })
  const team = layerDuties.pipe(Layer.provideMerge(Layer.merge(layerUnused, layer)))
  return Effect.gen(function*() {
    yield* setClock(at)
    const store = yield* Store
    expect(yield* bringEvents(events)).toEqual(events)
    expect(yield* bringEvents(events)).toEqual([])
    const sent = yield* store.rows("outbox")
    expect(sent.map(({ kind }) => kind).sort()).toEqual([...InfraEventKind.literals].sort())
    for (const row of sent) {
      const { address, body_path, body_sha256, kind, subject, wakes } = row
      const event = events.find((one) => one.kind === kind)!
      expect([address, subject, wakes]).toEqual([answersFor, event.subject, "yes"])
      const body = yield* store.readText({ path: body_path, sha256: body_sha256 })
      expect(yield* Effect.fromResult(readMessageBody(kind, body))).toEqual({ event: event.id, ...event.facts })
      yield* store.transaction((tx) => deliverRow(tx, row))
      yield* store.transaction((tx) => deliverRow(tx, row))
    }
    expect((yield* store.rows("inbox", { address: Address.make("general-cto"), wakes: "no" })).map(({ kind }) => kind).sort())
      .toEqual(["deploy.failed", "leak.detected", "spend.over"])
    yield* giveAll
    yield* giveAll
    const session = (yield* store.row("session", { address: answersFor }))!.id
    expect(asked).toHaveLength(2)
    for (const { id } of events) expect(asked[1]!.split(id)).toHaveLength(2)

    const write = (rev: number, more: object) => putRecord({
      kind: "infrastructure-state", id: "", rev, text: `---\n${printYaml({ format: "2.0", ...more })}---\nThe database moved.\n`,
      caller: { _tag: "Role", role: "infrastructure-cto", address: answersFor, session }
    })
    yield* write(1, {})
    yield* turnEnds(answersFor, { _tag: "Ended" })
    const tasks = (yield* giveAll).filter(({ duty }) => duty.kind === "infrastructure")
    expect(tasks).toHaveLength(events.length)
    expect(yield* store.rows("inbox", { given_to: session, state: "done" })).toHaveLength(events.length)
    for (const { id } of events) expect(goals.get(session)?.text.split(id)).toHaveLength(2)
    expect(yield* store.rows("outbox")).toHaveLength(events.length)

    const ids = events.map(({ id }) => id)
    yield* write(2, { answered: ids.slice(1) })
    expect((yield* openEvents).map(({ event }) => event.id)).toEqual([ids[0]])
    yield* write(3, { answered: [ids[0]] })
    yield* turnEnds(answersFor, { _tag: "Ended" })
    expect(goals.has(session)).toBe(false)
    expect((yield* giveAll).filter(({ duty }) => duty.kind === "infrastructure")).toEqual([])
    expect(yield* store.rows("infra_event", { answered_at: null })).toEqual([])
    expect(yield* store.rows("outbox")).toHaveLength(events.length)
  }).pipe(Effect.provide(team))
})

it.effect("recovers 2.0.3 answers and bare ids after a cut or a rebuild, leaving every other event open", () => {
  const old = events[1]!
  const next = events[2]!
  const waiting = events[3]!
  const files = { "infrastructure/state.md": infrastructureState({ answered: [{ event: old.id, did: "Rotated" }] }) }
  const { layer } = world({ opens: true, records: { files } })
  return Effect.gen(function*() {
    const store = yield* Store
    const records = yield* Records
    const all = [old, next, waiting]
    // The 2.0.3 commit reached the records before the process stopped.
    yield* store.transaction((tx) => Effect.forEach(all, (event) => tellEvent(tx, event)))
    yield* closeAnswered
    expect(yield* store.row("infra_event", { id: old.id })).toMatchObject({ answered_at: expect.any(String), did: "Rotated" })
    expect(yield* store.rows("infra_event", { answered_at: null })).toHaveLength(2)

    const caller = { _tag: "Role", role: "infrastructure-cto", address: answersFor, session: old.id } as const
    const order = { kind: "infrastructure-state", id: "", rev: 1, caller, text: infrastructureState({ answered: [next.id] }) } as const
    expect(yield* Effect.flip(putRecord({ ...order, caller: { ...caller, role: "general-cto", address: "general-cto" } }))).toMatchObject({ rule: "not-your-record" })
    expect(yield* Effect.flip(putRecord({ ...order, text: order.text + "ghp_" + "ab34".repeat(9) }))).toMatchObject({ rule: "no-key" })
    expect(yield* Effect.flip(putRecord({ ...order, rev: 0 }))).toMatchObject({ rule: "other-rev" })
    expect(yield* store.rows("infra_event", { answered_at: null })).toHaveLength(2)

    yield* putRecord(order)
    yield* putRecord({ ...order, rev: 2, text: infrastructureState({ answered: "still checking", moves: "later", stage: "pilot" }) })
    yield* records.write({
      by: "general-cto", message: "Refer to an event",
      log: [{ at, actor: Address.make("general-cto"), subject: waiting.subject, decision: "Wait", why: "Still open", evidence: `event ${waiting.id}` }]
    })
    yield* store.transaction((tx) => Effect.forEach(["infra_event", "outbox"] as const, (name) => tx.remove(name, {})))
    expect(yield* bringEvents([...all, ...all])).toEqual([waiting])
    expect(yield* store.row("infra_event", { id: old.id })).toMatchObject({ answered_at: expect.any(String), did: "Rotated" })
    expect(yield* store.row("infra_event", { id: next.id })).toMatchObject({ answered_at: expect.any(String), did: null })
    expect((yield* openEvents).map(({ event }) => event)).toEqual([waiting])
    expect(yield* store.rows("outbox")).toMatchObject([{ address: answersFor, kind: waiting.kind }])
  }).pipe(Effect.provide(Layer.merge(layerUnused, layer)))
})
