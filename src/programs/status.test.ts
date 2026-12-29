import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { pass, setClock } from "../../test/support/clock.ts"
import { Address } from "../core/schema/address.ts"
import { BatchId, ChangeName, Commit, ItemId, Positive, Time, TreeKey } from "../core/schema/ids.ts"
import type { Stage } from "../core/schema/stages.ts"
import { Stages } from "../core/services/stages.ts"
import type { ChangeNow } from "../core/services/stages.ts"
import { MachineStore, Store } from "../core/services/store.ts"
import { act, actOnce, changeRow, decisionFile, desk, generalCto, itemFile, read, refusal, requestFile } from "./owner-side/fixtures/desk.ts"
import { duty, inLine, session, spent, waitingSince } from "./owner-side/fixtures/waits.ts"
import progress from "./progress.ts"
import requestProgram from "./request.ts"
import status from "./status.ts"

const at = Time.make("2026-12-23T10:30:00.000Z")
const commit = Commit.make("b".repeat(40))
const request = "2026-12-20-fechas"

const inStage = (name: string, stage: Stage, owes: string | null, more: Partial<ChangeNow["facts"]> = {}): ChangeNow => ({
  stage,
  since: at,
  owes: owes === null ? null : Address.make(owes),
  round: 2,
  scope: "whole" as ChangeNow["scope"],
  passed: undefined,
  facts: {
    change: changeRow(name),
    level: "pilot",
    hasQuick: true,
    submissions: [],
    last: undefined,
    quick: "none",
    full: "none",
    attempts: [],
    reviews: [],
    directions: [],
    approvals: [],
    batches: [],
    ...more
  }
})

/** The stage of a change is of another piece: here it is as the test says. */
const team = (files: Readonly<Record<string, string>> = {}, open: ReadonlyArray<ChangeNow> = []) => {
  const no = () => Effect.die("nobody asks for it here")
  return Layer.merge(desk(files), Layer.succeed(Stages, { open: Effect.succeed(open), of: no, announce: no, ctoOf: no }))
}

const texts = (given: object = {}) => Effect.map(act(status, "only", given), (all) => all.map(({ text }) => text as string))

