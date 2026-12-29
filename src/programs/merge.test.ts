import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { chmodSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { architectureFile } from "../core/guidance/fixtures/facturas.ts"
import { Address } from "../core/schema/address.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { ChangeName, Commit, Positive, Text, Uuid } from "../core/schema/ids.ts"
import { Jobs } from "../core/services/host.ts"
import { Files, Git } from "../core/services/platform.ts"
import { Stages } from "../core/services/stages.ts"
import { Store } from "../core/services/store.ts"
import { Checks, Tree } from "../core/services/tree.ts"
import { refusal, reviewerOf, sessionOf } from "../core/stages/fixtures/team.ts"
import { enqueue, enqueueReady, queueNow } from "../core/tree/approve.ts"
import { callProgram, generalCto, owner, refusalOf, role, supervisor } from "../core/tree/fixtures/call.ts"
import { at, inBase, itemRecord, layerShop, recordFiles, recordsOf, Shop, submitted } from "../core/tree/fixtures/shop.ts"
import type { Given, ShopOptions } from "../core/tree/fixtures/shop.ts"
import { makeSignal } from "../core/tree/fixtures/signal.ts"
import { encodePublishing } from "../core/tree/receipt.ts"
import merge from "./merge.ts"
import { itemFile, requestFile } from "./owner-side/fixtures/desk.ts"

const shopTest = (name: string, options: ShopOptions, test: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.provide(layerShop(options)))) as Effect.Effect<void, unknown>)

const root = `"$(dirname "$(git remote get-url origin)")"`
/** The checks of the world, and a line for each run. */
const counted: NonNullable<ShopOptions["mstackYaml"]> = {
  checks: { quick: `echo quick >> ${root}/runs; sh check.sh quick`, full: `echo full >> ${root}/runs; sh check.sh full`, timeout_minutes: 5 }
}
const one: ShopOptions = { mstackYaml: counted, recordFiles: recordsOf("dates") }
const two: ShopOptions = { mstackYaml: counted, recordFiles: { ...recordsOf("dates"), ...recordsOf("sums", { item: "WEB-002" }) } }

const runs = Effect.gen(function*() {
  const text = yield* (yield* Files).readIfThere(join((yield* Shop).root, "runs"))
  return (text ?? "").split("\n").filter((line) => line !== "")
})
const run = callProgram(merge, supervisor, { run: true })
const base = Effect.flatMap(Tree, (tree) => tree.base)
/** With no order they come in any. */
const orders = { batch: ["id"], batch_member: ["batch"], outbox: ["subject", "kind"], flag: ["at"], intent: ["at"], approval: ["change"], event: ["seq"] } as const
const rows = <N extends keyof typeof orders>(table: N) =>
  Effect.flatMap(Store, (store) => store.rows(table, {}, { order: orders[table] as never }))
/** What the supervisor runs alongside review. */
const fullChecks = (commit: string) =>
  Effect.flatMap(Checks, (checks) => checks.run({ commit: Commit.make(commit), suite: "full", asked_by: "supervisor" }))

const approved = (name: string, contents: Readonly<Record<string, string | null>>, given: Given = {}) =>
  submitted(name, contents, { approved: "2026-12-21T10:00:00.000Z", ...given })

