import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { pass, setClock } from "../../test/support/clock.ts"
import { startingRecords } from "../../test/support/world.ts"
import { askFile, sheetFile } from "../core/product/fixtures/files.ts"
import { layerPast } from "../core/figures/fixtures/past.ts"
import type { PastWrite } from "../core/figures/fixtures/past.ts"
import { Address, parseAddress } from "../core/schema/address.ts"
import { dutyId } from "../core/schema/duties.ts"
import type { WaitsFor } from "../core/schema/duties.ts"
import { printYaml } from "../core/schema/codec.ts"
import { sha256 } from "../core/schema/hash.ts"
import { AccountId, ChangeName, Count, Positive, Slug, Time, Uuid } from "../core/schema/ids.ts"
import type { TeamRole } from "../core/schema/ids.ts"
import type { ReviewRow, UsePurpose } from "../core/schema/tables/index.ts"
import { Store } from "../core/services/store.ts"
import events from "./events.ts"
import { office } from "./board-page/fixtures/office.ts"
import { act, actOnce, changeRow, decisionFile, desk, generalCto, itemFile, refusal, requestFile } from "./owner-side/fixtures/desk.ts"
import { duty, session } from "./owner-side/fixtures/waits.ts"
import status from "./status.ts"

const started = (name: string) => ({ actor: "supervise", kind: "service.started", subject: name, data: { name } }) as const
const write = (names: ReadonlyArray<string>) =>
  Effect.flatMap(Store, (store) => store.transaction((tx) => Effect.forEach(names, (name) => tx.event(started(name)), { discard: true })))
const subjects = (all: ReadonlyArray<Record<string, any>>) => all.map(({ subject }) => subject as string)

describe("what happened", () => {
  it.effect("gives each event whole, in order, after a position", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* write(["a", "b", "c"])
      const all = yield* act(events, "only", {})
      expect(subjects(all)).toEqual(["a", "b", "c"])
      expect(all[0]).toEqual({ seq: 1, at: "2026-12-23T12:00:00.000Z", ...started("a") })
      expect(subjects(yield* act(events, "only", { since: 1 }, { caller: generalCto }))).toEqual(["b", "c"])
      expect(yield* act(events, "only", { since: 3 })).toEqual([])
    }).pipe(Effect.provide(desk())))

  it.effect("gives all of them when they are more than a page", () =>
    Effect.gen(function*() {
      yield* setClock()
      const names = Array.from({ length: 1001 }, (_, at) => `n-${at}`)
      yield* write(names)
      expect(subjects(yield* act(events, "only", {}))).toEqual(names)
    }).pipe(Effect.provide(desk())))

  it.effect("goes on with what happens later, with none twice and none missing", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* write(["a", "b"])
      const call = { caller: { _tag: "Terminal" }, requestId: Uuid.make(randomUUID()) } as never
      const all = events.handlers.only.run({ since: 1, follow: true } as never, call) as Stream.Stream<{ readonly subject: string }, unknown, Store>
      const reading = yield* Effect.forkChild(Stream.runCollect(Stream.take(all, 4)), { startImmediately: true })
      yield* write(["c"])
      yield* write(["d", "e"])
      expect((yield* Fiber.join(reading)).map(({ subject }) => subject)).toEqual(["b", "c", "d", "e"])
    }).pipe(Effect.provide(desk())))

  it.effect("ends as wrong use with the figures and --follow together", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* Effect.flip(act(events, "only", { stats: true, follow: true }))).toMatchObject({ _tag: "Misused" })
    }).pipe(Effect.provide(desk())))

  it.effect("not-yours: a writer has no use for them", () =>
    Effect.gen(function*() {
      const caller = { _tag: "Role", role: "writer", address: "writer/dates", session: "s-2" } as const
      expect(yield* refusal(events, "only", {}, { caller })).toBe("not-yours")
    }).pipe(Effect.provide(desk())))
})