describe("what is happening", () => {
  const files = {
    [`requests/${request}.md`]: requestFile({ state: "taken", items: ["WEB-1", "WEB-2"] }, "x", "Fechas"),
    "backlog/WEB-1.md": itemFile("WEB-1", { request, state: "done" }),
    "backlog/WEB-2.md": itemFile("WEB-2", { request }),
    "backlog/WEB-3.md": itemFile("WEB-3", { request: "upkeep", after: ["WEB-2"] }),
    "backlog/WEB-4.md": itemFile("WEB-4", { request: "upkeep", priority: 2 }),
    "backlog/WEB-5.md": itemFile("WEB-5", { request: "upkeep", state: "blocked", blocked_by: "la clave del banco" }),
    "backlog/WEB-6.md": itemFile("WEB-6", { request: "upkeep" }),
    "backlog/WEB-7.md": itemFile("WEB-7", { request: "upkeep", milestone: "m2" }),
    "decisions/2026-12-21-precio.md": decisionFile({ blocks: ["WEB-6"] })
  }
  const dates = inStage("dates", "checking", null, {
    change: changeRow("dates", { item: ItemId.make("WEB-2") }),
    quick: "running"
  })

  it.effect("says since when a draft waits for the owner", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-23T09:10:00.000Z")
      yield* actOnce(requestProgram, "draft", { text: "Facturas" })
      yield* setClock()
      expect((yield* texts())[0]).toBe("request 2026-12-23-facturas: draft, «Facturas», waits for the owner to confirm it, since 2026-12-23 06:10")
    }).pipe(Effect.provide(team())))

  it.effect("agrees with progress when a request ends with a proposed limit still on it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const id = request
      const current = actOnce(status, "only", { name: id })
      yield* actOnce(requestProgram, "draft", { id, text: "", limit: { words: "de noche no", not_between: ["22:00", "08:00"] } })
      expect(yield* current).toMatchObject({ waits: "owner", waits_for: "the owner to confirm another limit" })
      yield* actOnce(requestProgram, "done", { id }, { caller: generalCto })
      expect(yield* current).toMatchObject({ state: "done", waits_for: "the controller to try it" })
      expect(yield* read(progress, "only", {})).toContain("Espera por ti: 1 (probar «Facturas con fecha»)")
      yield* actOnce(requestProgram, "accept", { id })
      expect(yield* current).not.toHaveProperty("waits_for")
      expect(yield* read(progress, "only", {})).toContain("Espera por ti: 0")
    }).pipe(Effect.provide(team({
      [`requests/${request}.md`]: requestFile({ state: "taken", items: ["WEB-1"] }),
      "backlog/WEB-1.md": files["backlog/WEB-1.md"]
    }))))

  it.effect("has a line for each thing and for each wait, with since when", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* store.transaction((tx) =>
        Effect.gen(function*() {
          yield* tx.insert("change", changeRow("dates", { item: ItemId.make("WEB-2") }))
          yield* tx.insert("check_result", {
            tree_key: TreeKey.make("c".repeat(64)),
            suite: "quick",
            attempt: Positive.make(1),
            asked_by: "writer/dates" as never,
            state: "running",
            exit_code: null,
            log_path: null,
            seconds: null,
            started_at: at,
            ended_at: null
          })
        })
      )
      yield* duty("write", "dates", "writer/dates", { waits_for: "account" })
      yield* session("writer/dates", "main")
      yield* session("general-cto", "main", { state: "busy" })
      yield* spent("main", { resets_at: Time.make("2026-12-23T17:00:00.000Z") })
      expect(yield* texts()).toEqual([
        `request ${request}: taken, «Fechas», 1 of 2 items done`,
        "change dates: checking, round 2, waits for its quick checks, since 2026-12-23 07:30",
        "check cccccccccccc: quick checks running, asked by writer/dates, since 2026-12-23 07:30",
        "duty write dates: waiting, of writer/dates, waits for quota of main, since 2026-12-23 08:30, until 2026-12-23 14:00",
        "account main: spent, until 2026-12-23 14:00",
        "session general-cto: busy, turn 3, model-a at high",
        "item WEB-3: open, «Título de WEB-3», waits for WEB-2",
        "item WEB-5: blocked, «Título de WEB-5», waits for la clave del banco",
        "item WEB-6: open, «Título de WEB-6», waits for the owner to answer 2026-12-21-precio, since 2026-12-21 09:00",
        "next WEB-4: ready to open, «Título de WEB-4»"
      ])
      const lines = yield* act(status, "only", {})
      expect(lines.find(({ about }) => about === "duty")).toMatchObject({
        waits_for: "quota of main",
        waits: "account",
        account: "main",
        since: waitingSince,
        until: "2026-12-23T17:00:00.000Z"
      })
    }).pipe(Effect.provide(team(files, [dates]))))

  it.effect("has a line for each one that waits for a place, with the reason of the admission", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const product = "product dates: waiting, side branch, waits for memory: the computer is short of memory, since 2026-12-23 08:30"
      yield* inLine("serve", 3, "memory", "the computer is short of memory")
      expect(yield* texts()).not.toContain(product)
      yield* store.transaction((tx) =>
        tx.insert("serve", {
          change: ChangeName.make("dates"), side: "branch", state: "wanted", commit, unsaved: false, port_base: null, pid: null, pid_started_at: null,
          log_path: null, asked_by: Address.make("reviewer/dates"), asked_at: at, ready_at: null, ended_at: null, end_reason: null
        }))
      yield* inLine("check", 5, "check slot", "the checks of catalogo are running, and this computer takes 1 at once")
      yield* inLine("session", 3, "memory", "the computer is short of memory", { account: "main", address: "reviewer/dates" })
      yield* inLine("session", 6, "account", "main has 1 at work, and it takes 1 at once", { account: "main", address: "writer/dates" })
      yield* duty("write", "dates", "writer/dates", { waits_for: "account" })
      yield* store.transaction((tx) => tx.insert("change", changeRow("dates")))
      yield* inLine("change", 6, "limit", "the owner wants 1 open changes at most")
      expect((yield* texts()).filter((one) => one.includes("waiting") || one.startsWith("next"))).toEqual([
        "check full checks: waiting, waits for a place for its checks: the checks of catalogo are running, and this computer takes 1 at once, since 2026-12-23 08:30",
        product,
        "session reviewer/dates: waiting, waits for memory: the computer is short of memory, since 2026-12-23 08:30",
        // Its duty says it, so its turn has no other line
        "duty write dates: waiting, of writer/dates, waits for a place of main: main has 1 at work, and it takes 1 at once, since 2026-12-23 08:30",
        "next WEB-4: ready to open, «Título de WEB-4», waits for room for one more change: the owner wants 1 open changes at most, since 2026-12-23 08:30"
      ])
      const lines = yield* act(status, "only", {})
      expect(lines.find(({ about }) => about === "product")).toMatchObject({ waits: "memory", place: "the computer is short of memory" })
      expect(lines.find(({ about }) => about === "next")).not.toHaveProperty("waits")
      expect(yield* texts({ name: "dates" })).toContain(product)
      // Whoever waits says it again. One that does not is no longer there
      yield* pass("1 minute")
      expect((yield* texts()).filter((one) => one.includes(": waiting"))).toEqual([
        "duty write dates: waiting, of writer/dates, waits for quota, since 2026-12-23 08:30"
      ])
    }).pipe(Effect.provide(team(files, [dates]))))

  it.effect("says that the quota ended only of an account that is spent", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* duty("write", "dates", "writer/dates", { waits_for: "account" })
      yield* session("writer/dates", "main")
      yield* (yield* Store).transaction((tx) => tx.insert("change", changeRow("dates")))
      yield* spent("main", { state: "open" })
      const own = Effect.map(act(status, "only", {}), (all) => all.filter(({ about }) => about === "duty" || about === "account"))
      const [line, ...rest] = yield* own
      expect(line).toMatchObject({ waits: "account", account: "main", place: "all its places are taken", waits_for: "a place of main: all its places are taken" })
      expect(rest).toEqual([])
      yield* spent("main")
      expect((yield* own).map(({ about, waits_for }) => [about, waits_for])).toEqual([["duty", "quota of main"], ["account", undefined]])
    }).pipe(Effect.provide(team())))

  it.effect("gives apart from the words what each thing waits for, with the ids", () =>
    Effect.gen(function*() {
      yield* setClock()
      const lines = yield* act(status, "only", {})
      const waitsOf = Object.fromEntries(lines.map(({ decision, items, subject, waits }) => [subject, { waits, decision, items }]))
      expect(waitsOf).toEqual({
        dates: { waits: "check" },
        [request]: {},
        "2026-12-22-tarjeta": { waits: "owner" },
        "WEB-3": { items: ["WEB-2"] },
        "WEB-4": {},
        "WEB-5": {},
        "WEB-6": { waits: "owner", decision: "2026-12-21-precio" },
        "WEB-8": { items: ["WEB-4"] },
        // It was answered, and nobody applied it yet
        "WEB-9": { decision: "2026-12-21-color" }
      })
    }).pipe(Effect.provide(team({
      ...files,
      "requests/2026-12-22-tarjeta.md": requestFile({}, "x", "Tarjeta"),
      "backlog/WEB-8.md": itemFile("WEB-8", { request: "upkeep", state: "blocked", blocked_by: "WEB-4" }),
      "backlog/WEB-9.md": itemFile("WEB-9", { request: "upkeep", state: "blocked", blocked_by: "2026-12-21-color" }),
      "decisions/2026-12-21-color.md": decisionFile({ state: "answered", answer: { key: "A", at, words: "La A" } })
    }, [dates]))))

  it.effect("says who owes the next step, the batch, and what was left undone", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* (yield* Store).transaction((tx) =>
        Effect.gen(function*() {
          yield* tx.insert("change", changeRow("stuck"))
          yield* tx.insert("batch", { id: BatchId.make("b-0001"), base_commit: commit, tip_commit: null, tip_tree: null, state: "one_by_one", at })
          yield* tx.insert("batch_member", {
            batch: BatchId.make("b-0001"),
            position: Positive.make(1),
            change: changeRow("ready").name,
            submission: Positive.make(1),
            link_commit: null,
            result: "waiting"
          })
        })
      )
      yield* duty("write", "stuck", "writer/stuck", { passed_to: Address.make("line-cto/web") })
      // Of a store of before, that nobody owes any more
      yield* duty("resolve-review", "stuck", "line-cto/web", { duty: "rethink:stuck:line-cto/web" as never, passed_to: Address.make("general-cto") })
      expect(yield* texts()).toEqual([
        "change ready: queued, round 2, waits for the batch b-0001, since 2026-12-23 07:30",
        "change stuck: writing, round 2, next step of writer/stuck, since 2026-12-23 07:30",
        "queue b-0001: one by one, with ready, since 2026-12-23 07:30",
        "duty write stuck: left undone, of writer/stuck, next step of line-cto/web, since 2026-12-23 08:00"
      ])
    }).pipe(Effect.provide(team({}, [inStage("ready", "queued", null), inStage("stuck", "writing", "writer/stuck")]))))

  it.effect("is only what is about one name, with that one first", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* session("writer/dates", "main", { state: "ended" })
      yield* (yield* Store).transaction((tx) => tx.insert("change", changeRow("old", { state: "merged", ended_at: at })))
      expect((yield* act(status, "only", { name: "WEB-2" })).map(({ about, subject }) => [about, subject])).toEqual([
        ["item", "WEB-2"],
        ["request", request],
        ["change", "dates"]
      ])
      // Of a later milestone
      expect(yield* texts({ name: "WEB-7" })).toEqual(["item WEB-7: open, «Título de WEB-7», waits for the milestone m2"])
      expect(yield* texts({ name: "WEB-1" })).toEqual(["item WEB-1: done, «Título de WEB-1»", `request ${request}: taken, «Fechas», 1 of 2 items done`])
      // What ended, and who does nothing now
      expect(yield* texts({ name: "old" })).toEqual(["change old: merged, since 2026-12-23 07:30"])
      expect(yield* texts({ name: "writer/old" })).toEqual(["session writer/old: never started, nothing of it waits"])
      expect(yield* texts({ name: "line-cto/web" })).toEqual(["session line-cto/web: never started, nothing of it waits"])
    }).pipe(Effect.provide(team(files, [dates]))))

  it.effect("calls ready only what the supervisor would open", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* texts()).toEqual([
        "request 2026-12-22-tarjeta: draft, «Tarjeta», waits for the owner to confirm it, since 2026-12-22 09:00",
        "item WEB-1: open, «Título de WEB-1», waits for the request 2026-12-22-tarjeta to be confirmed",
        "item WEB-2: open, «Título de WEB-2», waits for a request that the owner confirmed",
        "next WEB-4: ready to open, «Título de WEB-4»"
      ])
      expect(yield* texts({ name: "WEB-3" })).toEqual(["item WEB-3: open, «Título de WEB-3», waits for a milestone"])
    }).pipe(Effect.provide(team({
      "requests/2026-12-22-tarjeta.md": requestFile({}, "x", "Tarjeta"),
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "2026-12-22-tarjeta" }),
      "backlog/WEB-2.md": itemFile("WEB-2"),
      "backlog/WEB-3.md": itemFile("WEB-3", { request: "upkeep", milestone: null }),
      "backlog/WEB-4.md": itemFile("WEB-4", { request: "upkeep" })
    }))))

  it.effect("says that nothing moves, also to a role", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* read(status, "only", {}, { caller: generalCto })).toBe("Nothing moves and nothing waits.\n")
    }).pipe(Effect.provide(team())))

  it.effect("no-such-name: nothing has it", () =>
    Effect.gen(function*() {
      yield* setClock()
      for (const name of ["nothing", "WEB-99", "2026-01-01-nada", "writer/nobody", "line-cto/other", "Not A Name"]) {
        expect(yield* refusal(status, "only", { name })).toBe("no-such-name")
      }
    }).pipe(Effect.provide(team(files))))
})