describe("a change goes in", () => {
  shopTest("with its merge commit, its receipt, its records and one message", {
    ...one,
    recordFiles: { ...one.recordFiles, "backlog/WEB-002.md": itemRecord("WEB-002", { after: ["WEB-001"] }), "backlog/WEB-003.md": itemRecord("WEB-003", { after: ["WEB-001", "WEB-002"] }) }
  }, Effect.gen(function*() {
    const shop = yield* Shop
    const git = yield* Git
    const { commit } = yield* approved("dates", { "src/new.txt": "new\n" })
    yield* submitted("near", { "src/new.txt": "another\n", "a.txt": "a" }, { item: null })
    yield* submitted("far", { "a.txt": "a" }, { item: null })
    const { answers, code } = yield* run
    const link = yield* base
    expect({ answers, code }).toMatchObject({ code: 0, answers: [{ change: "dates", result: "merged", commit: link }] })

    const info = yield* git.commit(shop.project, link)
    expect(info.parents).toEqual([shop.base, commit])
    expect(info.subject).toBe("Merge dates")
    expect(info.body.trim().split("\n")).toEqual([
      "Mstack-Change: dates",
      "Mstack-Item: WEB-001",
      `Mstack-Reviewed-Commit: ${commit}`,
      "Mstack-Reviewer: reviewer/dates",
      `Mstack-Checked-Tree: ${info.tree}`,
      "Mstack-Batch: b-0001"
    ])
    expect(yield* git.run(shop.project, ["log", "-1", "--format=%(trailers:key=Mstack-Batch,valueonly)", link])).toContain("b-0001")
    expect(yield* (yield* Files).read(join(shop.project, "src/new.txt"))).toBe("new\n")

    const { files, writes } = yield* recordFiles
    expect(files.get("changes/dates.md")).toMatch(new RegExp(`outcome: merged[^]*commit: ${link}[^]*reviewed_commit: ${commit}[^]*rounds: 1[^]*batch: b-0001`))
    expect(files.get("changes/dates.md")).toMatch(/## Reports[^]*The case that failed passes[^]*## Reviews[^]*Round 1, [^]*: pass[^]*the program, on both sides/)
    expect(files.get("backlog/WEB-001.md")).toContain("state: done")
    expect(files.get("decision-log.tsv")).toContain(`Merged at ${link}`)
    expect(writes).toBe(1)

    expect(yield* (yield* Store).row("change", { name: ChangeName.make("dates") })).toMatchObject({ state: "merged" })
    expect(yield* rows("batch")).toMatchObject([{ id: "b-0001", state: "merged", tip_commit: link, base_commit: shop.base }])
    expect(yield* rows("batch_member")).toMatchObject([{ change: "dates", result: "merged", link_commit: link, submission: 1 }])
    expect((yield* rows("intent")).every(({ done_at }) => done_at !== null)).toBe(true)
    expect((yield* rows("event")).filter(({ kind }) => kind.startsWith("batch.")).map(({ data, kind }) => [kind, data])).toEqual([
      ["batch.built", { batch: "b-0001", changes: ["dates"] }],
      ["batch.published", { batch: "b-0001", from: shop.base, to: link, items: ["WEB-001"] }]
    ])
    const sent = yield* rows("outbox")
    expect(sent).toMatchObject([{ kind: "change.merged", address: "line-cto/web", subject: "dates", wakes: "yes" }])
    const body = yield* (yield* Store).readText({ path: sent[0]!.body_path, sha256: sent[0]!.body_sha256 })
    expect(body).toContain("WEB-002")
    expect(body).not.toContain("WEB-003")
    expect(body).toContain("near")
    expect(body).not.toContain("far")

    // Nothing is left to do
    expect(yield* run).toMatchObject({ code: 0, answers: [] })
  }))

  shopTest("one of the documenter is told to the general CTO, and one of a line to its own", {
    ...two,
    lines: ["web", "api"]
  }, Effect.gen(function*() {
    yield* approved("dates", { "docs/use.md": "a" }, { writer: "documenter" })
    yield* approved("sums", { "b.txt": "b" }, { item: "WEB-002", approved: "2026-12-21T11:00:00.000Z" })
    yield* run
    expect((yield* rows("outbox")).map(({ address, kind, subject }) => [kind, subject, address])).toEqual([
      ["change.merged", "dates", "general-cto"],
      ["change.merged", "sums", "line-cto/web"]
    ])
  }))

  shopTest("the oldest approval first, and one that waits for another after it", {
    mstackYaml: counted,
    recordFiles: { ...recordsOf("dates", { after: ["sums"] }), ...recordsOf("sums", { item: "WEB-002" }), ...recordsOf("names", { item: "WEB-003", after: ["never"] }), ...recordsOf("never", { item: "WEB-004" }) }
  }, Effect.gen(function*() {
    yield* approved("dates", { "a.txt": "a" }, { approved: "2026-12-21T09:00:00.000Z" })
    yield* approved("sums", { "b.txt": "b" }, { item: "WEB-002", approved: "2026-12-21T10:00:00.000Z" })
    yield* approved("names", { "c.txt": "c" }, { item: "WEB-003", approved: "2026-12-21T08:00:00.000Z" })
    yield* submitted("never", { "d.txt": "d" }, { item: "WEB-004" })
    expect((yield* run).answers.map(({ change, result }) => [change, result])).toEqual([["sums", "merged"], ["dates", "merged"]])
    expect(yield* inBase("a.txt")).toBe("a")
    expect(yield* inBase("c.txt")).toBeUndefined()
  }))
})

describe("a tree that fails never reaches the base", () => {
  shopTest("one that fails with another and then alone goes back to its writer, and the other one goes in", two, Effect.gen(function*() {
    const shop = yield* Shop
    yield* approved("dates", { broken: "the dates" })
    yield* approved("sums", { "b.txt": "b" }, { item: "WEB-002", approved: "2026-12-21T11:00:00.000Z" })
    const { answers, code } = yield* run
    expect(code).toBe(1)
    expect(answers).toMatchObject([{ change: "dates", result: "failed" }, { change: "sums", result: "merged" }])
    expect(answers[0]!["text"]).toContain("the full checks fail: the dates")
    expect(yield* inBase("broken")).toBeUndefined()
    expect(yield* inBase("b.txt")).toBe("b")
    expect((yield* (yield* Stages).of(ChangeName.make("dates"))).stage).toBe("writing")
    // Each of the two is said once
    expect((yield* rows("outbox")).map(({ address, copy_to, kind, subject }) => [kind, subject, address, copy_to])).toEqual([
      ["merge.failed", "dates", "writer/dates", "line-cto/web"],
      ["change.merged", "sums", "line-cto/web", null]
    ])
    expect((yield* rows("batch_member")).map(({ batch, change, result }) => [batch, change, result].join(" ")).sort()).toEqual([
      "b-0001 dates put_back",
      "b-0001 sums put_back",
      "b-0002 dates failed",
      "b-0003 sums merged"
    ])
    // Every commit of the base is one that the owner made or one whose tree passed
    const passed = new Set((yield* (yield* Store).rows("check_result", { state: "passed" })).map(({ tree_key }) => tree_key))
    const tree = yield* Tree
    for (const commit of (yield* shop.git("rev-list", "--first-parent", `${shop.base}..main`)).split("\n")) {
      expect(passed.has(yield* tree.key(Commit.make(commit), "full"))).toBe(true)
    }
  }))

  shopTest("one that passed alone and fails with what entered before it", {
    ...two,
    mstackYaml: { checks: { quick: "true", full: `echo full >> ${root}/runs; if [ -e a.txt ] && [ -e b.txt ]; then echo they do not go together; exit 1; fi`, timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const dates = yield* approved("dates", { "a.txt": "a" })
    const sums = yield* approved("sums", { "b.txt": "b" }, { item: "WEB-002", approved: "2026-12-21T11:00:00.000Z" })
    yield* fullChecks(dates.commit)
    yield* fullChecks(sums.commit)
    expect(yield* runs).toHaveLength(2)
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged" }, { change: "sums", result: "failed" }])
    // The two together failed twice. Then the first one entered with what it had, and the second one failed twice
    expect(yield* runs).toHaveLength(6)
    expect(yield* inBase("a.txt")).toBe("a")
    expect(yield* inBase("b.txt")).toBeUndefined()
  }))

  shopTest("one whose checks change files that git tracks", {
    ...one,
    mstackYaml: { checks: { quick: "true", full: "echo x > README.md", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const shop = yield* Shop
    yield* approved("dates", { "a.txt": "a" })
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "failed" }])
    expect(yield* base).toBe(shop.base)
  }))

  shopTest("one that was abandoned after the queue was read, and no batch has it", two, Effect.gen(function*() {
    const store = yield* Store
    const stages = yield* Stages
    const dates = yield* approved("dates", { "a.txt": "a" })
    yield* approved("sums", { "b.txt": "b" }, { item: "WEB-002", approved: "2026-12-21T11:00:00.000Z" })
    // Skip the admission scan. `abandon` writes its row right after the queue was read.
    let scans = 0
    const abandoning = Stages.of({
      ...stages,
      open: Effect.tap(stages.open, () => ++scans === 1 ? Effect.void : store.transaction((tx) => tx.update("change", { name: dates.change }, { state: "abandoned", ended_at: tx.at })))
    })
    expect((yield* run.pipe(Effect.provideService(Stages, abandoning))).answers).toMatchObject([{ change: "sums", result: "merged" }])
    expect((yield* rows("batch_member")).map(({ change }) => change)).toEqual(["sums"])
    expect(yield* inBase("a.txt")).toBeUndefined()
  }))

  shopTest("one that no longer merges, with its files", one, Effect.gen(function*() {
    const shop = yield* Shop
    yield* approved("dates", { "src/dates.txt": "mine\n" })
    const now = yield* shop.commit({ "src/dates.txt": "theirs\n" })
    expect(yield* run).toMatchObject({ code: 1, answers: [{ change: "dates", result: "conflict" }] })
    expect(yield* base).toBe(now)
    expect(yield* runs).toEqual([])
    expect(yield* (yield* Store).row("submission", { change: ChangeName.make("dates") })).toMatchObject({ conflict: { base: now, files: ["src/dates.txt"] } })
    expect(yield* rows("batch")).toMatchObject([{ state: "failed" }])
  }))

  shopTest("at the level experiment the quick checks are enough, except for a declared path", {
    ...two,
    level: "experiment",
    mstackYaml: { ...counted, danger: ["b.txt"] },
    recordFiles: {
      ...two.recordFiles, ...recordsOf("names", { item: "WEB-003" }), ...recordsOf("rates", { item: "WEB-004" }),
      ...architectureFile("2026-12-20-sums", { state: "decided", items: ["WEB-002"] })
    }
  }, Effect.gen(function*() {
    yield* approved("names", { "c.txt": "delete every account of the client" }, { item: null })
    yield* approved("rates", { "d.txt": "d" }, { item: null })
    expect((yield* run).answers).toMatchObject([{ result: "merged" }, { result: "merged" }])
    expect(yield* runs).toEqual(["quick"])
    yield* approved("dates", { "a.txt": "a" })
    yield* approved("sums", { "b.txt": "b" }, { item: "WEB-002", approved: "2026-12-21T11:00:00.000Z" })
    expect((yield* run).answers).toMatchObject([{ result: "merged" }, { result: "merged" }])
    // One of the two asks for the full ones, and they are for the two
    expect(yield* runs).toEqual(["quick", "full"])
  }))

  shopTest("at the level experiment, an infrastructure path takes the full checks also when a later change of the batch takes it away", {
    ...two,
    level: "experiment",
    mstackYaml: { ...counted, danger_infrastructure: ["b.txt"] },
    recordFiles: { ...two.recordFiles, ...architectureFile("2026-12-20-dates", { state: "decided", items: ["WEB-001"] }) }
  }, Effect.gen(function*() {
    const shop = yield* Shop
    yield* approved("dates", { "b.txt": "b" })
    const { change, commit } = yield* approved("sums", { "c.txt": "c" }, { item: "WEB-002", approved: "2026-12-21T11:00:00.000Z" })
    // The second was written over the first, and has no `b.txt`: between the base and the tip nothing says it
    const first = yield* shop.git("rev-parse", "refs/mstack/changes/dates")
    const over = Commit.make(yield* shop.git("commit-tree", "-p", first, "-m", "Take it away", `${commit}^{tree}`))
    yield* (yield* Store).transaction((tx) => Effect.andThen(
      tx.update("submission", { change }, { commit: over }),
      tx.update("approval", { change }, { commit: over })
    ))
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged" }, { change: "sums", result: "merged" }])
    expect(yield* runs).toEqual(["full"])
    expect(yield* inBase("b.txt")).toBeUndefined()
    expect(yield* rows("batch")).toHaveLength(1)
  }))
})

