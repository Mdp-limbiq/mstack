import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Layer } from "effect"
import { startingRecords } from "../../../test/support/world.ts"
import { Address } from "../schema/address.ts"
import { Refused, Unavailable } from "../schema/errors.ts"
import { ItemId, Time } from "../schema/ids.ts"
import { Files } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import { Workspaces } from "../services/workspaces.ts"
import {
  abandons, approves, batchEnds, beginReview, Computer, cto, fails, finding, itemFile, kindsOf, layerTeam, named, news, openChange,
  passes, refusal, reviewerOf, runChecks, someItems, stageOf, submitted, write, writerOf
} from "./fixtures/team.ts"
import { finishCut } from "./index.ts"

const team = (options: Parameters<typeof layerTeam>[0] = {}) => layerTeam({ records: { files: someItems }, ...options })
const good = { "src/dates.txt": "one\n" }

describe("abandon", () => {
  it.effect("saves the work, closes the record, takes the mark of the item and says why", () =>
    Effect.gen(function*() {
      const records = yield* Records
      expect((yield* records.get("backlog", "WEB-001")).value.header.opens).toBe("itself")
      yield* openChange("late")
      yield* write("late", good)
      yield* submitted("late")
      yield* fails("late")
      const folder = (yield* Workspaces).folderOf(writerOf("late"))
      yield* (yield* Files).write(`${folder}/half done.txt`, "half\n")
      yield* news("late")

      expect(yield* abandons("late")).toEqual({ change: "late", saved: "refs/mstack/abandoned/late" })
      const item = (yield* records.get("backlog", "WEB-001")).value.header
      expect(item).toMatchObject({ opens: "cto", state: "open", goal: "An invoice keeps its date" })
      const { git } = yield* Computer
      expect(yield* git("show", "refs/mstack/abandoned/late:half done.txt")).toBe("half")
      expect(yield* git("show", "refs/mstack/abandoned/late:src/dates.txt")).toBe("one")

      const { header, sections } = (yield* records.get("change", "late")).value
      expect(header).toMatchObject({ outcome: "abandoned", abandoned: { by: "general-cto", reason: "It does not pay" } })
      expect(sections.find(({ heading }) => heading === "Reports")?.text).toContain("> The case of the 31st passes")
      expect(sections.find(({ heading }) => heading === "Reviews")?.text).toContain(`> ${finding.text}`)
      expect(yield* records.decisionLog).toMatchObject([{ actor: "general-cto", subject: "late", why: "It does not pay" }])

      const store = yield* Store
      expect((yield* store.row("change", { name: named("late") }))).toMatchObject({ state: "abandoned" })
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
      expect((yield* news("late")).map(({ kind, to, wakes }) => [kind, to, wakes])).toEqual([
        ["change.abandoned", "writer/late", "stops"],
        ["change.abandoned", "reviewer/late", "stops"]
      ])
      // Its CTO opens it again, because the mark is what the supervisor looks at
      expect(yield* openChange("late-again")).toMatchObject({ change: "late-again" })
    }).pipe(Effect.provide(team())))

  it.effect("tells nobody that has no session, and a CTO is not told what it did itself", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* news("late")
      yield* abandons("late")
      expect(kindsOf(yield* news("late"))).toEqual(["change.abandoned to writer/late"])
      yield* openChange("small", { item: "WEB-002", self: true })
      yield* abandons("small")
      expect(yield* news("small")).toEqual([])
      // Its folder is of its next work
      expect(yield* openChange("next", { item: "WEB-003", self: true })).toMatchObject({ writer: "general-cto" })
      expect((yield* (yield* Workspaces).look((yield* Workspaces).folderOf(cto))).uncommitted).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("saves the rest when there is a repository inside the folder, and names it", () =>
    Effect.gen(function*() {
      const { workspace } = yield* openChange("late")
      const { git } = yield* Computer
      yield* (yield* Files).write(`${workspace}/inner/a.txt`, "a\n")
      yield* (yield* Files).write(`${workspace}/work.txt`, "work\n")
      yield* git("init", "--quiet", `${workspace}/inner`)
      const { saved } = yield* abandons("late")
      expect(saved).toContain("refs/mstack/abandoned/late. No save has inner/")
      expect(yield* git("show", "refs/mstack/abandoned/late:work.txt")).toBe("work")
      expect(yield* refusal((yield* Workspaces).remove(workspace))).toBe("not-saved")
    }).pipe(Effect.provide(team())))

  it.effect("stops the review that is running", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", good)
      yield* submitted("late")
      const { id } = yield* beginReview("late")
      yield* abandons("late")
      expect((yield* (yield* Store).row("review", { id }))?.state).toBe("stopped")
      expect(kindsOf(yield* news("late"))).toContain(`change.abandoned to ${reviewerOf("late")}`)
    }).pipe(Effect.provide(team())))

  it.effect("with the folder gone, what was handed over is saved", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      const commit = yield* write("late", good)
      yield* submitted("late")
      yield* (yield* Files).remove((yield* Workspaces).folderOf(writerOf("late")))
      yield* abandons("late")
      expect(yield* (yield* Computer).git("rev-parse", "refs/mstack/abandoned/late")).toBe(commit)
    }).pipe(Effect.provide(team())))
})