const day = (hour: string) => Time.make(`2026-12-22T${hour}:00.000Z`)
const prompt = (name: string) => sha256(name)
const ids = { writer: Uuid.make(randomUUID()), reviewer: Uuid.make(randomUUID()), wrong: Uuid.make(randomUUID()) }

const start = (id: Uuid, address: string, its: string) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.event({
        actor: "supervisor",
        kind: "session.started",
        subject: address,
        data: {
          session: id,
          address: Address.make(address),
          role: parseAddress(Address.make(address)).role as TeamRole,
          model: "model-a",
          effort: "high",
          account: AccountId.make("main"),
          prompt_hash: prompt(its)
        }
      })))
const used = (id: Uuid, role: TeamRole, turn: number, at: Time, tokens: readonly [number, number, number, number?], change = "dates", purpose: UsePurpose = "turn") =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.insert("usage", {
        session: id,
        turn: Count.make(turn),
        purpose,
        account: AccountId.make("main"),
        model: "model-a",
        role,
        change: ChangeName.make(change),
        tokens_in: Count.make(tokens[0]),
        tokens_cached: Count.make(tokens[1]),
        tokens_written: Count.make(tokens[3] ?? 0),
        tokens_out: Count.make(tokens[2]),
        searches: 0,
        at
      })))
const reviewed = (round: number, state: ReviewRow["state"], at: Time, change = "dates") =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.insert("review", {
        id: Uuid.make(randomUUID()),
        subject_kind: "change",
        subject: Slug.make(change),
        submission: Positive.make(round),
        architecture_rev: null,
        mode: null,
        point: null,
        round: Positive.make(round),
        scope: "full",
        session: ids.reviewer,
        state,
        text_path: null,
        text_sha256: null,
        at
      })))
const waited = (kind: "write" | "review", role: TeamRole, waits_for: WaitsFor, seconds: number) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) => {
      const duty = dutyId({ kind, subject: "dates" as never, address: Address.make(`${kind === "write" ? "writer" : "reviewer"}/dates`) })
      return tx.event({ actor: "supervisor", kind: "duty.waited", subject: duty, data: { duty, role, waits_for, seconds } })
    }))
const openedBy = (change: string, by: "supervisor" | "line-cto/web") =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) => tx.event({ actor: by, kind: "change.opened", subject: change, data: { change: ChangeName.make(change), by: by as never } })))
const addedWords = (words: number) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) => tx.event({ actor: "writer/dates", kind: "session.words-added", subject: ids.writer, data: { session: ids.writer, words: Count.make(words) } })))

/** One change from 10:00 to 14:00 of the first day, and one that was opened by itself and left at once. */
const aDay = Effect.gen(function*() {
  const store = yield* Store
  yield* setClock(day("10:00"))
  yield* openedBy("dates", "line-cto/web")
  yield* start(ids.writer, "writer/dates", "first text")
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      yield* tx.insert("change", changeRow("dates", { state: "merged", opened_at: day("10:00"), ended_at: day("14:00") }))
      yield* tx.insert("change", changeRow("wrong", { state: "abandoned", opened_at: day("11:00"), ended_at: day("11:30") }))
    })
  )
  yield* session("writer/dates", "main", { id: ids.writer, change: ChangeName.make("dates"), state: "ended", turn: Count.make(2) })
  yield* session("reviewer/dates", "main", { id: ids.reviewer, change: ChangeName.make("dates"), state: "ended", turn: Count.make(1) })
  yield* session("writer/wrong", "main", { id: ids.wrong, change: ChangeName.make("wrong"), state: "ended", turn: Count.make(1) })
  // 10:00 to 10:30, since the session opened
  yield* used(ids.writer, "writer", 1, day("10:30"), [100, 50, 10])
  yield* setClock(day("10:45"))
  yield* start(ids.reviewer, "reviewer/dates", "text of the reviewer")
  // 10:45 to 11:00
  yield* used(ids.reviewer, "reviewer", 1, day("11:00"), [40, 0, 4])
  yield* reviewed(1, "failed", day("11:00"))
  yield* setClock(day("11:00"))
  yield* openedBy("wrong", "supervisor")
  yield* setClock(day("12:00"))
  yield* waited("write", "writer", "account", 3600)
  yield* waited("review", "reviewer", "check", 90)
  yield* waited("review", "reviewer", "check", 30)
  yield* store.transaction((tx) =>
    tx.insert("inbox", {
      message: Uuid.make(randomUUID()),
      address: Address.make("writer/dates"),
      kind: "review.failed",
      subject: "dates" as never,
      from_address: "supervisor",
      reply_to: null,
      wakes: "yes",
      state: "done",
      given_to: ids.writer,
      attempts: Count.make(1),
      body_path: "x",
      body_sha256: sha256("x"),
      at: day("12:00")
    })
  )
  // 12:00 to 12:15, since the message that woke it
  yield* used(ids.writer, "writer", 2, day("12:15"), [200, 100, 20])
  // Its scout is a part of what the change cost, and no turn of its own: nobody worked at that hour
  yield* used(ids.writer, "writer", 2, day("18:00"), [5, 0, 2, 7], "dates", "scout")
  yield* store.transaction((tx) =>
    tx.insert("check_result", {
      tree_key: sha256("tree") as never,
      suite: "full",
      attempt: Positive.make(1),
      asked_by: "supervisor" as never,
      state: "passed",
      exit_code: 0,
      log_path: null,
      seconds: 900,
      started_at: day("12:30"),
      ended_at: day("12:45")
    })
  )
  yield* reviewed(2, "passed", day("13:00"))
  yield* setClock()
})