describe("at the level experiment a High-risk request takes the full checks", () => {
  const high = {
    ...one,
    level: "experiment",
    recordFiles: {
      ...one.recordFiles,
      "backlog/WEB-001.md": itemFile("WEB-001", { request: "2026-12-20-dates" }),
      "requests/2026-12-20-dates.md": requestFile({ state: "taken", items: ["WEB-001"], risk: "High" })
    }
  } as const

  shopTest("on an ordinary path", high, Effect.gen(function*() {
    yield* approved("dates", { "src/x.ts": "const day = 31\n" })
    expect((yield* run).answers).toMatchObject([{ result: "merged" }])
    expect(yield* runs).toEqual(["full"])
  }))

  shopTest("and when they fail, its writer gets their end", high, Effect.gen(function*() {
    yield* approved("dates", { "src/x.ts": "const day = 31\n", broken: "the users" })
    expect((yield* run).answers).toMatchObject([{ result: "failed" }])
    const [sent] = yield* rows("outbox")
    expect(sent).toMatchObject({ kind: "merge.failed", address: "writer/dates" })
    expect(yield* (yield* Store).readText({ path: sent!.body_path, sha256: sent!.body_sha256 })).toContain("the full checks fail: the users")
  }))
})

describe("the base moves", () => {
  const gated: ShopOptions = {
    ...one,
    mstackYaml: { checks: { quick: "true", full: `echo full >> ${root}/runs; echo here > ${root}/reached; cat ${root}/go > /dev/null; sh check.sh full`, timeout_minutes: 5 } }
  }

  shopTest("in the middle, and it starts again over the new one", gated, Effect.gen(function*() {
    const shop = yield* Shop
    const [reached, go] = [yield* makeSignal("reached"), yield* makeSignal("go")]
    const { commit } = yield* approved("dates", { "a.txt": "a" })
    const pass = yield* Effect.forkChild(run)
    yield* reached.heard
    const other = yield* shop.commit({ "other.txt": "of the owner" })
    yield* go.said
    yield* reached.heard
    // What was checked before is not in the base
    expect(yield* base).toBe(other)
    yield* go.said
    expect((yield* Fiber.join(pass)).answers).toMatchObject([{ change: "dates", result: "merged" }])
    expect((yield* (yield* Git).commit(shop.project, yield* base)).parents).toEqual([other, commit])
    expect(yield* inBase("other.txt")).toBe("of the owner")
    expect(yield* inBase("a.txt")).toBe("a")
    expect(yield* rows("batch")).toMatchObject([{ state: "failed" }, { state: "merged", base_commit: other }])
    expect((yield* rows("batch_member")).map(({ result }) => result)).toEqual(["put_back", "merged"])
    expect((yield* rows("intent")).every(({ done_at }) => done_at !== null)).toBe(true)
    // It did not go through the queue
    expect(yield* rows("flag")).toMatchObject([{ subject: "outside-the-queue", state: "open" }])
  }))

  shopTest("in the middle to one that fails with it, and it does not go in", gated, Effect.gen(function*() {
    const shop = yield* Shop
    const [reached, go] = [yield* makeSignal("reached"), yield* makeSignal("go")]
    yield* approved("dates", { "a.txt": "a" })
    const pass = yield* Effect.forkChild(run)
    yield* reached.heard
    const other = yield* shop.commit({ broken: "by the owner" })
    yield* go.said
    for (const _ of ["the first", "the second"]) {
      yield* reached.heard
      yield* go.said
    }
    expect((yield* Fiber.join(pass)).answers).toMatchObject([{ change: "dates", result: "failed" }])
    expect(yield* base).toBe(other)
  }))

  shopTest("did not move since the full checks, and nothing runs", one, Effect.gen(function*() {
    const { commit } = yield* approved("dates", { "a.txt": "a" })
    expect(yield* fullChecks(commit)).toMatchObject({ row: { state: "passed" } })
    expect(yield* runs).toEqual(["full"])
    expect((yield* run).answers).toMatchObject([{ result: "merged" }])
    expect(yield* runs).toEqual(["full"])
  }))

  shopTest("only in what the checks do not look at, and nothing runs", one, Effect.gen(function*() {
    const shop = yield* Shop
    const { commit } = yield* approved("dates", { "a.txt": "a" })
    yield* fullChecks(commit)
    yield* shop.commit({ "docs/use.md": "another text" })
    expect((yield* run).answers).toMatchObject([{ result: "merged" }])
    expect(yield* runs).toEqual(["full"])
  }))

  shopTest("without the queue between two passes, and it is one flag", two, Effect.gen(function*() {
    const shop = yield* Shop
    yield* approved("dates", { "a.txt": "a" })
    yield* run
    expect(yield* rows("flag")).toEqual([])
    const outside = yield* shop.commit({ "by-hand.txt": "x" }, "Fix it by hand")
    yield* run
    yield* run
    const [flag, ...more] = yield* rows("flag")
    expect(more).toEqual([])
    expect(yield* (yield* Store).readText({ path: flag!.text_path, sha256: flag!.text_sha256 })).toContain(`${outside} Fix it by hand`)
    expect((yield* rows("outbox")).filter(({ kind }) => kind === "flag")).toMatchObject([{ address: "general-cto" }])
  }))
})