describe("abandon refuses", () => {
  it.effect("one that is not there, that ended, or that entered", () =>
    Effect.gen(function*() {
      expect(yield* refusal(abandons("nobody"))).toBe("no-such-change")
      yield* openChange("late")
      yield* abandons("late")
      expect(yield* refusal(abandons("late"))).toBe("no-such-change")
      yield* openChange("other", { item: "WEB-002" })
      yield* (yield* Store).transaction((tx) => tx.update("change", { name: named("other") }, { state: "merged", ended_at: tx.at }))
      expect(yield* refusal(abandons("other"))).toBe("already-merged")
    }).pipe(Effect.provide(team())))

  it.effect("no reason, or a key in it", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      expect(yield* refusal(abandons("late", { reason: "\n" }))).toBe("empty-text")
      expect(yield* refusal(abandons("late", { reason: `ghp_${"a1B2".repeat(9)}` }))).toBe("no-key")
      expect(yield* stageOf("late")).toBe("writing")
    }).pipe(Effect.provide(team())))

  it.effect("while a batch that holds it is checked, and not after", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", good)
      yield* submitted("late")
      yield* passes("late")
      yield* runChecks(named("late"), "full")
      yield* approves("late")
      const batch = yield* batchEnds("late", "waiting", "checking")
      expect(yield* refusal(abandons("late"))).toBe("in-a-batch")
      expect((yield* (yield* Records).get("backlog", "WEB-001")).value.header.opens).toBe("itself")
      const store = yield* Store
      yield* store.transaction((tx) => tx.update("batch", { id: batch }, { state: "failed" }))
      expect(yield* abandons("late")).toMatchObject({ change: "late" })
    }).pipe(Effect.provide(team())))

  it.effect("another line", () =>
    Effect.gen(function*() {
      yield* openChange("late", { item: "API-001" })
      expect(yield* refusal(abandons("late", {}, Address.make("line-cto/web")))).toBe("not-your-line")
      expect(yield* abandons("late", {}, Address.make("line-cto/api"))).toMatchObject({ change: "late" })
    }).pipe(Effect.provide(team({
      records: { files: { ...someItems, ...itemFile({ id: "API-001", line: "api" }), "project.yaml": startingRecords({ lines: ["web", "api"] })["project.yaml"]! } }
    }))))
})

