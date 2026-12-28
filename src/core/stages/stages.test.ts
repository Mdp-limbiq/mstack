import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber } from "effect"
import { startingRecords } from "../../../test/support/world.ts"
import { Address } from "../schema/address.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import { Workspaces } from "../services/workspaces.ts"
import {
  abandons, approves, batchEnds, beginReview, directs, fails, finding, handOver, kindsOf, layerTeam, named, news, openChange,
  passes, refusal, runChecks, sessionOf, someItems, stageOf, submitted, verdict, write, writerOf, Computer
} from "./fixtures/team.ts"

const team = (options: Parameters<typeof layerTeam>[0] = {}) => layerTeam({ records: { files: someItems }, ...options })
const web = Address.make("line-cto/web")
const good = { "src/dates.txt": "one\n" }
const bad = { broken: "the 31st" }

/** A change that was written and handed over, with nothing left to read about it. */
const reviewing = Effect.fnUntraced(function*(name = "late", contents: Readonly<Record<string, string | null>> = good, item = "WEB-001") {
  yield* openChange(name, { item })
  yield* write(name, contents)
  yield* submitted(name)
  yield* news(name)
})
const approving = Effect.fnUntraced(function*(name = "late") {
  yield* reviewing(name)
  yield* passes(name)
  yield* runChecks(named(name), "full")
  yield* news(name)
})

