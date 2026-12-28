import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock, someDay } from "../../../test/support/clock.ts"
import { itemFile, requestFile } from "../../programs/owner-side/fixtures/desk.ts"
import { Address } from "../schema/address.ts"
import { Store } from "../services/store.ts"
import { byHours, byShare, change, layerTeam, limited, opens, other, teamFiles, week } from "./fixtures/team.ts"
import { availableItems, heldFor, itemsHeld, readHeld } from "./held.ts"
import type { About, Held } from "./held.ts"

const about = (address: string, subject: string, more: Partial<About> = {}): About => ({ address: Address.make(address), subject, ...more })
const why = (one: Held | undefined) => one?.why
const night = "2026-12-23T23:00:00.000Z"
const two = opens(change("dates", "WEB-001"), change("totals", "WEB-002"))

describe("what a limit covers", () => {
  it.effect("the request, its items and their changes, with their pieces, and nothing of another request", () =>
    Effect.gen(function*() {
      yield* setClock(night)
      yield* two
      yield* opens(change("one-piece", null, { into: "dates" as never }), change("docs", null))
      const held = yield* readHeld()
      const its = [
        about("general-cto", limited), about("line-cto/web", "WEB-001"), about("writer/dates", "dates"), about("reviewer/dates", "dates"),
        about("line-cto/web", "dates"), about("writer/one-piece", "one-piece"), about("line-cto/web", "a question", { change: "dates" })
      ]
      assert.deepStrictEqual(its.map((one) => held(one)?.request), its.map(() => limited as never))
      const others = [about("general-cto", other), about("writer/totals", "totals"), about("line-cto/web", "totals"), about("line-cto/web", "WEB-003"), about("documenter", "docs"), about("controller", limited)]
      assert.deepStrictEqual(others.map(held), others.map(() => undefined))
      // Several items at once wait only when none of them can go on
      assert.strictEqual(why(held(about("line-cto/web", "web", { items: ["WEB-001"] }))), "hours")
      assert.isUndefined(held(about("line-cto/web", "web", { items: ["WEB-001", "WEB-003"] })))
      assert.isUndefined(held(about("line-cto/web", "web", { items: [] })))
    }).pipe(Effect.provide(layerTeam(teamFiles(byHours)))))

  it.effect("a message of who works in one of its changes, the answer to a question of it, and what passed up to a role of the team", () =>
    Effect.gen(function*() {
      yield* setClock(night)
      yield* two
      const store = yield* Store
      const cto = Address.make("general-cto")
      const asks = (from: string, subject: string) =>
        store.transaction((tx) => tx.send({ kind: "question", from: Address.make(from), to: cto, subject, body: { text: "Which one?" } } as never))
      yield* asks("writer/dates", "format")
      yield* asks("line-cto/web", "WEB-001")
      yield* asks("writer/totals", "sum")
      const held = yield* readHeld()
      const questions = yield* store.rows("outbox", { kind: "question" })
      const isHeld = (subject: string) => held(about("general-cto", questions.find((one) => one.subject === subject)!.message)) !== undefined
      assert.deepStrictEqual(["format", "WEB-001", "sum"].map(isHeld), [true, true, false])
      assert.isDefined(held(about("general-cto", "word", { from_address: Address.make("reviewer/dates") })))
      assert.isUndefined(held(about("general-cto", "word", { from_address: "supervisor" })))
      assert.isDefined(held(about("writer/dates", "dates", { passed_to: cto })))
      // The chat of the owner starts no turn of the team
      assert.isUndefined(held(about("general-cto", limited, { passed_to: Address.make("controller") })))
    }).pipe(Effect.provide(layerTeam(teamFiles(byHours)))))

  it.effect("of a duty about several items, only the ones of its request, and the rest goes on", () =>
    Effect.gen(function*() {
      yield* setClock(night)
      const held = yield* readHeld()
      const address = Address.make("general-cto")
      const items = (...names: ReadonlyArray<string>) => names.map((item) => ({ item, waits_for: ["x"] }))
      assert.deepStrictEqual(availableItems(held, address, items("WEB-001", "WEB-003")), items("WEB-003"))
      assert.deepStrictEqual(availableItems(held, address, items("WEB-001")), [])
      assert.isUndefined(held({ address, subject: "WEB-003" }))
      assert.strictEqual(why(held({ address, subject: "WEB-001" })), "hours")
      assert.deepStrictEqual(availableItems(held, address, items("WEB-001", "WEB-002")), items("WEB-002"))
      // A milestone is closed whole
      assert.isUndefined(held({ address, subject: "m1", items: ["WEB-001", "WEB-002"] }))
      assert.strictEqual(why(held({ address, subject: "m1", items: ["WEB-001"] })), "hours")
      assert.deepStrictEqual((yield* heldFor(held, address)).map(({ request }) => request), [limited as never])
    }).pipe(Effect.provide(layerTeam(teamFiles(byHours)))))

  it.effect("its items that nobody opened, until somebody does", () =>
    Effect.gen(function*() {
      yield* setClock(night)
      assert.deepStrictEqual([...(yield* itemsHeld).keys()], ["WEB-001"])
      yield* two
      assert.deepStrictEqual([...(yield* itemsHeld).keys()], [])
    }).pipe(Effect.provide(layerTeam(teamFiles(byHours)))))

  it.effect("an item that says its request itself is of that one, although another one lists it", () =>
    Effect.gen(function*() {
      yield* setClock(night)
      const held = yield* readHeld()
      assert.isUndefined(held(about("line-cto/web", "WEB-001")))
      assert.isDefined(held(about("line-cto/web", "WEB-004")))
    }).pipe(Effect.provide(layerTeam(teamFiles(byHours, {
      "backlog/WEB-001.md": itemFile("WEB-001", { request: other }),
      "backlog/WEB-004.md": itemFile("WEB-004", { request: limited })
    })))))

  it.effect("a draft, one that ended and a limit that was not confirmed hold nothing", () =>
    Effect.gen(function*() {
      yield* setClock(night)
      const held = yield* readHeld()
      for (const id of ["2026-12-22-uno", "2026-12-22-dos", other]) assert.isUndefined(held(about("general-cto", id)), id)
    }).pipe(Effect.provide(layerTeam(teamFiles(null, {
      "requests/2026-12-22-uno.md": requestFile({ limit: byHours }),
      "requests/2026-12-22-dos.md": requestFile({ state: "accepted", items: ["WEB-001"], evidence: ["it runs"], tried: "it runs", limit: byHours }),
      [`requests/${other}.md`]: requestFile({ state: "taken", items: ["WEB-002"], limit_draft: byHours })
    })))))
})