/** The state in memory, and the records as they were written, hour by hour. */
const withPast = (...writes: ReadonlyArray<PastWrite>) => Layer.provideMerge(layerPast(...writes), desk())

describe("the figures of each day", () => {
  it.effect("has one line for each day, with what moved, waited and cost", () =>
    Effect.gen(function*() {
      yield* aDay
      const [first, second, ...more] = yield* act(events, "only", { stats: true })
      expect(more).toEqual([])
      expect(first).toEqual({
        day: "2026-12-22",
        figures: {
          changes: { opened: 2, merged: 1, abandoned: 1, most_at_once: 2, average_at_once: 1.13 },
          waits: [
            { role: "reviewer", waits_for: "check", count: 2, minutes: 2 },
            { role: "writer", waits_for: "account", count: 1, minutes: 60 }
          ],
          // Of the 14 hours that were left of the day, 1.25 had a turn or the checks. The change could go on from 10:00 to
          // 14:00, but not from 11:30 to 12:00, that was only waiting for quota
          nobody_worked: { hours: 12.75, hours_with_work: 2.25 },
          opened_by_themselves: { opened: 1, abandoned_in_first_turn: 1 },
          prompts: [
            {
              role: "reviewer",
              change_kind: "feature",
              prompt_sha256: prompt("text of the reviewer"),
              first_reviews: 1,
              first_reviews_passed: 0,
              merged: 1,
              tokens_in: 40,
              tokens_cached: 0,
              tokens_written: 0,
              tokens_out: 4
            },
            {
              role: "writer",
              change_kind: "feature",
              prompt_sha256: prompt("first text"),
              first_reviews: 1,
              first_reviews_passed: 0,
              merged: 1,
              tokens_in: 305,
              tokens_cached: 150,
              tokens_written: 7,
              tokens_out: 32
            }
          ]
        }
      })
      expect(second).toEqual({
        day: "2026-12-23",
        figures: {
          changes: { opened: 0, merged: 0, abandoned: 0, most_at_once: 0, average_at_once: 0 },
          waits: [],
          nobody_worked: { hours: 12, hours_with_work: 0 },
          opened_by_themselves: { opened: 0, abandoned_in_first_turn: 0 },
          prompts: []
        }
      })
    }).pipe(Effect.provide(withPast())))

  it.effect("starts at the day of the first event after a position, and says nothing when there is none", () =>
    Effect.gen(function*() {
      yield* aDay
      yield* write(["today"])
      const last = (yield* act(events, "only", {})).at(-1)!
      expect((yield* act(events, "only", { stats: true, since: last["seq"] - 1 })).map(({ day }) => day)).toEqual(["2026-12-23"])
      expect(yield* act(events, "only", { stats: true, since: last["seq"] })).toEqual([])
    }).pipe(Effect.provide(withPast())))

  it.effect("counts the hours of a change that is still open, until now", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* openedBy("open", "line-cto/web")
      yield* (yield* Store).transaction((tx) => tx.insert("change", changeRow("open", { opened_at: Time.make("2026-12-23T12:00:00.000Z") })))
      yield* pass("3 hours")
      const { figures } = yield* actOnce(events, "only", { stats: true })
      expect(figures).toMatchObject({ changes: { most_at_once: 1, average_at_once: 1 }, nobody_worked: { hours: 3, hours_with_work: 3 } })
      // A session that is in a turn works
      yield* start(ids.writer, "writer/open", "x")
      yield* session("writer/open", "main", { id: ids.writer, state: "busy" })
      yield* pass("1 hour")
      expect((yield* actOnce(events, "only", { stats: true }))["figures"].nobody_worked).toEqual({ hours: 3, hours_with_work: 3 })
    }).pipe(Effect.provide(withPast())))

  it.effect("adds the words of a session through the days, and says when they are over 300", () =>
    Effect.gen(function*() {
      yield* setClock(day("10:00"))
      yield* addedWords(200)
      yield* setClock()
      yield* addedWords(60)
      yield* addedWords(50)
      const all = yield* act(events, "only", { stats: true })
      expect(all.map(({ figures }) => figures.hook_words)).toEqual([
        { most_in_a_session: 200, sessions_over_the_limit: 0 },
        { most_in_a_session: 310, sessions_over_the_limit: 1 }
      ])
    }).pipe(Effect.provide(withPast())))

  it.effect("counts a first review that passed, and not the ones after it", () =>
    Effect.gen(function*() {
      yield* setClock(day("10:00"))
      yield* start(ids.writer, "writer/dates", "a text")
      yield* (yield* Store).transaction((tx) => tx.insert("change", changeRow("dates", { opened_at: day("10:00") })))
      yield* session("writer/dates", "main", { id: ids.writer, change: ChangeName.make("dates"), state: "ended" })
      yield* reviewed(1, "passed", day("11:00"))
      yield* reviewed(2, "passed", day("12:00"))
      yield* setClock()
      const [first] = yield* act(events, "only", { stats: true })
      expect(first!["figures"].prompts).toMatchObject([{ role: "writer", prompt_sha256: prompt("a text"), first_reviews: 1, first_reviews_passed: 1 }])
    }).pipe(Effect.provide(withPast())))

  it.effect("does not take a mark for wrong when its writer worked some turns before it gave up", () =>
    Effect.gen(function*() {
      yield* setClock(day("10:00"))
      yield* openedBy("long", "supervisor")
      yield* (yield* Store).transaction((tx) =>
        tx.insert("change", changeRow("long", { state: "abandoned", opened_at: day("10:00"), ended_at: day("15:00") })))
      yield* session("writer/long", "main", { change: ChangeName.make("long"), state: "ended", turn: Count.make(2) })
      yield* setClock()
      const [first] = yield* act(events, "only", { stats: true })
      expect(first!["figures"].opened_by_themselves).toEqual({ opened: 1, abandoned_in_first_turn: 0 })
    }).pipe(Effect.provide(withPast())))
})

