import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import type { Address } from "../../core/schema/address.ts"
import { targetText } from "../../core/architectures/fixtures/method.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { AccountId, Effort, TreeKey, Uuid } from "../../core/schema/ids.ts"
import type { FlagRow, IntentKind } from "../../core/schema/tables/index.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { rebuild } from "../../core/program/contracts/rebuild.ts"
import { recordsOf } from "../../core/tree/fixtures/shop.ts"
import { AtWork } from "./at-work.ts"
import { Finish, layerFinish } from "./finish.ts"
import { arrives, cto, dates, duty, lineCto, openChange, reviewer, world, writer } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"
import type { Host } from "./host.ts"
import { recover } from "./recover.ts"

const uuid = (digit: number) => Uuid.make(`${String(digit).repeat(8)}-0000-4000-8000-000000000000`)

const session = (id: Uuid, over: object = {}) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.insert("session", {
        id, address: writer, role: "writer", change: dates, account: AccountId.make("main"), model: "model-a", effort: Effort.make("high"),
        workspace: "/a/folder", wanted: "run", state: "busy", dsh_session: id, brief_path: "texts/a", brief_sha256: "a".repeat(64) as never,
        turn: 1, tokens: 0, last_seen_at: tx.at, end_reason: null, ...over
      } as never)))

