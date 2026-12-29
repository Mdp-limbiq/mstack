import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Stream } from "effect"
import { pass } from "../../../test/support/clock.ts"
import { defaultMstackYaml } from "../../../test/support/world.ts"
import { noChecks } from "../records/new-project/product-file.ts"
import { printYaml } from "../schema/codec.ts"
import { Address } from "../schema/address.ts"
import { Uuid } from "../schema/ids.ts"
import { Files } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { Checks, Tree } from "../services/tree.ts"
import { pass as mergeQueue } from "../tree/pass.ts"
import { Workspaces } from "../services/workspaces.ts"
import open from "../../programs/open.ts"
import {
  abandons, as, Computer, cto, fails, handOver, kindsOf, layerTeam, named, news, openChange, passes, refusal, runChecks, sessionOf,
  someItems, stageOf, submitted, write, writerOf
} from "./fixtures/team.ts"

const team = (options: Parameters<typeof layerTeam>[0] = {}) => layerTeam({ records: { files: someItems }, ...options })
const good = { "src/dates.txt": "one\n" }

describe("submit refuses", () => {
  it.effect("whoever writes no change", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      expect(yield* refusal(handOver("late", {}, cto))).toBe("no-change")
      yield* abandons("late")
      expect(yield* refusal(handOver("late"))).toBe("no-change")
    }).pipe(Effect.provide(team())))

  it.effect("files with no commit, and nothing new", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      expect(yield* refusal(handOver("late"))).toBe("no-new-commit")
      const folder = (yield* Workspaces).folderOf(writerOf("late"))
      yield* (yield* Files).write(`${folder}/new file.txt`, "x")
      expect(yield* refusal(handOver("late"))).toBe("uncommitted-files")
      // A commit that changes nothing is nothing new
      yield* (yield* Files).remove(`${folder}/new file.txt`)
      yield* write("late", {})
      expect(yield* refusal(handOver("late"))).toBe("no-new-commit")
      yield* write("late", good)
      yield* submitted("late")
      expect(yield* refusal(handOver("late"))).toBe("no-new-commit")
      yield* fails("late")
      expect(yield* refusal(handOver("late"))).toBe("no-new-commit")
      expect(yield* (yield* Store).rows("submission")).toHaveLength(1)
    }).pipe(Effect.provide(team())))

  it.effect("a conflict with the base of now, with the files", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", good)
      const { commit, git } = yield* Computer
      yield* commit({ "src/dates.txt": "another\n" })
      const refused = yield* Effect.flip(handOver("late"))
      expect(refused).toMatchObject({ rule: "conflict-with-base", says: expect.stringContaining("src/dates.txt") })
      // What it says to do is enough
      const folder = (yield* Workspaces).folderOf(writerOf("late"))
      yield* git("-C", folder, "fetch", "--quiet", "origin")
      yield* git("-C", folder, "merge", "--quiet", "-X", "ours", "-m", "Bring the base in", "origin/main")
      expect(yield* submitted("late")).toMatchObject({ checks: "passed" })
    }).pipe(Effect.provide(team())))

  it.effect("a key, and not a report that says nothing", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", good)
      expect(yield* refusal(handOver("late", { text: `ghp_${"a1B2".repeat(9)}` }))).toBe("no-key")
      yield* submitted("late", { text: "" })
      expect((yield* news("late")).map(({ kind }) => kind)).toContain("review.requested")
    }).pipe(Effect.provide(team())))

  it.effect("a file that is not a document, in a change of documents", () =>
    Effect.gen(function*() {
      const documenter = Address.make("documenter")
      yield* as(documenter, open, { name: "pages", kind: "document", goal: "docs/use.md is right", left_out: "The rest", proof: "Following it works" })
      yield* write("pages", { "docs/use.md": "Now\n", "src/dates.txt": "one\n" }, documenter)
      expect(yield* refusal(handOver("pages", {}, documenter))).toBe("only-documents")
      const { env: _, git } = yield* Computer
      const folder = (yield* Workspaces).folderOf(documenter)
      yield* git("-C", folder, "checkout", "--quiet", "origin/main", "--", "src/dates.txt")
      yield* write("pages", {}, documenter)
      expect(yield* submitted("pages", {}, documenter)).toMatchObject({ change: "pages", checks: "passed" })
    }).pipe(Effect.provide(team())))

  it.effect("a source file that a change of documents moves to `docs/`", () =>
    Effect.gen(function*() {
      const documenter = Address.make("documenter")
      yield* as(documenter, open, { name: "pages", kind: "document", goal: "docs/use.md is right", left_out: "The rest", proof: "Following it works" })
      const text = yield* (yield* Files).read(`${(yield* Workspaces).folderOf(documenter)}/src/dates.txt`)
      yield* write("pages", { "docs/dates.txt": text, "src/dates.txt": null }, documenter)
      expect(yield* Effect.flip(handOver("pages", {}, documenter))).toMatchObject({ rule: "only-documents", says: expect.stringContaining("src/dates.txt") })
    }).pipe(Effect.provide(team())))

  it.effect("a change that nobody answered yet", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", good)
      yield* submitted("late")
      yield* write("late", { "src/dates.txt": "two\n" })
      expect(yield* Effect.flip(handOver("late"))).toMatchObject({ rule: "no-new-commit", says: expect.stringContaining("`reviewing`") })
    }).pipe(Effect.provide(team())))
})