describe("the project's folder has work of a person", () => {
  const listed = Effect.flatMap(Shop, (shop) => shop.git("status", "--porcelain"))

  shopTest("in other files, and it stays as it was", one, Effect.gen(function*() {
    const shop = yield* Shop
    yield* approved("dates", { "src/dates.txt": "new\n" })
    yield* shop.edit({ "README.md": "half written", "notes.txt": "mine" })
    const before = yield* listed
    expect((yield* run).answers).toMatchObject([{ result: "merged" }])
    expect(yield* listed).toBe(before)
    const files = yield* Files
    expect(yield* files.read(join(shop.project, "README.md"))).toBe("half written")
    expect(yield* files.read(join(shop.project, "notes.txt"))).toBe("mine")
    expect(yield* files.read(join(shop.project, "src/dates.txt"))).toBe("new\n")
  }))

  shopTest("in a file that changes: nothing is touched, the owner is told once, and it goes in when it is free", one, Effect.gen(function*() {
    const shop = yield* Shop
    const files = yield* Files
    yield* approved("dates", { "src/dates.txt": "new\n", "a.txt": "a" })
    yield* shop.edit({ "src/dates.txt": "half written", "notes.txt": "mine" })
    const before = yield* listed
    for (const _ of ["the first time", "and again"]) {
      const { answers, code } = yield* run
      expect(code).toBe(1)
      expect(answers).toMatchObject([{ change: "dates", result: "put-back" }])
      expect(answers[0]!["text"]).toContain("src/dates.txt")
    }
    expect(yield* base).toBe(shop.base)
    expect(yield* listed).toBe(before)
    expect(yield* files.read(join(shop.project, "src/dates.txt"))).toBe("half written")
    expect(yield* files.info(join(shop.project, "a.txt"))).toBeUndefined()
    expect(yield* rows("batch")).toMatchObject([{ state: "publishing" }])
    expect(yield* rows("intent")).toEqual([])

    const notices = [...(yield* recordFiles).files].filter(([path]) => path.startsWith("notices/"))
    expect(notices).toHaveLength(1)
    expect(notices[0]![1]).toContain("- src/dates.txt")
    expect(notices[0]![1]).toContain("- Que dates funcione")
    expect((yield* rows("outbox")).map(({ address, kind, wakes }) => [kind, address, wakes])).toEqual([["notice", "controller", "yes"]])

    yield* shop.git("checkout", "--", "src/dates.txt")
    expect((yield* run).answers).toMatchObject([{ result: "merged" }])
    expect(yield* files.read(join(shop.project, "notes.txt"))).toBe("mine")
    expect(yield* runs).toEqual(["full"])
  }))

  for (const flag of ["--skip-worktree", "--assume-unchanged"]) {
    shopTest(`in a file that git was told not to look at with ${flag}: the owner is told once, and it is not lost`, one, Effect.gen(function*() {
      const shop = yield* Shop
      const path = join(shop.project, "src/dates.txt")
      yield* approved("dates", { "src/dates.txt": "of the change\n" })
      yield* shop.git("update-index", flag, "src/dates.txt")
      yield* shop.edit({ "src/dates.txt": "my local settings\n" })
      for (const _ of ["the first time", "and again"]) {
        expect(yield* run).toMatchObject({ code: 1, answers: [{ change: "dates", result: "put-back" }] })
        expect(yield* (yield* Files).read(path)).toBe("my local settings\n")
      }
      expect(yield* base).toBe(shop.base)
      expect((yield* rows("outbox")).map(({ kind }) => kind)).toEqual(["notice"])
      yield* shop.git("update-index", flag.replace("--", "--no-"), "src/dates.txt")
      yield* shop.git("checkout", "--", "src/dates.txt")
      expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged" }])
    }))
  }

  for (const [what, content] of [["took the tail off", "one\n"], ["deleted", null], ["emptied", ""]] as const) {
    const waitsFor = Effect.gen(function*() {
      const shop = yield* Shop
      const before = yield* listed
      expect(yield* run).toMatchObject({ code: 1, answers: [{ change: "dates", result: "put-back" }] })
      expect(yield* listed).toBe(before)
      expect(yield* (yield* Files).readIfThere(join(shop.project, "src/dates.txt"))).toBe(content ?? undefined)
      expect((yield* rows("outbox")).map(({ kind }) => kind)).toEqual(["notice"])
      yield* shop.git("checkout", "--", "src/dates.txt")
      expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged" }])
      expect(yield* listed).toBe("")
    })
    const contents = Effect.flatMap(Shop, (shop) =>
      Effect.map((shop.git("show", "main:src/dates.txt")), (text) => ({ "src/dates.txt": `${text}\nten\n` })))

    shopTest(`in a file that a person ${what}, after a pass that found git locked`, one, Effect.gen(function*() {
      const shop = yield* Shop
      const files = yield* Files
      yield* approved("dates", yield* contents)
      const lock = join(shop.project, ".git", "index.lock")
      yield* files.write(lock, "")
      expect(yield* Effect.flip(run)).toMatchObject({ _tag: "Unavailable", needs: lock })
      expect(yield* rows("intent")).toEqual([])
      yield* files.remove(lock)
      yield* shop.edit({ "src/dates.txt": content })
      yield* waitsFor
      expect(yield* runs).toEqual(["full"])
    }))

    shopTest(`in a file that a person ${what}, after a pass that was cut before git began`, one, Effect.gen(function*() {
      yield* cutMerge(yield* contents)
      yield* (yield* Shop).edit({ "src/dates.txt": content })
      yield* waitsFor
    }))
  }

  shopTest("and a git that was cut left its lock: it goes in", one, Effect.gen(function*() {
    const lock = join((yield* Shop).project, ".git", "index.lock")
    yield* approved("dates", { "a.txt": "a" })
    yield* (yield* Files).write(lock, "")
    // The last commit of a person was before it
    yield* Effect.sync(() => [[lock, 120_000], [join(lock, "..", "COMMIT_EDITMSG"), 240_000]].forEach(([path, ago]) => {
      const then = new Date(Date.now() - Number(ago))
      utimesSync(String(path), then, then)
    }))
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged" }])
    expect(yield* (yield* Files).info(lock)).toBeUndefined()
  }))

  shopTest("in nothing, and a name changes only in its capitals: it goes in, and nobody is told", one, Effect.gen(function*() {
    const shop = yield* Shop
    yield* approved("dates", { "src/dates.txt": null, "src/Dates.txt": `${yield* shop.git("show", "main:src/dates.txt")}\n` })
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged" }])
    expect(yield* listed).toBe("")
    expect((yield* rows("outbox")).map(({ kind }) => kind)).toEqual(["change.merged"])
  }))

  shopTest("in a merge that is not finished: the owner is told once, nothing is touched, and it goes in when it is", one, Effect.gen(function*() {
    const shop = yield* Shop
    yield* shop.git("branch", "up", yield* shop.change("up", { "docs/use.md": "of the branch\n" }))
    const from = yield* shop.commit({ "docs/use.md": "of the base\n" })
    yield* approved("dates", { "a.txt": "a" })
    yield* Effect.flip(shop.git("merge", "up"))
    const before = yield* listed
    expect(before).toBe("UU docs/use.md")
    for (const _ of ["the first time", "and again"]) {
      const { answers, code } = yield* run
      expect({ answers, code }).toMatchObject({ code: 1, answers: [{ change: "dates", result: "put-back" }] })
      expect(answers[0]!["text"]).toContain("somebody began a merge")
    }
    expect(yield* listed).toBe(before)
    expect(yield* base).toBe(from)
    const notices = [...(yield* recordFiles).files].filter(([path]) => path.startsWith("notices/"))
    expect(notices).toHaveLength(1)
    expect(notices[0]![1]).toContain("git merge")
    expect(notices[0]![1]).toContain("- docs/use.md")
    expect(notices[0]![1]).not.toContain("sin guardar")
    expect((yield* rows("outbox")).map(({ kind }) => kind)).toEqual(["notice"])
    yield* shop.git("merge", "--abort")
    expect((yield* run).answers).toMatchObject([{ result: "merged" }])
    expect(yield* runs).toEqual(["full"])
  }))

  shopTest("and git has it locked after a pass that was cut: the owner is told, and the pass is not forgotten", one, Effect.gen(function*() {
    const shop = yield* Shop
    const files = yield* Files
    const { to } = yield* cutMerge({ "a.txt": "a" })
    const lock = join(shop.project, ".git", "ORIG_HEAD.lock")
    yield* shop.edit({ "a.txt": "a" })
    yield* files.write(lock, `${"1".repeat(40)}\n`)
    yield* Effect.sync(() => utimesSync(lock, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000)))
    expect(yield* run).toMatchObject({ code: 1, answers: [{ change: "dates", result: "put-back" }] })
    expect((yield* rows("outbox")).map(({ kind }) => kind)).toEqual(["notice"])
    expect((yield* rows("intent")).map(({ done_at }) => done_at)).toEqual([null])
    yield* files.remove(lock)
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged", commit: to }])
    expect(yield* listed).toBe("")
  }))

  shopTest("that git cannot write, and nothing says why: it is one flag, and it goes in when it can", one, Effect.gen(function*() {
    const shop = yield* Shop
    const refs = join(shop.project, ".git", "refs", "heads")
    yield* approved("dates", { "a.txt": "a", "src/dates.txt": "new\n" })
    yield* Effect.acquireUseRelease(
      Effect.sync(() => chmodSync(refs, 0o555)),
      () => Effect.gen(function*() {
        for (const _ of ["the first time", "and again"]) expect(yield* Effect.flip(run)).toMatchObject({ _tag: "GitRefused" })
      }),
      () => Effect.sync(() => chmodSync(refs, 0o755))
    )
    expect(yield* rows("flag")).toMatchObject([{ subject: "b-0001" }])
    expect((yield* rows("outbox")).map(({ kind }) => kind)).toEqual(["flag"])
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged" }])
    expect(yield* listed).toBe("")
  }))

  shopTest("after a merge that was cut there: it is a flag, nothing is touched, and it is finished when the file is free", one, Effect.gen(function*() {
    const shop = yield* Shop
    const files = yield* Files
    const { commit } = yield* cutMerge({ "src/dates.txt": "new\n", "a.txt": "a\n" })
    // Git wrote one of the two, and then a person wrote in the other
    yield* shop.edit({ "a.txt": "a\n", "src/dates.txt": "of a person" })
    for (const _ of ["the first time", "and again"]) {
      expect(yield* Effect.flip(run)).toMatchObject({ _tag: "Unavailable" })
    }
    expect(yield* files.read(join(shop.project, "src/dates.txt"))).toBe("of a person")
    expect(yield* base).toBe(shop.base)
    expect(yield* rows("flag")).toMatchObject([{ subject: "b-0001" }])
    yield* shop.edit({ "src/dates.txt": "new\n" })
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged" }])
    expect((yield* (yield* Git).commit(shop.project, yield* base)).parents).toEqual([shop.base, commit])
    expect(yield* listed).toBe("")
  }))
})