describe("each arrow of the stages, in a real repository", () => {
  it.effect("open: it is `writing`, and its writer is told where and what", () =>
    Effect.gen(function*() {
      expect(yield* openChange("late")).toMatchObject({ change: "late", writer: "writer/late", overlaps: [] })
      expect(yield* stageOf("late")).toBe("writing")
      const [assigned, ...others] = yield* news("late")
      expect(others).toEqual([])
      const folder = (yield* Workspaces).folderOf(writerOf("late"))
      expect(assigned).toMatchObject({ kind: "change.assigned", from: "general-cto", to: "writer/late", wakes: "yes", body: { workspace: folder } })
    }).pipe(Effect.provide(team())))

  it.effect("writing to checking to reviewing: the quick checks pass, and the reviewer gets the report", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      const commit = yield* write("late", good)
      yield* news("late")
      yield* sessionOf(writerOf("late"))
      const store = yield* Store
      const answer = yield* Effect.forkChild(handOver("late"))
      yield* store.waitFor(store.row("session", { address: writerOf("late"), state: "waiting" }))
      expect(yield* stageOf("late")).toBe("checking")
      expect(yield* news("late")).toEqual([])
      expect(yield* runChecks(named("late"), "quick")).toBe("passed")
      expect(yield* Fiber.join(answer)).toMatchObject({ change: "late", number: 1, commit, checks: "passed", meets: [] })
      expect(yield* stageOf("late")).toBe("reviewing")
      const [asked, ...others] = yield* news("late")
      expect(others).toEqual([])
      expect(asked).toMatchObject({
        kind: "review.requested", from: "writer/late", to: "reviewer/late", copy_to: "line-cto/web", body: { commit, round: 1, report: "The case of the 31st passes" }
      })
      expect((yield* store.row("session", { address: writerOf("late") }))?.state).toBe("busy")
    }).pipe(Effect.provide(team())))

  it.effect("checking to writing: the quick checks fail twice, and `submit` answers with what they said", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", bad)
      yield* news("late")
      const answer = yield* submitted("late")
      expect(answer).toMatchObject({ checks: "failed" })
      expect(answer.tail).toContain("the quick checks fail: the 31st")
      expect(yield* (yield* Store).rows("check_result", { suite: "quick", state: "failed" })).toHaveLength(2)
      expect(yield* stageOf("late")).toBe("writing")
      // The tool said it, so no message says it twice
      expect(yield* news("late")).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("reviewing to writing: the first review fails, and the writer gets the findings", () =>
    Effect.gen(function*() {
      yield* reviewing()
      expect(yield* fails("late")).toEqual({ subject: "late", verdict: "fail", round: 1, next: "writer/late" })
      expect(yield* stageOf("late")).toBe("writing")
      expect(yield* news("late")).toMatchObject([
        { kind: "review.failed", from: "reviewer/late", to: "writer/late", copy_to: "line-cto/web", body: { findings: [finding], checks: null } }
      ])
    }).pipe(Effect.provide(team())))

  it.effect("reviewing to writing: it passes and the full checks had failed", () =>
    Effect.gen(function*() {
      yield* reviewing()
      // What passes alone and fails with the base of now
      yield* (yield* Computer).commit(bad)
      yield* beginReview("late")
      expect(yield* runChecks(named("late"), "full")).toBe("failed")
      // Most of the review is paid, so it goes on to its end
      expect(yield* stageOf("late")).toBe("reviewing")
      expect(yield* news("late")).toEqual([])
      expect(yield* verdict("late", { verdict: "pass" })).toMatchObject({ next: "writer/late" })
      expect(yield* stageOf("late")).toBe("writing")
      const [failed, ...others] = yield* news("late")
      expect(others).toEqual([])
      expect(failed).toMatchObject({ kind: "checks.failed", to: "writer/late", body: { suite: "full" } })
      expect(failed!.body.tail).toContain("the full checks fail")
    }).pipe(Effect.provide(team())))

  it.effect("the review fails and the full checks had failed: the writer gets both at once", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* (yield* Computer).commit(bad)
      yield* beginReview("late")
      yield* runChecks(named("late"), "full")
      yield* verdict("late", { verdict: "fail", findings: [finding] })
      const [failed, ...others] = yield* news("late")
      expect(others).toEqual([])
      expect(failed!.body.checks.tail).toContain("the full checks fail")
    }).pipe(Effect.provide(team())))

  it.effect("the review failed first and then the full checks: they are told all the same", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* (yield* Computer).commit(bad)
      yield* fails("late")
      yield* news("late")
      yield* runChecks(named("late"), "full")
      expect(yield* stageOf("late")).toBe("writing")
      expect(kindsOf(yield* news("late"))).toEqual(["checks.failed to writer/late"])
    }).pipe(Effect.provide(team())))

  it.effect("reviewing to a CTO hold: only a ruling on the exact second failure returns writing to the writer", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* fails("late")
      yield* write("late", { "src/dates.txt": "two\n" })
      yield* submitted("late")
      yield* news("late")
      const { commit, id } = yield* beginReview("late")
      expect(yield* verdict("late", { verdict: "fail", findings: [{ ...finding, id: "f2" }] })).toMatchObject({ round: 2, next: "line-cto/web" })
      const subject = `change-correction/late/2/${commit}/${id}`
      expect(yield* news("late")).toMatchObject([{ kind: "duty", to: "line-cto/web", body: { text: expect.stringContaining(subject) } }])
      const stages = yield* Stages
      expect((yield* stages.of(named("late"))).owes).toBe("line-cto/web")
      expect(yield* refusal(directs("late", {}, web))).toBe("nothing-to-direct")
      expect((yield* stages.of(named("late"))).owes).toBe("line-cto/web")

      const text = `${subject}\nf2: Do it in the parser.`
      expect(yield* directs("late", { text }, web)).toEqual({ change: "late", to: "writer", stage: "writing" })
      expect((yield* stages.of(named("late"))).owes).toBe("writer/late")
      expect(yield* news("late")).toMatchObject([{ kind: "change.directed", from: "line-cto/web", to: "writer/late", body: { text } }])
    }).pipe(Effect.provide(team())))

  it.effect("reviewing to checking to approving: it passes while the full checks run, and they pass", () =>
    Effect.gen(function*() {
      yield* reviewing()
      expect(yield* passes("late")).toMatchObject({ verdict: "pass", next: "nobody: a program is working" })
      expect(yield* stageOf("late")).toBe("checking")
      expect(yield* news("late")).toEqual([])
      yield* runChecks(named("late"), "full")
      expect(yield* stageOf("late")).toBe("approving")
      const now = yield* (yield* Stages).of(named("late"))
      expect(now.owes).toBeNull()
      expect(yield* approves("late")).toMatchObject({ at: now.since, by: "supervisor", commit: now.facts.last!.commit })
      expect(yield* news("late")).toMatchObject([{
        kind: "happened", from: "supervisor", to: "line-cto/web", wakes: "no",
        body: { what: "change.queued", about: "change/late", facts: { commit: now.facts.last!.commit } }
      }])
    }).pipe(Effect.provide(team())))

  it.effect("checking to writing: the full checks fail after a pass", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* (yield* Computer).commit(bad)
      yield* passes("late")
      expect(yield* stageOf("late")).toBe("checking")
      yield* runChecks(named("late"), "full")
      expect(yield* stageOf("late")).toBe("writing")
      expect(kindsOf(yield* news("late"))).toEqual(["checks.failed to writer/late"])
    }).pipe(Effect.provide(team())))

  it.effect("reviewing to approving: it passes when the full checks had passed", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* runChecks(named("late"), "full")
      expect(yield* stageOf("late")).toBe("reviewing")
      expect(yield* news("late")).toEqual([])
      expect(yield* passes("late")).toMatchObject({ next: "nobody: a program is working" })
      expect(yield* stageOf("late")).toBe("approving")
      yield* approves("late")
      expect(kindsOf(yield* news("late"))).toEqual(["happened to line-cto/web"])
    }).pipe(Effect.provide(team())))

  it.effect("approving to writing: the CTO directs, and what is new is read alone", () =>
    Effect.gen(function*() {
      yield* approving()
      const { facts: { last } } = yield* (yield* Stages).of(named("late"))
      expect(yield* directs("late", {}, web)).toMatchObject({ to: "writer", stage: "writing" })
      expect(kindsOf(yield* news("late"))).toEqual(["change.directed to writer/late"])
      yield* write("late", { "src/dates.txt": "two\n" })
      yield* submitted("late")
      // Nothing failed, so it is still the first round, and it reads the difference with what passed
      expect(yield* (yield* Stages).of(named("late"))).toMatchObject({ stage: "reviewing", round: 1, scope: "difference", passed: last?.commit })
    }).pipe(Effect.provide(team())))

  it.effect("approving to queued to merged", () =>
    Effect.gen(function*() {
      yield* approving()
      yield* approves("late")
      expect(kindsOf(yield* news("late"))).toEqual(["happened to line-cto/web"])
      expect(yield* stageOf("late")).toBe("queued")
      yield* batchEnds("late", "waiting", "checking")
      expect(yield* stageOf("late")).toBe("queued")
      yield* batchEnds("late", "merged")
      expect(yield* stageOf("late")).toBe("merged")
      expect(yield* news("late")).toEqual([])
      expect(yield* (yield* Stages).open).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("queued to writing: the queue finds a conflict with the base, and names the files", () =>
    Effect.gen(function*() {
      yield* approving()
      yield* approves("late")
      yield* news("late")
      yield* (yield* Computer).commit({ "src/dates.txt": "another\n" })
      yield* batchEnds("late", "conflict")
      expect(yield* stageOf("late")).toBe("writing")
      expect(yield* news("late")).toMatchObject([
        { kind: "merge.conflict", from: "supervisor", to: "writer/late", copy_to: "line-cto/web", body: { files: ["src/dates.txt"], meets: null } }
      ])
    }).pipe(Effect.provide(team())))

  it.effect("queued to writing: it fails alone", () =>
    Effect.gen(function*() {
      yield* approving()
      yield* approves("late")
      yield* news("late")
      yield* batchEnds("late", "failed")
      expect(yield* stageOf("late")).toBe("writing")
      expect(kindsOf(yield* news("late"))).toEqual(["merge.failed to writer/late"])
    }).pipe(Effect.provide(team())))

  it.effect("the full checks meet the base: it waits for the review, and then goes to the writer", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* (yield* Computer).commit({ "src/dates.txt": "another\n" })
      yield* beginReview("late")
      yield* runChecks(named("late"), "full")
      expect(yield* stageOf("late")).toBe("reviewing")
      expect(yield* news("late")).toEqual([])
      yield* verdict("late", { verdict: "pass" })
      expect(yield* stageOf("late")).toBe("writing")
      expect(yield* news("late")).toMatchObject([{ kind: "merge.conflict", to: "writer/late", body: { files: ["src/dates.txt"] } }])
    }).pipe(Effect.provide(team())))

  it.effect("a conflict of more files than a message takes is told all the same, by the full checks and by the queue", () =>
    Effect.gen(function*() {
      const all = (text: string) => Object.fromEntries(Array.from({ length: 250 }, (_, at) => [`src/generated/snapshots/part-${at}.snap.txt`, text]))
      const more = expect.stringMatching(/^… and \d+ more: git names them/)
      yield* reviewing("late", all("mine\n"))
      yield* reviewing("other", { "src/other.txt": "x\n", ...all("other\n") }, "WEB-002")
      yield* passes("other")
      yield* runChecks(named("other"), "full")
      yield* approves("other")
      yield* news("other")
      yield* (yield* Computer).commit(all("theirs\n"))
      yield* passes("late")
      yield* runChecks(named("late"), "full")
      expect(yield* stageOf("late")).toBe("writing")
      expect((yield* (yield* Store).row("submission", { change: named("late") }))?.conflict?.files).toHaveLength(250)
      const [met] = yield* news("late")
      expect(met).toMatchObject({ kind: "merge.conflict", to: "writer/late" })
      expect(met!.body.files.at(-1)).toEqual(more)

      yield* batchEnds("other", "conflict")
      expect(yield* stageOf("other")).toBe("writing")
      const [back] = yield* news("other")
      expect(back).toMatchObject({ kind: "merge.conflict", to: "writer/other" })
      expect(back!.body.files.at(-1)).toEqual(more)
    }).pipe(Effect.provide(team())), 60_000)

  it.effect.each(["writing", "reviewing", "approving", "queued"] as const)("%s to abandoned", (stage) =>
    Effect.gen(function*() {
      const before = {
        writing: openChange("late"),
        reviewing: reviewing(),
        approving: approving(),
        queued: Effect.andThen(approving(), approves("late"))
      }
      yield* before[stage]
      expect(yield* stageOf("late")).toBe(stage)
      yield* abandons("late")
      expect(yield* stageOf("late")).toBe("abandoned")
    }).pipe(Effect.provide(team())))
})