describe("submit waits", () => {
  it.effect("uses the first quick and full checks and merges only after another session passes the review", () =>
    Effect.gen(function*() {
      yield* openChange("first")
      const yaml = printYaml({
        ...defaultMstackYaml, prepare: "touch ready", prepare_inputs: ["mstack.yaml"],
        checks: { quick: "test -f ready", full: "test -f ready && echo full", timeout_minutes: 1 }
      })
      const commit = yield* write("first", { "mstack.yaml": yaml })
      const store = yield* Store
      const answer = yield* Effect.forkChild(handOver("first"))
      const row = yield* store.waitFor(store.row("submission", { change: named("first") }))
      const checks = yield* Checks
      expect(row.quick_key).not.toBeNull()
      expect(yield* checks.run({ commit, suite: "quick", asked_by: "supervisor" })).toMatchObject({ key: row.quick_key, row: { state: "passed" } })
      expect(yield* Fiber.join(answer)).toMatchObject({ checks: "passed" })
      expect(yield* checks.prepared(commit)).toBeDefined()
      expect(yield* checks.run({ commit, suite: "full", asked_by: "supervisor" })).toMatchObject({ row: { state: "passed" } })
      expect(yield* Stream.runCollect(mergeQueue)).toEqual([])
      yield* passes("first")
      expect(yield* Stream.runCollect(mergeQueue)).toMatchObject([{ change: "first", result: "merged" }])
      const [full] = yield* store.rows("check_result", { suite: "full" })
      expect(yield* store.rows("check_result")).toHaveLength(2)
      // The same tree now uses the base's rules. The exceptional pass belongs only to the first change.
      expect(yield* (yield* Tree).key(commit, "full")).not.toBe(full!.tree_key)
    }).pipe(Effect.provide(team({
      realRecords: true, realQueue: true,
      world: { records: someItems, mstackYaml: { checks: { full: noChecks, timeout_minutes: 5 } } }
    }))))

  it.effect("ten minutes, and then the result comes as a message", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", { broken: "the 31st" })
      yield* news("late")
      yield* sessionOf(writerOf("late"))
      const store = yield* Store
      const answer = yield* Effect.forkChild(handOver("late"))
      yield* store.waitFor(store.row("session", { address: writerOf("late"), state: "waiting" }))
      yield* pass("11 minutes")
      expect(yield* Fiber.join(answer)).toMatchObject({ checks: "later", number: 1 })
      expect((yield* store.row("session", { address: writerOf("late") }))?.state).toBe("busy")
      yield* runChecks(named("late"), "quick")
      const [failed, ...others] = yield* news("late")
      expect(others).toEqual([])
      expect(failed).toMatchObject({ kind: "checks.failed", to: "writer/late", body: { suite: "quick" } })
      expect(yield* stageOf("late")).toBe("writing")
    }).pipe(Effect.provide(team())))

  it.effect("and when they pass after it, the reviewer and the writer are told", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", good)
      yield* news("late")
      yield* sessionOf(writerOf("late"))
      const store = yield* Store
      const answer = yield* Effect.forkChild(handOver("late"))
      yield* store.waitFor(store.row("session", { address: writerOf("late"), state: "waiting" }))
      // The session dies: what was handed over stays
      yield* Fiber.interrupt(answer)
      yield* runChecks(named("late"), "quick")
      expect(kindsOf(yield* news("late"))).toEqual(["review.requested to reviewer/late", "checks.passed to writer/late"])
    }).pipe(Effect.provide(team())))

  it.effect("the same request twice hands over once", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", good)
      yield* sessionOf(writerOf("late"))
      const store = yield* Store
      const requestId = Uuid.make("00000000-0000-4000-8000-000000000002")
      const first = yield* Effect.forkChild(handOver("late", {}, writerOf("late"), { requestId }))
      yield* store.waitFor(store.row("session", { address: writerOf("late"), state: "waiting" }))
      yield* Fiber.interrupt(first)
      // It was handed over, so asking again says so, and that the result comes apart
      expect(yield* handOver("late", {}, writerOf("late"), { requestId })).toMatchObject({ number: 1, checks: "later" })
      expect(yield* store.rows("submission")).toHaveLength(1)
    }).pipe(Effect.provide(team())))
})

describe("two changes that meet in the same lines", () => {
  it.effect("both are told, and none is stopped", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* openChange("other", { item: "WEB-002" })
      yield* write("late", good)
      yield* write("other", { "src/dates.txt": "two\n" })
      expect(yield* submitted("late")).toMatchObject({ meets: [] })
      expect(yield* submitted("other")).toMatchObject({ meets: ["late"], checks: "passed" })
      expect(yield* stageOf("other")).toBe("reviewing")
    }).pipe(Effect.provide(team())))
})