const upkeep = (id: string, header: object = {}) => ({ [`backlog/${id}.md`]: itemFile(id, { request: "upkeep", ...header }) })
/** m1 is the active one, and m2 comes later. */
const twoMilestones = {
  "milestones.yaml": printYaml({
    format: "2.0",
    rev: 2,
    milestones: ["m1", "m2"].map((id) => ({ id, title: id, state: "open", done_when: ["Se vio"], evidence: null, lesson: null }))
  })
}
const fromTen = day("10:00")
/** What each day says of the hours with nobody working, when the first thing that happened was at 10:00 of the first one. */
const idle = (then: Effect.Effect<unknown, unknown, any> = Effect.void) =>
  Effect.gen(function*() {
    yield* setClock(fromTen)
    yield* write(["dsh"])
    yield* then
    yield* setClock()
    return (yield* act(events, "only", { stats: true })).map(({ figures }) => figures.nobody_worked.hours_with_work as number)
  })
const waitEnds = (kind: "pending" | "operate" | "write" | "review" | "take-request", subject: string, address: string, waits_for: WaitsFor, hours: number, at: Time) =>
  Effect.gen(function*() {
    yield* setClock(at)
    const its = Address.make(address)
    const id = dutyId({ kind, subject: subject as never, address: its })
    const data = { duty: id, role: parseAddress(its).role as TeamRole, waits_for, seconds: hours * 3600 }
    yield* (yield* Store).transaction((tx) => tx.event({ actor: "supervisor", kind: "duty.waited", subject: id, data }))
  })