describe("while a change is being abandoned", () => {
  const queued = Effect.gen(function*() {
    yield* openChange("late")
    yield* write("late", good)
    yield* submitted("late")
    yield* passes("late")
    yield* runChecks(named("late"), "full")
    yield* approves("late")
  })
  /** Runs something right before the record is written, as another process would. */
  const before = Effect.fnUntraced(function*(meanwhile: Effect.Effect<void, unknown>) {
    const records = yield* Records
    return { ...records, write: (one: Parameters<typeof records.write>[0]) => Effect.andThen(Effect.orDie(meanwhile), records.write(one)) }
  })

  it.effect.each(["abandon", "open --replaces"])("the queue does not find it, and its item is not free: %s", (how) =>
    Effect.gen(function*() {
      yield* queued
      const stages = yield* Stages
      const context = yield* Effect.context<Layer.Success<ReturnType<typeof team>>>()
      let looked = 0
      const hooked = yield* before(Effect.gen(function*() {
        looked += 1
        expect((yield* (yield* Store).row("change", { name: named("late") }))?.state).toBe("abandoned")
        expect((yield* stages.open).map(({ facts }) => facts.change.name)).toEqual([])
        expect(yield* refusal(openChange("other"))).toBe("item-has-change")
      }).pipe(Effect.provide(context)))
      const run = how === "abandon" ? abandons("late") : openChange("new", { replaces: "late" })
      yield* run.pipe(Effect.provideService(Records, hooked))
      expect(looked).toBe(1)
      expect(yield* stageOf("late")).toBe("abandoned")
    }).pipe(Effect.provide(team())))

  it.effect.each([["abandon", "in-a-batch"], ["open --replaces", "in-a-batch"]] as const)("one that the queue took while its work was saved stays in its batch: %s", ([how, rule]) =>
    Effect.gen(function*() {
      yield* queued
      const store = yield* Store
      const workspaces = yield* Workspaces
      const taken = yield* Effect.map(Effect.context<Layer.Success<ReturnType<typeof team>>>(), (context) => batchEnds("late", "waiting", "checking").pipe(Effect.provide(context), Effect.orDie))
      const hooked = { ...workspaces, save: (...one: Parameters<typeof workspaces.save>) => Effect.tap(workspaces.save(...one), () => taken) }
      const run = how === "abandon" ? abandons("late") : openChange("new", { replaces: "late" })
      expect(yield* refusal(run.pipe(Effect.provideService(Workspaces, hooked)))).toBe(rule)
      expect((yield* store.row("change", { name: named("late") }))?.state).toBe("open")
      expect(yield* store.row("change", { name: named("new") })).toBeUndefined()
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("two that end it at once say it once", () =>
    Effect.gen(function*() {
      yield* queued
      yield* news("late")
      const context = yield* Effect.context<Layer.Success<ReturnType<typeof team>>>()
      let first = true
      const hooked = yield* before(Effect.suspend(() => {
        if (!first) return Effect.void
        first = false
        return abandons("late").pipe(Effect.provide(context), Effect.asVoid)
      }))
      yield* abandons("late").pipe(Effect.provideService(Records, hooked))
      expect(first).toBe(false)
      expect(kindsOf(yield* news("late"))).toEqual(["change.abandoned to writer/late", "change.abandoned to reviewer/late"])
    }).pipe(Effect.provide(team())))

  it.effect("a record that is refused leaves it open, in the queue", () =>
    Effect.gen(function*() {
      yield* queued
      const records = yield* Records
      const broken = { ...records, write: () => Effect.fail(new Refused({ rule: "broken", says: "it is not valid", satisfy: "Repair it" })) }
      expect(yield* refusal(abandons("late").pipe(Effect.provideService(Records, broken)))).toBe("broken")
      expect(yield* stageOf("late")).toBe("queued")
      expect(yield* (yield* Store).rows("intent", { done_at: null })).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("one that was cut there is ended by whoever asks for it again", () =>
    Effect.gen(function*() {
      yield* queued
      yield* news("late")
      const records = yield* Records
      const cut = { ...records, write: () => Effect.fail(new Unavailable({ needs: "the disk", says: "it is full" })) }
      expect(yield* refusal(abandons("late").pipe(Effect.provideService(Records, cut)))).toMatchObject({ _tag: "Unavailable" })
      expect(yield* news("late")).toEqual([])
      expect(yield* abandons("late")).toMatchObject({ saved: "refs/mstack/abandoned/late" })
      expect(kindsOf(yield* news("late"))).toEqual(["change.abandoned to writer/late", "change.abandoned to reviewer/late"])
      expect((yield* records.get("backlog", "WEB-001")).value.header.opens).toBe("cto")
    }).pipe(Effect.provide(team())))
})

describe("an `abandon` that was cut", () => {
  it.effect("is ended at the next start, with the mark and the messages, once", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* news("late")
      const data = { change: "late", by: "general-cto", at: Time.make("2026-12-23T12:00:00.000Z"), reason: "It does not pay", saved: null }
      yield* (yield* Store).transaction((tx) => tx.intend({ kind: "abandon", subject: "late", data }))
      expect(yield* finishCut).toEqual([])
      expect(yield* stageOf("late")).toBe("abandoned")
      const records = yield* Records
      expect((yield* records.get("backlog", ItemId.make("WEB-001"))).value.header.opens).toBe("cto")
      expect(yield* finishCut).toEqual([])
      expect(yield* records.decisionLog).toHaveLength(1)
      expect(kindsOf(yield* news("late"))).toEqual(["change.abandoned to writer/late"])
      expect(yield* (yield* Store).rows("intent", { done_at: null })).toEqual([])
    }).pipe(Effect.provide(team())))
})