/** What a pass that was killed right after its intent leaves. */
const cutMerge = Effect.fnUntraced(function*(contents: Readonly<Record<string, string>>) {
  const shop = yield* Shop
  const git = yield* Git
  const store = yield* Store
  const { change, commit } = yield* approved("dates", contents)
  const tree = yield* git.mergeTree(shop.project, shop.base, commit)
  if (tree._tag === "Conflict") throw new Error("the test has a conflict")
  const from = Commit.make(shop.base)
  const to = Commit.make(yield* git.commitTree(shop.project, { tree: tree.tree, parents: [from, commit], message: "Merge dates", author: { name: "mstack", email: "mstack@localhost" } }))
  const batch = "b-0001" as never
  const key = yield* (yield* Tree).key(to, "full")
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      yield* tx.insert("batch", { id: batch, base_commit: from, tip_commit: to, tip_tree: Commit.make(tree.tree), state: "publishing", at: tx.at })
      yield* tx.insert("batch_member", { batch, position: Positive.make(1), change, submission: Positive.make(1), link_commit: to, result: "waiting" })
      yield* tx.intend({
        kind: "publish",
        subject: batch,
        data: encodePublishing({
          batch,
          from,
          to,
          key,
          members: [{ change, item: "WEB-001" as never, line: "web" as never, writer: Address.make("writer/dates"), submission: 1 as never, reviewed: commit, link: to, rounds: 1 as never, approved_by: Address.make("general-cto") }]
        })
      })
    })
  )
  return { commit, from, to }
})