describe("the checks that open the review", () => {
  it.effect("without quick ones, the full ones do, and `submit` does not wait", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", good)
      yield* news("late")
      expect(yield* handOver("late")).toMatchObject({ checks: "later" })
      expect(yield* stageOf("late")).toBe("checking")
      yield* runChecks(named("late"), "full")
      expect(yield* stageOf("late")).toBe("reviewing")
      expect(kindsOf(yield* news("late"))).toEqual(["review.requested to reviewer/late", "checks.passed to writer/late"])
      yield* passes("late")
      expect(yield* stageOf("late")).toBe("approving")
    }).pipe(Effect.provide(team({ records: { files: someItems, mstackYaml: { checks: { full: "sh check.sh full", timeout_minutes: 5 } } } }))))
})

describe("an experiment", () => {
  const project = startingRecords({ level: "experiment" })["project.yaml"]!
  const experiment = team({ records: { files: { ...someItems, "project.yaml": project }, mstackYaml: { danger: ["src/money/"] } } })

  it.effect("needs no full checks", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* passes("late")
      expect(yield* stageOf("late")).toBe("approving")
      yield* approves("late")
      expect(yield* stageOf("late")).toBe("queued")
    }).pipe(Effect.provide(experiment)))

  it.effect("needs them when it touches danger, also if it never said that it would", () =>
    Effect.gen(function*() {
      yield* reviewing("late", { "src/money/pay.txt": "1\n" })
      yield* passes("late")
      expect(yield* stageOf("late")).toBe("checking")
      yield* runChecks(named("late"), "full")
      expect(yield* stageOf("late")).toBe("approving")
    }).pipe(Effect.provide(experiment)))
})