describe("the hours when nobody worked and something could start", () => {
  it.effect("are all of them while an item is ready to open, as `status` says it", () =>
    Effect.gen(function*() {
      expect(yield* idle()).toEqual([14, 12])
      expect((yield* act(status, "only", {})).map(({ text }) => text)).toEqual(["next WEB-1: ready to open, «Título de WEB-1»"])
    }).pipe(Effect.provide(Layer.provideMerge(layerPast({ at: day("09:00"), files: upkeep("WEB-1") }), office(upkeep("WEB-1"))))))

  it.effect("start when the item was written, and stop while it was blocked, waited for a question or was for later", () =>
    Effect.gen(function*() {
      // From 12 to 13, from 15 to 16, from 18 to 19 and from 20 to 21
      expect(yield* idle()).toEqual([4, 0])
    }).pipe(Effect.provide(withPast(
      { at: day("12:00"), files: upkeep("WEB-1") },
      { at: day("13:00"), files: upkeep("WEB-1", { state: "blocked", blocked_by: "la clave del banco" }) },
      { at: day("15:00"), files: upkeep("WEB-1") },
      { at: day("16:00"), files: { "decisions/2026-12-22-color.md": decisionFile({ blocks: ["WEB-1"] }) } },
      { at: day("18:00"), files: { "decisions/2026-12-22-color.md": decisionFile({ blocks: ["WEB-1"], state: "withdrawn" }) } },
      { at: day("19:00"), files: upkeep("WEB-1", { milestone: "m2" }) },
      { at: day("20:00"), files: upkeep("WEB-1") },
      { at: day("21:00"), files: { "backlog/WEB-1.md": null } }
    ))))

  it.effect("wait for the active milestone, also when a record was taken out after its list was written", () =>
    Effect.gen(function*() {
      // Only the item without a milestone, from 10 to 11: the ones of m2 wait for m1
      expect(yield* idle()).toEqual([1, 0])
    }).pipe(Effect.provide(withPast(
      { at: day("09:00"), files: { ...upkeep("WEB-1", { milestone: "m2" }), ...upkeep("WEB-3") } },
      { at: day("09:30"), files: twoMilestones },
      { at: day("11:00"), files: { "backlog/WEB-3.md": null } },
      { at: day("12:00"), files: upkeep("WEB-2", { milestone: "m2" }) }
    ))))

  it.effect("wait for the item that goes before", () =>
    Effect.gen(function*() {
      // WEB-1 is ready until 11, and then WEB-2 from 13
      expect(yield* idle()).toEqual([12, 0])
    }).pipe(Effect.provide(withPast(
      { at: day("09:00"), files: { ...upkeep("WEB-1"), ...upkeep("WEB-2", { after: ["WEB-1"] }) } },
      { at: day("11:00"), files: upkeep("WEB-1", { state: "blocked", blocked_by: "la clave" }) },
      { at: day("13:00"), files: upkeep("WEB-1", { state: "done" }) },
      { at: "2026-12-23T00:00:00.000Z", files: upkeep("WEB-2", { state: "dropped" }) }
    ))))

  it.effect("are not of the item while its change is open and waits for the owner", () =>
    Effect.gen(function*() {
      const its = changeRow("dates", { item: "WEB-1" as never, state: "abandoned", opened_at: day("12:00"), ended_at: day("18:00") })
      const hours = yield* idle(Effect.gen(function*() {
        yield* (yield* Store).transaction((tx) => tx.insert("change", its))
        yield* waitEnds("write", "dates", "writer/dates", "owner", 5, day("18:00"))
      }))
      // All less from 13 to 18
      expect(hours).toEqual([9, 12])
    }).pipe(Effect.provide(withPast({ at: day("09:00"), files: upkeep("WEB-1") }))))

  it.effect("are not the ones with no quota for who opens it or writes it, and a reviewer with no quota stops nothing new", () =>
    Effect.gen(function*() {
      const hours = yield* idle(Effect.gen(function*() {
        yield* waitEnds("review", "other", "reviewer/other", "account", 2, day("13:00"))
        yield* waitEnds("pending", "pending/2026-12-22-web", "line-cto/web", "account", 3, day("17:00"))
        yield* duty("pending", "pending/2026-12-22-web", "line-cto/web", { waits_for: "account", waits_since: Time.make("2026-12-23T04:00:00.000Z") })
      }))
      expect(hours).toEqual([11, 4])
    }).pipe(Effect.provide(withPast({ at: day("09:00"), files: upkeep("WEB-1") }))))

  it.effect("are not the ones in which the limit of its request holds it, and the limit of another request holds nothing", () =>
    Effect.gen(function*() {
      const hours = yield* idle(Effect.gen(function*() {
        yield* waitEnds("take-request", "2026-12-20-otro", "general-cto", "limit", 1, day("12:00"))
        yield* waitEnds("take-request", "2026-12-20-fechas", "general-cto", "limit", 3, day("17:00"))
      }))
      expect(hours).toEqual([11, 12])
    }).pipe(Effect.provide(withPast({
      at: day("09:00"),
      files: { ...upkeep("WEB-1", { request: "2026-12-20-fechas" }), "requests/2026-12-20-fechas.md": requestFile({ state: "taken", items: ["WEB-1"] }) }
    }))))

  it.effect("do not have what the supervisor would not open: an item of no milestone, and one of a request that nobody confirmed", () =>
    Effect.gen(function*() {
      expect(yield* idle()).toEqual([0, 0])
    }).pipe(Effect.provide(withPast({
      at: day("09:00"),
      files: {
        ...upkeep("WEB-1", { milestone: null }),
        ...upkeep("WEB-2", { request: "2026-12-20-fechas" }),
        "requests/2026-12-20-fechas.md": requestFile()
      }
    }))))

  it.effect("are not the ones of a pause", () =>
    Effect.gen(function*() {
      const mode = (kind: "service.paused" | "service.resumed", at: Time) =>
        Effect.andThen(setClock(at), Effect.flatMap(Store, (store) =>
          store.transaction((tx) => tx.event({ actor: "supervisor", kind, subject: "supervisor", data: { name: "supervisor" } }))))
      const hours = yield* idle(Effect.gen(function*() {
        yield* mode("service.paused", day("12:00"))
        yield* mode("service.resumed", day("15:00"))
        yield* mode("service.paused", Time.make("2026-12-23T02:00:00.000Z"))
      }))
      expect(hours).toEqual([11, 2])
    }).pipe(Effect.provide(withPast({ at: day("09:00"), files: upkeep("WEB-1") }))))

  it.effect("end when a turn starts, and not when its message arrived", () =>
    Effect.gen(function*() {
      const hours = yield* idle(Effect.gen(function*() {
        yield* session("general-cto", "main", { id: ids.writer, state: "ended" })
        for (const at of [day("13:00"), day("14:00")]) {
          yield* setClock(at)
          yield* (yield* Store).transaction((tx) =>
            tx.event({
              actor: "general-cto", kind: "session.turn-started", subject: "general-cto",
              data: { session: ids.writer, address: Address.make("general-cto"), turn: Count.make(1) }
            }))
        }
        // Without the event it would be since the session was opened, at 12
        yield* setClock(day("12:00"))
        yield* start(ids.writer, "general-cto", "x")
        yield* used(ids.writer, "general-cto", 1, day("16:00"), [1, 0, 1])
      }))
      expect(hours).toEqual([12, 12])
    }).pipe(Effect.provide(withPast({ at: day("09:00"), files: upkeep("WEB-1") }))))

  it.effect("have a change that waits for the owner in none, also with a runbook of the same name", () =>
    Effect.gen(function*() {
      const hours = yield* idle(Effect.gen(function*() {
        yield* (yield* Store).transaction((tx) => tx.insert("change", changeRow("web", { state: "merged", opened_at: fromTen, ended_at: day("20:00") })))
        yield* waitEnds("write", "web", "writer/web", "owner", 2, day("13:00"))
        yield* waitEnds("operate", "web", "operator/web", "owner", 4, day("19:00"))
      }))
      expect(hours).toEqual([8, 0])
    }).pipe(Effect.provide(withPast())))

  const request = "2026-12-20-fechas"
  const requestAt = (at: Time, header: object) => ({ at, files: { [`requests/${request}.md`]: requestFile(header) } })

  it.effect("have a confirmed request that nobody took, less while a question waits for the owner, until it is taken back", () =>
    Effect.gen(function*() {
      // From 11 to 12, and from 15 to 20
      expect(yield* idle()).toEqual([6, 0])
    }).pipe(Effect.provide(withPast(
      requestAt(day("09:00"), {}),
      requestAt(day("11:00"), { state: "confirmed" }),
      { at: day("12:00"), files: { "decisions/2026-12-22-color.md": decisionFile() } },
      { at: day("15:00"), files: { "decisions/2026-12-22-color.md": decisionFile({ state: "withdrawn" }) } },
      requestAt(day("20:00"), { state: "withdrawn" })
    ))))

  it.effect("have a request in course only when nothing of its items is left, and again when the controller gives it back", () =>
    Effect.gen(function*() {
      // From 14 to 16, and from 22
      expect(yield* idle()).toEqual([4, 12])
    }).pipe(Effect.provide(withPast(
      { at: day("09:00"), files: upkeep("WEB-1", { request, state: "blocked", blocked_by: "la clave" }) },
      requestAt(day("09:30"), { state: "taken", items: ["WEB-1"] }),
      { at: day("14:00"), files: upkeep("WEB-1", { request, state: "done" }) },
      requestAt(day("16:00"), { state: "done", items: ["WEB-1"], evidence: ["Se vio"] }),
      requestAt(day("22:00"), { state: "taken", items: ["WEB-1"], tried: "Faltaba la fecha" })
    ))))

  it.effect("have none of what waits for the product sheet, from when it is asked for until the owner closes it", () =>
    Effect.gen(function*() {
      // Until 12 nobody asked for the sheet of the request
      expect(yield* idle()).toEqual([2, 0])
    }).pipe(Effect.provide(withPast(
      { at: day("09:00"), files: { ...startingRecords({ lines: ["web"], started_on: "2.0" }), ...requestAt(fromTen, { state: "confirmed" }).files } },
      {
        at: day("12:00"),
        files: {
          ...askFile("2026-12-22-ficha", "La ficha", { for: "sheet", requests: [request] })
        }
      },
      { at: day("14:00"), files: { ...sheetFile({ state: "draft", closed: null }), ...askFile("2026-12-22-ficha", "La ficha", { for: "sheet", state: "answered", requests: [request] }) } },
      {
        at: day("16:00"),
        files: {
          ...sheetFile(),
          ...askFile("2026-12-22-ficha", "La ficha", { for: "sheet", state: "closed", requests: [request], closed: { at: day("16:00"), words: "Sí" } }),
          ...requestAt(fromTen, { state: "withdrawn" }).files
        }
      }
    ))))
})