describe("a pass that was cut", () => {
  shopTest("before git moved the base, is finished by the next one", one, Effect.gen(function*() {
    const { to } = yield* cutMerge({ "a.txt": "a" })
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged", commit: to }])
    expect(yield* base).toBe(to)
    expect(yield* runs).toEqual([])
  }))

  shopTest("after git wrote the files and before it moved the base, is finished, and nobody is asked about it", one, Effect.gen(function*() {
    const shop = yield* Shop
    const { from, to } = yield* cutMerge({ "a.txt": "a", "src/dates.txt": "new\n" })
    yield* shop.git("merge", "--ff-only", to)
    yield* shop.git("update-ref", "refs/heads/main", from)
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged", commit: to }])
    expect(yield* shop.git("status", "--porcelain")).toBe("")
    expect((yield* rows("outbox")).map(({ kind }) => kind)).toEqual(["change.merged"])
  }))

  shopTest("after git moved the base, has its receipt written once", one, Effect.gen(function*() {
    const { from, to } = yield* cutMerge({ "a.txt": "a" })
    yield* (yield* Tree).publish(from, to)
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged", commit: to }])
    expect((yield* run).answers).toEqual([])
    expect((yield* rows("outbox")).map(({ kind }) => kind)).toEqual(["change.merged"])
    expect((yield* recordFiles).writes).toBe(1)
    expect(yield* rows("flag")).toEqual([])
  }))

  shopTest("after the records were written, does not write them again", one, Effect.gen(function*() {
    const { from, to } = yield* cutMerge({ "a.txt": "a" })
    const [intent] = yield* rows("intent")
    yield* (yield* Tree).publish(from, to)
    yield* run
    const before = yield* recordFiles
    yield* (yield* Store).transaction((tx) =>
      Effect.gen(function*() {
        yield* tx.intend({ kind: "publish", subject: "b-0001", data: intent!.data })
        yield* tx.update("change", { name: ChangeName.make("dates") }, { state: "open", ended_at: null })
      })
    )
    yield* run
    expect(before.writes).toBe(1)
    expect(yield* recordFiles).toEqual(before)
    expect((yield* rows("outbox")).map(({ kind }) => kind)).toEqual(["change.merged"])
  }))

  shopTest("when the base went elsewhere meanwhile, is made again", one, Effect.gen(function*() {
    const shop = yield* Shop
    yield* cutMerge({ "a.txt": "a" })
    const other = yield* shop.commit({ "other.txt": "x" })
    expect((yield* run).answers).toMatchObject([{ change: "dates", result: "merged" }])
    expect((yield* (yield* Git).commit(shop.project, yield* base)).parents[0]).toBe(other)
    expect(yield* inBase("a.txt")).toBe("a")
  }))

  shopTest("in the middle of its checks, is made again", one, Effect.gen(function*() {
    const shop = yield* Shop
    yield* approved("dates", { "a.txt": "a" })
    yield* (yield* Store).transaction((tx) =>
      Effect.gen(function*() {
        yield* tx.insert("batch", { id: "b-0007" as never, base_commit: Commit.make(shop.base), tip_commit: null, tip_tree: null, state: "building", at: at("2026-12-21T10:00:00.000Z") })
        yield* tx.insert("batch_member", { batch: "b-0007" as never, position: 1 as never, change: ChangeName.make("dates"), submission: 1 as never, link_commit: null, result: "waiting" })
      })
    )
    expect((yield* run).answers).toMatchObject([{ result: "merged" }])
    expect((yield* rows("batch")).map(({ id, state }) => [id, state]).sort()).toEqual([["b-0007", "failed"], ["b-0008", "merged"]])
  }))
})