describe("what was going on when dsh ended", () => {
  it.effect("each intent is finished by its own piece, and one that cannot be is said and holds no other", () => {
    const { layer, said } = world({ opens: true })
    const did: Array<string> = []
    const finish = Layer.effect(Finish, Effect.map(Store, (store) => {
      const its = (kind: IntentKind) => ({ id, subject }: { readonly id: Uuid; readonly subject: string }) =>
        Effect.gen(function*() {
          did.push(`${kind} ${subject}`)
          if (kind === "open") return yield* new Unavailable({ needs: "git", says: "the disk is full" })
          yield* store.transaction((tx) => tx.settle(id))
        })
      return { open: its("open"), publish: its("publish") }
    }))
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* store.transaction((tx) => tx.intend({ kind: "open", subject: "dates", data: {} }))
      yield* store.transaction((tx) => tx.intend({ kind: "publish", subject: "b-0001", data: {} }))
      // Its own program ends it
      yield* store.transaction((tx) => tx.intend({ kind: "account", subject: "main", data: {} }))
      yield* recover
      expect(did.sort()).toEqual(["open dates", "publish b-0001"])
      expect((yield* store.rows("intent", { done_at: null })).map(({ kind }) => kind).sort()).toEqual(["account", "open"])
      expect(yield* store.rows("outbox", { kind: "flag" })).toMatchObject([{ address: cto, subject: "dates" }])
      expect(said.join("\n")).toContain("the disk is full")
      yield* recover
      expect(yield* store.rows("outbox", { kind: "flag" })).toHaveLength(1)
    }).pipe(Effect.provide(Layer.provideMerge(finish, layer)))
  })

  it.effect("a move between stages and a reading of production are finished with what mstack has for them", () => {
    const { layer, said } = world({ opens: true, records: { files: { "architecture/target.md": targetText({ rev: 1, from: "2026-12-20-target", stage: "2-growth" }) } } })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* store.transaction((tx) =>
        Effect.gen(function*() {
          yield* tx.insert("infra_event", { id: uuid(3), kind: "trigger.near", subject: "1-launch/writes", facts: {}, at: tx.at, answered_at: null, did: null })
          yield* tx.intend({ kind: "infrastructure", subject: "2-growth", data: { left: "1-launch" } })
          yield* tx.intend({ kind: "infrastructure", subject: "read", data: {} })
        }))
      yield* recover
      expect(yield* store.rows("infra_event")).toMatchObject([{ did: "The project moved to `2-growth`" }])
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
      expect(said.join("\n")).toContain("the infrastructure of 2-growth was cut halfway, and it is finished")
    }).pipe(Effect.provide(Layer.provideMerge(layerFinish(), layer as Layer.Layer<Host, unknown>)))
  })

  it.effect("a release that was cut before its record is over", () => {
    const { layer, said } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* store.transaction((tx) => tx.intend({ kind: "release", subject: "2026-12-23-production", data: { does: "propose" } }))
      yield* recover
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
      expect(yield* store.rows("outbox")).toEqual([])
      expect(said.join("\n")).toContain("the release of 2026-12-23-production was cut halfway, and it is finished")
    }).pipe(Effect.provide(Layer.provideMerge(layerFinish(), layer as Layer.Layer<Host, unknown>)))
  })

  it.effect("a turn is cut and its messages wait again, checks are interrupted, and a session that was opening ends", () => {
    const { layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* session(uuid(1))
      yield* session(uuid(2), { address: reviewer, role: "reviewer", state: "starting", dsh_session: null })
      yield* arrives("Write it", "yes", { address: writer })
      yield* store.transaction((tx) =>
        Effect.gen(function*() {
          yield* tx.update("inbox", {}, { state: "given", given_to: uuid(1) })
          yield* tx.insert("check_result", {
            tree_key: TreeKey.make("1".repeat(64)), suite: "quick", attempt: 1, asked_by: "supervisor" as never, state: "running", exit_code: null,
            log_path: "/a", seconds: null, started_at: tx.at, ended_at: null
          })
        }))
      yield* recover
      expect((yield* store.rows("session", {}, { order: ["id"] })).map(({ end_reason, state }) => [state, end_reason])).toEqual([
        ["idle", "cut"],
        ["ended", "dsh ended while it was opened"]
      ])
      expect(yield* store.rows("inbox")).toMatchObject([{ state: "waiting", given_to: null, attempts: 1 }])
      expect(yield* store.rows("check_result")).toMatchObject([{ state: "interrupted" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("returns a given message even when the project settings cannot be read", () => {
    const { layer } = world({ opens: true, records: { mstackYaml: { base: "" } } })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* arrives("Write it", "yes", { address: writer })
      yield* store.transaction((tx) => tx.update("inbox", {}, { state: "given", given_to: uuid(1) }))
      yield* recover
      expect(yield* store.rows("inbox")).toMatchObject([{ state: "waiting", given_to: null, attempts: 1 }])
      expect(yield* store.rows("outbox", { kind: "flag", subject: "supervisor" })).toHaveLength(1)
    }).pipe(Effect.provide(layer))
  })

  it.effect("the folders of the roles are repaired, although another step fails", () => {
    const { folders, layer } = world({ opens: true, records: { files: { "changes/broken.md": "this is no record" } } })
    return Effect.gen(function*() {
      yield* setClock()
      yield* recover
      expect(folders).toEqual(["repair"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("a session that takes dsh down twice, less than a minute after it came back, does not come back again", () => {
    const its = { ...duty, address: writer }
    const { layer } = world({ opens: true, owed: [its] })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      const comesBack = (lasts: "20 seconds" | "2 minutes") =>
        Effect.gen(function*() {
          yield* store.transaction((tx) =>
            Effect.gen(function*() {
              yield* tx.update("session", { id: uuid(1) }, { state: "busy" })
              yield* tx.event({ actor: "supervisor", kind: "session.resumed", subject: writer, data: { session: uuid(1), address: writer } })
            }))
          yield* pass(lasts)
          yield* store.transaction((tx) =>
            tx.put("service", { name: "dsh", port: null, pid: 1, pid_started_at: "a", seen_at: tx.at }))
          yield* recover
          return (yield* store.row("session", { id: uuid(1) }))?.state
        })
      yield* session(uuid(1))
      expect(yield* comesBack("20 seconds")).toBe("idle")
      // One that lasted starts the count again
      expect(yield* comesBack("2 minutes")).toBe("idle")
      expect(yield* comesBack("20 seconds")).toBe("idle")
      expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toEqual([])
      expect(yield* comesBack("20 seconds")).toBe("ended")
      expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toMatchObject([{ address: lineCto, subject: its.subject }])
    }).pipe(Effect.provide(layer))
  })

  /** dsh starts, gives what there is, and is gone ten seconds later. What it had in memory is gone with it. */
  const oneLife = (one: ReturnType<typeof world>) =>
    Effect.gen(function*() {
      const store = yield* Store
      const atWork = yield* AtWork
      one.open.clear()
      for (const memory of [atWork.rests, atWork.well, atWork.goals]) memory.clear()
      yield* recover
      yield* Effect.exit(giveAll)
      yield* pass("10 seconds")
      yield* store.transaction((tx) => tx.put("service", { name: "dsh", port: null, pid: 1, pid_started_at: "a", seen_at: tx.at }))
    })

  it.effect("a session that takes dsh down while it comes back, before any turn, does not come back a third time", () => {
    const its = { ...duty, address: writer }
    const kills = { now: "resume" as "resume" | "nothing" }
    const one = world({ opens: true, owed: [its], kills })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* session(uuid(1), { state: "idle" })
      // It was only there each time, and it is not the one
      yield* session(uuid(2), { address: reviewer, role: "reviewer" })
      yield* arrives("Write it", "yes", { address: writer })
      yield* pass("1 minute")
      yield* oneLife(one)
      yield* oneLife(one)
      expect(one.asked).toEqual(["resume", "resume"])
      expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toEqual([])
      yield* recover
      expect(yield* store.row("session", { id: uuid(1) })).toMatchObject({ state: "ended", end_reason: expect.stringContaining("ended twice") })
      expect(yield* store.row("session", { id: uuid(2) })).toMatchObject({ state: "idle" })
      expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toMatchObject([{ address: lineCto, subject: its.subject }])
      yield* giveAll
      expect(one.asked.filter((what) => what === "resume")).toHaveLength(2)
    }).pipe(Effect.provide(one.layer))
  })

  it.effect("one that came back long before, and had no turn since, does not hide the one that takes dsh down", () => {
    const its = { ...duty, address: writer }
    const { layer } = world({ opens: true, owed: [its] })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      const back = (id: Uuid, address: Address) =>
        store.transaction((tx) => tx.event({ actor: "supervisor", kind: "session.resumed", subject: address, data: { session: id, address } }))
      yield* session(uuid(1))
      yield* session(uuid(2), { address: cto, role: "general-cto", change: null, state: "idle" })
      yield* back(uuid(2), cto)
      yield* pass("5 minutes")
      const states: Array<string | undefined> = []
      for (let time = 0; time < 2; time++) {
        yield* back(uuid(1), writer)
        yield* pass("1 second")
        yield* store.transaction((tx) => tx.update("session", { id: uuid(1) }, { state: "busy", last_seen_at: tx.at }))
        yield* pass("10 seconds")
        yield* store.transaction((tx) => tx.put("service", { name: "dsh", port: null, pid: 1, pid_started_at: "a", seen_at: tx.at }))
        yield* recover
        states.push((yield* store.row("session", { id: uuid(1) }))?.state)
      }
      expect(states).toEqual(["idle", "ended"])
      expect(yield* store.row("session", { id: uuid(2) })).toMatchObject({ state: "idle" })
      expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toMatchObject([{ address: lineCto, subject: its.subject }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("a session that had a turn after it came back is not the one that took dsh down while it was idle", () => {
    const { layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* session(uuid(1), { state: "idle" })
      for (let time = 0; time < 3; time++) {
        yield* pass("1 minute")
        yield* store.transaction((tx) =>
          tx.event({ actor: "supervisor", kind: "session.resumed", subject: writer, data: { session: uuid(1), address: writer } }))
        yield* pass("10 seconds")
        yield* store.transaction((tx) =>
          Effect.andThen(
            tx.update("session", { id: uuid(1) }, { last_seen_at: tx.at }),
            tx.put("service", { name: "dsh", port: null, pid: 1, pid_started_at: "a", seen_at: tx.at })
          ))
        yield* recover
      }
      expect(yield* store.row("session", { id: uuid(1) })).toMatchObject({ state: "idle" })
      expect(yield* store.rows("event", { kind: "session.fell" })).toEqual([])
    }).pipe(Effect.provide(layer))
  })

  it.effect("waits for the configured number of crashes opening a session before passing up its duty", () => {
    const one = world({ opens: true, owed: [{ ...duty, address: writer }], kills: { now: "open" } })
    // Only the package can change this threshold now. Exercise the counter independently of the project schema.
    const three = Effect.updateService(Records, (records) => ({
      ...records, settings: Effect.map(records.settings, (one) => ({ ...one, duties: { ...one.duties, opening_failures: 3 } }))
    }))
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* arrives("Write it", "yes", { address: writer })
      for (let i = 0; i < 3; i++) yield* oneLife(one)
      expect(one.asked).toEqual(["open", "open", "open"])
      expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toEqual([])
      yield* recover
      expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toMatchObject([{ address: lineCto, subject: duty.subject }])
    }).pipe(three, Effect.provide(one.layer))
  })

  it.effect("an address whose new session takes dsh down twice is not opened a third time for what it had", () => {
    const its = { ...duty, address: writer }
    const kills = { now: "open" as "open" | "nothing" }
    const one = world({ opens: true, owed: [its], kills })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* arrives("Write it", "yes", { address: writer })
      yield* oneLife(one)
      yield* oneLife(one)
      expect(one.asked).toEqual(["open", "open"])
      yield* recover
      expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toMatchObject([{ address: lineCto, subject: its.subject }])
      expect(yield* store.rows("outbox", { kind: "flag", subject: writer })).toMatchObject([{ address: lineCto }])
      expect(yield* store.rows("inbox", { address: writer, state: "waiting" })).toEqual([])
      // The CTO gives it something again, and it counts from the start
      kills.now = "nothing"
      yield* arrives("Try again", "yes", { address: writer })
      yield* giveAll
      expect(yield* store.row("session", { address: writer, state: { not: "ended" } })).toMatchObject({ state: "busy" })
    }).pipe(Effect.provide(one.layer))
  })

  it.effect("a change that is only in the store, or only in the records, is a flag", () => {
    const { layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* recover
      const [flag] = yield* store.rows("flag")
      expect(yield* store.readText({ path: flag!.text_path, sha256: flag!.text_sha256 })).toContain("The store has the change `dates` open")
      yield* recover
      expect(yield* store.rows("flag")).toHaveLength(1)
    }).pipe(Effect.provide(layer))
  })
  it.effect("one that the store lost is told to who can run `rebuild`, and its CTO reads that it is not a command of its own", () => {
    const { layer } = world({ opens: true, records: { files: { "changes/dates.md": recordsOf("dates")["changes/dates.md"]! } } })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* recover
      yield* recover
      const [flag, ...more] = yield* store.rows("outbox", { kind: "flag" })
      expect(more).toEqual([])
      expect(flag).toMatchObject({ address: cto, subject: "dates" })
      const { who } = rebuild.forms.only
      const [{ text_path: path, text_sha256: sha256 }] = (yield* store.rows("flag")) as [FlagRow]
      const text = yield* store.readText({ path, sha256 })
      expect(text).toContain("the store does not have it")
      expect(text).toContain(`Only the ${who.join(" or the ")} can run it`)
      const notices = yield* store.rows("outbox", { kind: "notice" })
      expect(notices).toMatchObject([{ address: "controller" }])
      const { value } = yield* (yield* Records).get("notice", notices[0]!.subject)
      expect(value.header.kind).toBe("stopped")
      expect(value.before).toContain("`dates`")
      expect(value.before).toContain("mstack rebuild")
    }).pipe(Effect.provide(layer))
  })

  const lost = { opens: true, records: { files: { "changes/dates.md": recordsOf("dates")["changes/dates.md"]! } } }

  it.effect("one that is lost again after a `rebuild` is told again to who can run it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* recover
      const [first] = yield* store.rows("outbox", { kind: "notice" })
      yield* store.transaction((tx) => Effect.andThen(tx.remove("flag", {}), tx.remove("outbox", {})))
      yield* pass("20 days")
      yield* recover
      yield* recover
      const [second, ...more] = yield* store.rows("outbox", { kind: "notice" })
      expect(more).toEqual([])
      expect(second!.subject).not.toBe(first!.subject)
    }).pipe(Effect.provide(world(lost).layer)))

  it.effect("the flag is first, and a start that was cut before the notice leaves it to the next one", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const records = yield* Records
      const count = Effect.all([Effect.map(store.rows("flag"), ({ length }) => length), Effect.map(store.rows("outbox", { kind: "notice" }), ({ length }) => length)])
      const killed = new Unavailable({ needs: "the records", says: "it was killed here" })
      yield* recover.pipe(Effect.provideService(Records, { ...records, write: () => Effect.fail(killed) }))
      expect(yield* count).toEqual([1, 0])
      yield* pass("1 hour")
      yield* recover
      expect(yield* count).toEqual([1, 1])
    }).pipe(Effect.provide(world(lost).layer)))
})
