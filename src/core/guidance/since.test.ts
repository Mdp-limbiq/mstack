import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import type { ProjectWrites } from "../services/store.ts"
import { askFile } from "../product/fixtures/files.ts"
import { put } from "../telemetry/fixtures/rows.ts"
import { Guidance } from "../services/guidance.ts"
import { Store } from "../services/store.ts"
import { address, at, changeFile, facturas, itemFile } from "./fixtures/facturas.ts"

const sinceIn = (text: string) => /\*\*Since your last turn\*\*\n([\s\S]*?)\n\n\*\*Now\*\*/.exec(text)?.[1]?.split("\n")
const since = (who: string) => Effect.flatMap(Guidance, (one) => Effect.map(one.brief(address(who), new Set()), ({ text }) => sinceIn(text)))

const layer = () =>
  facturas({ records: { ...changeFile("invoice-dates"), ...itemFile("WEB-014", "The date of an invoice"), ...changeFile("orphan", { item: null }), ...askFile("2026-12-23-prueba", "La prueba", { for: "trial", milestone: "m1" }) } })

const write = (what: (tx: ProjectWrites) => Effect.Effect<unknown, any>) =>
  Effect.gen(function*() {
    yield* (yield* Store).transaction(what)
    yield* TestClock.adjust("1 minute")
  })

/** What an address did: what comes after is news to it. */
const did = (who: string) => write((tx) => tx.event({ actor: who, kind: "message.done" as never, subject: "x", data: {} as never }))

const merged = (tx: ProjectWrites, name: string, to: string, copy?: string) =>
  tx.send({
    kind: "change.merged",
    from: "supervisor",
    to: address(to),
    ...(copy === undefined ? {} : { copy_to: address(copy) }),
    subject: name,
    body: { commit: "1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d", ready: [], overlaps: [] }
  } as never)

const start = TestClock.setTime(new Date(at("09:00")).getTime())

describe("since the last turn", () => {
  it.effect("says nothing to who never had one", () =>
    Effect.gen(function*() {
      yield* start
      yield* write((tx) => merged(tx, "invoice-dates", "line-cto/web"))
      assert.isUndefined(yield* since("line-cto/web"))
    }).pipe(Effect.provide(layer())))

  it.effect("says to a CTO only what was sent or copied to it, the newest first", () =>
    Effect.gen(function*() {
      yield* start
      yield* write((tx) => merged(tx, "too-old", "line-cto/web"))
      yield* did("line-cto/web")
      yield* write((tx) => merged(tx, "invoice-dates", "line-cto/web"))
      yield* write((tx) => merged(tx, "of-another", "line-cto/api"))
      yield* write((tx) => tx.event({ actor: "supervisor", kind: "account.spent", subject: "main", data: { account: "main" as never, code: null } }))
      assert.deepStrictEqual(yield* since("line-cto/web"), ["- The account `main` ran out of quota.", "- `invoice-dates` merged."])
    }).pipe(Effect.provide(layer())))

  it.effect("names the low account for a role and leaves its name out of the owner's brief", () =>
    Effect.gen(function*() {
      yield* start
      yield* did("line-cto/web")
      yield* did("controller")
      yield* write((tx) => tx.event({ actor: "supervisor", kind: "account.low", subject: "main", data: { account: "main" as never, window: "week", left_percent: 2, resets_at: null } }))
      assert.deepStrictEqual(yield* since("line-cto/web"), ["- The account `main` has little quota left."])
      assert.deepStrictEqual(yield* since("controller"), ["- An account has little quota left."])
    }).pipe(Effect.provide(layer())))

  it.effect("says to who asked the product role that it answered", () =>
    Effect.gen(function*() {
      yield* start
      yield* did("line-cto/web")
      yield* write((tx) =>
        tx.send({
          kind: "product.answered",
          from: address("product/2026-12-23-menu"),
          to: address("line-cto/web"),
          subject: "2026-12-23-menu",
          body: { answer: "Las cantidades" }
        } as never))
      assert.deepStrictEqual(yield* since("line-cto/web"), ["- The product role answered `2026-12-23-menu`."])
    }).pipe(Effect.provide(layer())))

  it.effect("says to the general CTO which sheet the owner closed, which one was dropped, and which trial they answered, also when a request has its name", () =>
    Effect.gen(function*() {
      yield* start
      yield* did("general-cto")
      const closes = (subject: string, body: object) =>
        write((tx) => tx.send({ kind: "product.closed", from: address("controller"), to: address("general-cto"), subject, body: { ask: "2026-12-23-cenas", items: [], words: null, ...body } } as never))
      yield* closes("2026-12-23-cenas", { outcome: "closed", words: "Sí, $80" })
      yield* closes("2026-12-23-desayunos", { outcome: "dropped" })
      yield* closes("m1", { ask: "2026-12-23-prueba", outcome: "closed", words: "Me sirve" })
      assert.deepStrictEqual(yield* since("general-cto"), ["- The owner answered the trial of `m1`.", "- `2026-12-23-desayunos` was dropped.", "- The owner closed the sheet for `2026-12-23-cenas`."])
    }).pipe(Effect.provide(layer())))

  it.effect("counts from the end of its turn, and not from what a scout used after it", () =>
    Effect.gen(function*() {
      yield* start
      const session = "00000000-0000-4000-8000-000000000001"
      const uses = (purpose: string) => write((tx) => Effect.flatMap(tx.row("session", { address: address("line-cto/web") }), (row) => tx.insert("usage", {
        session: row?.id ?? session, turn: 1, purpose, account: "main", model: "model-a", role: "line-cto", change: null,
        tokens_in: 1, tokens_cached: 0, tokens_written: 0, tokens_out: 1, searches: 0, at: tx.at
      } as never)))
      yield* put("session", { id: session, address: "line-cto/web", role: "line-cto", change: null, state: "idle" })
      yield* uses("turn")
      yield* write((tx) => merged(tx, "invoice-dates", "line-cto/web"))
      yield* uses("scout")
      assert.deepStrictEqual(yield* since("line-cto/web"), ["- `invoice-dates` merged."])
    }).pipe(Effect.provide(layer())))

  it.effect("says at most ten, and never what it did itself", () =>
    Effect.gen(function*() {
      yield* start
      yield* did("line-cto/web")
      for (let one = 0; one < 12; one++) yield* write((tx) => merged(tx, `change-${one}`, "line-cto/web"))
      const lines = yield* since("line-cto/web")
      assert.lengthOf(lines!, 10)
      assert.strictEqual(lines![0], "- `change-11` merged.")
    }).pipe(Effect.provide(layer())))

  it.effect("has no internal name for the owner's chat", () =>
    Effect.gen(function*() {
      yield* start
      yield* did("controller")
      yield* write((tx) => merged(tx, "invoice-dates", "line-cto/web"))
      yield* write((tx) => merged(tx, "orphan", "line-cto/web"))
      yield* write((tx) => tx.event({ actor: "supervisor", kind: "account.spent", subject: "main", data: { account: "main" as never, code: null } }))
      assert.deepStrictEqual(yield* since("controller"), ["- An account ran out of quota.", "- The date of an invoice merged."])
    }).pipe(Effect.provide(layer())))
})