describe("after the merge", () => {
  shopTest("the base goes to the remote, and the workspace of the change goes when it is saved", {
    ...one,
    mstackYaml: { ...counted, merge: { push: "backup" } }
  }, Effect.gen(function*() {
    const shop = yield* Shop
    const files = yield* Files
    const remote = join(shop.root, "backup.git")
    yield* shop.git("init", "--quiet", "--bare", remote)
    yield* shop.git("remote", "add", "backup", remote)
    const { folder } = yield* shop.workspace("dates")
    yield* approved("dates", { "a.txt": "a" })
    expect((yield* run).answers).toMatchObject([{ result: "merged" }])
    expect(yield* (yield* Git).resolve(remote, "refs/heads/main")).toBe(yield* base)
    expect(yield* files.info(folder)).toBeUndefined()
    expect(yield* (yield* Git).resolve(shop.project, "refs/mstack/saves/dates")).toBeDefined()
  }))

  shopTest("the base goes to the remote also when dsh takes no more jobs", {
    ...one,
    mstackYaml: { ...counted, merge: { push: "backup" } }
  }, Effect.gen(function*() {
    const shop = yield* Shop
    const remote = join(shop.root, "backup.git")
    yield* shop.git("init", "--quiet", "--bare", remote)
    yield* shop.git("remote", "add", "backup", remote)
    yield* approved("dates", { "a.txt": "a" })
    const full = Layer.mock(Jobs)({ start: () => Effect.fail(new Unavailable({ needs: "dsh", says: "background job limit reached" })) })
    expect(yield* run.pipe(Effect.provide(full))).toMatchObject({ code: 0, answers: [{ result: "merged" }] })
    expect(yield* (yield* Git).resolve(remote, "refs/heads/main")).toBe(yield* base)
  }))

  shopTest("a remote that does not answer takes nothing back", {
    ...one,
    mstackYaml: { ...counted, merge: { push: "backup" } }
  }, Effect.gen(function*() {
    yield* (yield* Shop).git("remote", "add", "backup", join((yield* Shop).root, "is not there"))
    yield* approved("dates", { "a.txt": "a" })
    expect(yield* run).toMatchObject({ code: 0, answers: [{ result: "merged" }] })
  }))

  shopTest("a workspace with a session in a turn stays", one, Effect.gen(function*() {
    const { folder } = yield* (yield* Shop).workspace("dates")
    yield* approved("dates", { "a.txt": "a" })
    yield* (yield* Store).transaction((tx) =>
      tx.insert("session", {
        id: Uuid.make("aaaaaaaa-0000-4000-8000-000000000000"),
        address: Address.make("writer/dates"),
        role: "writer",
        change: ChangeName.make("dates"),
        account: "main" as never,
        model: Text.make("model-a"),
        effort: "high",
        workspace: Text.make(folder),
        wanted: "run",
        state: "busy",
        dsh_session: null,
        brief_path: null,
        brief_sha256: null,
        turn: 1 as never,
        tokens: 1 as never,
        last_seen_at: null,
        end_reason: null
      })
    )
    yield* run
    expect(yield* (yield* Files).info(folder)).toBeDefined()
  }))
})

describe("who runs the queue", () => {
  shopTest("only the supervisor", one, Effect.gen(function*() {
    expect(yield* refusalOf(merge, generalCto, { run: true })).toBe("not-the-supervisor")
    expect(yield* refusalOf(merge, owner, { run: true })).toBe("not-yours")
    expect(yield* Effect.flip(callProgram(merge, supervisor, {}))).toMatchObject({ _tag: "Misused" })
  }))

  shopTest("one pass at a time", one, Effect.gen(function*() {
    const store = yield* Store
    yield* approved("dates", { "a.txt": "a" })
    yield* Effect.scoped(Effect.gen(function*() {
      yield* store.lease("merge", "1 minute")
      expect(yield* Effect.flip(run)).toMatchObject({ _tag: "Unavailable", needs: "the merge queue" })
    }))
    expect((yield* run).answers).toHaveLength(1)
  }))
})

