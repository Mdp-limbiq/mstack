import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { layerStore } from "../../../test/support/store.ts"
import { deliverRow } from "../../bus/deliver.ts"
import { cto, world, writer } from "../../dsh/supervisor/fixtures/world.ts"
import { giveAll } from "../../dsh/supervisor/give.ts"
import { unread } from "../guidance/now.ts"
import { sinceOf } from "../guidance/since.ts"
import { Address } from "../schema/address.ts"
import { readMessageBody } from "../schema/message-text.ts"
import { longestBody } from "../schema/messages.ts"
import { Store } from "../services/store.ts"
import type { NewMessageOf } from "../services/store.ts"

const controller = Address.make("controller")
const body = { what: "checks.passed", about: "dates", facts: { suite: "quick", count: 5, passed: true, log: null }, line: "All five passed." }
const notice = { from: "supervisor", to: cto, kind: "happened", subject: "dates", body } as const
const send = (message: NewMessageOf<"happened">) => Effect.flatMap(Store, (store) => store.transaction((tx) => tx.send(message)))

it.effect("only the supervisor can state what happened, with a single line and scalar facts inside the message limits", () =>
  Effect.gen(function*() {
    const store = yield* Store
    const refused = (fields: object) => Effect.flip(send({ ...notice, body: { ...body, ...fields } }))
    expect(yield* Effect.flip(send({ ...notice, kind: "old.retired" as never }))).toMatchObject({ rule: "message-schema" })
    expect(yield* Effect.flip(send({ ...notice, from: writer }))).toMatchObject({ rule: "message-route" })
    const key = `sk-ant-api03-${"a1B2".repeat(12)}`
    for (const fields of [{ line: key }, { facts: { detail: key } }, { facts: { api_key: "ab12345678" } }]) {
      const error = yield* refused(fields)
      expect(error).toMatchObject({ rule: "no-key" })
      expect(error.message).not.toContain(key)
    }
    const long = "x".repeat(longestBody)
    for (const fields of [{ line: long }, { facts: { detail: long } }]) {
      expect(yield* refused(fields)).toMatchObject({ rule: "message-too-long" })
    }
    for (const fields of [{ line: "a\nb" }, { facts: { nested: {} } }, { what: "two words" }, { about: "two words" }]) {
      expect(yield* refused(fields)).toMatchObject({ rule: "message-schema" })
    }
    expect(yield* store.rows("event")).toEqual([])
    expect(yield* store.rows("outbox")).toEqual([])
  }).pipe(Effect.provide(layerStore)))

it.effect("delivers the facts and shows the supplied line only to the addressee, without waking for quiet", () => {
  const fixture = world({ opens: true })
  return Effect.gen(function*() {
    yield* setClock()
    const store = yield* Store
    for (const actor of [cto, controller]) {
      yield* store.transaction((tx) => tx.event({ actor, kind: "service.started", subject: actor, data: { name: "test" } }))
    }
    yield* pass("1 second")
    const quiet = { ...body, quiet: true }
    const message = yield* send({ ...notice, body: quiet })
    const row = (yield* store.row("outbox", { message }))!
    yield* store.transaction((tx) => deliverRow(tx, row))
    const [waiting] = yield* store.rows("inbox")
    expect(waiting).toMatchObject({ message, from_address: "supervisor", address: cto, kind: "happened", state: "waiting", wakes: "no" })
    const text = yield* store.readText({ path: waiting!.body_path, sha256: waiting!.body_sha256 })
    expect(yield* Effect.fromResult(readMessageBody("happened", text))).toEqual(quiet)
    yield* giveAll
    expect(fixture.open.size).toBe(0)
    expect(yield* unread({ address: cto }, () => undefined)).toContain(body.line)
    expect((yield* sinceOf({ address: cto, role: "general-cto" }))?.text).toContain(body.line)
    expect(yield* sinceOf({ address: controller, role: "controller" })).toBeUndefined()
    const ownerLine = "For the owner."
    yield* send({ ...notice, to: controller, body: { ...body, line: ownerLine } })
    expect((yield* sinceOf({ address: controller, role: "controller" }))?.text).toContain(ownerLine)
    expect((yield* sinceOf({ address: cto, role: "general-cto" }))?.text).not.toContain(ownerLine)

    yield* pass("1 second")
    const next = yield* send(notice)
    const wake = (yield* store.row("outbox", { message: next }))!
    yield* store.transaction((tx) => deliverRow(tx, wake))
    expect(yield* store.row("inbox", { message: next })).toMatchObject({ wakes: "yes" })
    yield* giveAll
    expect(fixture.open.size).toBe(1)
    expect(yield* store.rows("inbox", { state: "given" })).toHaveLength(2)
  }).pipe(Effect.provide(fixture.layer))
})