describe("when it holds", () => {
  it.effect("by its hours, until the second one", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* two
      const at = (time: string) => Effect.map(readHeld(Date.parse(time)), (held) => held(about("writer/dates", "dates")))
      assert.isUndefined(yield* at(someDay))
      const held = yield* at(night)
      assert.deepInclude(held, { request: limited as never, words: byHours.words, why: "hours", until: "2026-12-24T08:00:00.000Z" as never })
      assert.isUndefined(yield* at("2026-12-24T08:00:00.000Z"))
    }).pipe(Effect.provide(layerTeam(teamFiles(byHours)))))

  it.effect("by the share of the plan of the role, and not for one that works with a key", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* two
      const writer = about("writer/dates", "dates")
      assert.strictEqual(why((yield* readHeld())(writer)), "not read")
      yield* week(49)
      assert.isUndefined((yield* readHeld())(writer))
      yield* week(50)
      const held = yield* readHeld()
      assert.deepInclude(held(writer), { why: "share", account: "plan-1" as never, until: "2026-12-27T10:00:00.000Z" as never })
      assert.isUndefined(held(about("reviewer/dates", "dates")))
      assert.isUndefined(held(about("writer/totals", "totals")))
      assert.isUndefined((yield* readHeld(Date.parse("2026-12-27T10:00:00.000Z")))(writer))
      yield* week(1, { read_at: "2026-12-23T10:00:00.000Z" as never, error: "it did not answer" })
      assert.deepInclude((yield* readHeld())(writer), { why: "not read", until: undefined, error: "it did not answer" })
    }).pipe(Effect.provide(layerTeam(teamFiles(byShare)))))
})