describe("the supervisor queues a change", () => {
  const passedAll = Effect.fnUntraced(function*(name: string, contents: Readonly<Record<string, string | null>>, given: Given = {}) {
    const reviewer = given.reviewer ?? (yield* sessionOf(reviewerOf(name), { state: "ended" })).id
    const made = yield* submitted(name, contents, { ...given, reviewer })
    yield* Effect.flatMap(Checks, (checks) => checks.run({ commit: made.commit, suite: "quick", asked_by: "supervisor" }))
    yield* fullChecks(made.commit)
    return made
  })

  shopTest("the exact commit that was reviewed, in order of readiness", two, Effect.gen(function*() {
    const sums = yield* passedAll("sums", { "b.txt": "b" }, { item: "WEB-002" })
    const dates = yield* passedAll("dates", { "a.txt": "a" })
    const stages = yield* Stages
    const first = yield* stages.of(sums.change)
    const second = yield* stages.of(dates.change)
    expect(first).toMatchObject({ stage: "approving", owes: null })
    yield* enqueueReady
    yield* enqueueReady
    expect(yield* rows("approval")).toEqual([
      { ...dates, by: "supervisor", at: second.since },
      { ...sums, by: "supervisor", at: first.since }
    ])
    expect((yield* queueNow).map(({ facts }) => facts.change.name)).toEqual(["sums", "dates"])
    expect((yield* rows("event")).filter(({ kind }) => kind === "change.approved")).toHaveLength(2)
    expect(yield* (yield* Store).rows("outbox", { kind: "happened" })).toHaveLength(2)
  }))

  shopTest("twice with one id, and it is once", one, Effect.gen(function*() {
    yield* passedAll("dates", { "a.txt": "a" })
    const id = "bbbbbbbb-0000-4000-8000-000000000000"
    const first = yield* callProgram(merge, supervisor, { run: true }, { id })
    expect(first.answers).toMatchObject([{ result: "merged" }])
    expect(yield* callProgram(merge, supervisor, { run: true }, { id })).toEqual(first)
    expect(yield* rows("approval")).toHaveLength(1)
  }))

  shopTest("a 2.0.3 change waiting for its CTO enters on the next pass, and an older approval stays queued", {
    mstackYaml: counted,
    recordFiles: { ...recordsOf("dates", { after: ["never"] }), ...recordsOf("sums", { item: "WEB-002", after: ["never"] }), ...recordsOf("never", { item: "WEB-003" }) }
  }, Effect.gen(function*() {
    const dates = yield* passedAll("dates", { "a.txt": "a" })
    const sums = yield* approved("sums", { "b.txt": "b" }, { item: "WEB-002" })
    const [old] = yield* rows("approval")
    expect(old).toMatchObject({ ...sums, by: "general-cto" })
    expect((yield* queueNow).map(({ facts }) => facts.change.name)).toEqual(["sums"])
    for (const _ of [1, 2]) {
      expect((yield* run).answers).toEqual([])
      expect(yield* rows("approval")).toMatchObject([{ ...dates, by: "supervisor" }, old!])
      expect((yield* queueNow).map(({ facts }) => facts.change.name)).toEqual(["sums", "dates"])
      expect(yield* (yield* Store).rows("outbox", { kind: "happened" })).toMatchObject([{ subject: "dates", wakes: "no" }])
    }
  }))

  const refused = (name: string) => refusal(enqueue(ChangeName.make(name)))

  shopTest("and is refused with no pass, with a pass of another commit, and with checks that did not pass", two, Effect.gen(function*() {
    const store = yield* Store
    yield* submitted("nothing", {}, { submit: false, item: null })
    expect(yield* refused("nothing")).toBe("no-review")
    yield* submitted("read", { "c.txt": "c" }, { review: "running", item: null })
    expect(yield* refused("read")).toBe("no-review")
    yield* submitted("wrong", { "d.txt": "d" }, { review: "failed", item: null })
    expect(yield* refused("wrong")).toBe("no-review")
    const dates = yield* submitted("dates", { "a.txt": "a" })
    expect(yield* refused("dates")).toBe("checks-not-passed")
    const sums = yield* passedAll("sums", { broken: "b" }, { item: "WEB-002" })
    expect(yield* refused("sums")).toBe("checks-not-passed")
    const row = yield* store.row("submission", { change: dates.change })
    yield* store.transaction((tx) => tx.insert("submission", { ...row!, number: Positive.make(2), commit: sums.commit }))
    expect(yield* refused("dates")).toBe("commit-moved")
    expect(yield* rows("approval")).toEqual([])
  }))

  shopTest("and is refused for one that is not there, or has ended", one, Effect.gen(function*() {
    expect(yield* refused("never")).toBe("no-such-change")
    yield* approved("dates", { "a.txt": "a" })
    yield* run
    expect(yield* refused("dates")).toBe("no-such-change")
  }))

  shopTest("no role can run the queue or name a change to merge", one, Effect.gen(function*() {
    yield* passedAll("dates", { "a.txt": "a" })
    for (const caller of [generalCto, role("line-cto", "line-cto/web"), role("infrastructure-cto", "infrastructure-cto"), role("writer", "writer/dates")]) {
      expect(yield* refusalOf(merge, caller, { change: "dates" })).toBe("not-the-supervisor")
      expect(yield* refusalOf(merge, caller, { run: true })).toBe("not-the-supervisor")
    }
    expect(yield* Effect.flip(callProgram(merge, supervisor, { change: "dates" }))).toMatchObject({ _tag: "Misused" })
    expect(yield* rows("approval")).toEqual([])
  }))

  shopTest("and not what its own session reviewed", one, Effect.gen(function*() {
    const { id } = yield* sessionOf(Address.make("general-cto"))
    yield* passedAll("dates", { "a.txt": "a" }, { writer: "general-cto", reviewer: id })
    expect(yield* refused("dates")).toBe("not-your-own")
    expect((yield* run).answers).toEqual([])
    expect(yield* rows("approval")).toEqual([])
    expect(yield* base).toBe((yield* Shop).base)
  }))

  shopTest("and not one that brings back the records of before", one, Effect.gen(function*() {
    yield* passedAll("dates", { "mstack/state.md": "old" })
    const store = yield* Store
    expect((yield* run).answers).toEqual([])
    expect(yield* rows("approval")).toEqual([])
    expect((yield* (yield* Stages).of(ChangeName.make("dates"))).stage).toBe("writing")
    expect(yield* refused("dates")).toBe("given-back")
    const sent = yield* store.rows("outbox", { kind: "change.directed" })
    expect(sent).toMatchObject([{ from_address: "supervisor", address: "writer/dates" }])
    expect(yield* store.readText({ path: sent[0]!.body_path, sha256: sent[0]!.body_sha256 })).toContain("old-records: it adds files of the mstack before this one")
    expect(yield* base).toBe((yield* Shop).base)
  }))
})
