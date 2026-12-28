import { describe, expect, it } from "@effect/vitest"
import { Clock, Context, Deferred, Effect, Exit, Fiber, Layer, Logger } from "effect"
import type { Scope } from "effect"
import { TestClock } from "effect/testing"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { World, WorldOptions } from "../../../test/support/world.ts"
import { readDecisionLog } from "../schema/records/index.ts"
import type { DecisionLogRow } from "../schema/records/index.ts"
import type { Refused } from "../schema/errors.ts"
import { Files, Git, Locks, Processes } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import type { NewRecord } from "../services/records.ts"
import { killedAtEach } from "./fixtures/killed.ts"
import { changeText, itemText, requestText, rulesText, valueOf } from "./fixtures/values.ts"
import { layerSystem, recordsOf, withRecords } from "./fixtures/world.ts"
import { writeLock } from "./places.ts"

type Service = Records["Service"]

const test = (
  name: string,
  options: WorldOptions,
  body: (records: Service, world: World) => Effect.Effect<void, unknown, Scope.Scope | Git | Files | Processes | Locks>
) =>
  it.live(name, () =>
    Effect.gen(function*() {
      const { records, world } = yield* withRecords(options)
      yield* Effect.flatMap(Records, (one) => body(one, world)).pipe(Effect.provide(records))
    }).pipe(Effect.provide(layerSystem)))

const item = (id: string, header = {}, rev = 0): NewRecord => ({ kind: "backlog", id, rev, value: valueOf("backlog", itemText(id, header)) })
const change = (name: string, header = {}, rev = 0): NewRecord => ({ kind: "change", id: name, rev, value: valueOf("change", changeText(name, header)) })
const by = { message: "Write a record", by: "general-cto" }
const row: DecisionLogRow = {
  at: "2026-12-23T12:00:00.000Z" as never,
  actor: "general-cto" as never,
  subject: "WEB-001",
  decision: "It goes first",
  why: "The owner waits for it",
  evidence: "requests/x"
}

const refusedBy = <A>(work: Effect.Effect<A, unknown, never>) => Effect.map(Effect.flip(work), (error) => (error as Refused).rule)
const commits = (world: World) => Effect.map(world.git("rev-list", "--count", "mstack/records"), Number)

describe("a write", () => {
  test("is one commit with its author and its subject, and the next one needs its rev", {}, (records, world) =>
    Effect.gen(function*() {
      const written = yield* records.write({ records: [item("WEB-001")], log: [row], message: "Prepare WEB-001", by: "line-cto/web" })
      expect(written.records).toEqual([{ kind: "backlog", id: "WEB-001", rev: 1 }])
      expect(yield* world.git("log", "-1", "--format=%H %an %s", "mstack/records")).toBe(`${written.commit} line-cto/web Prepare WEB-001`)
      expect(yield* records.commit).toBe(written.commit)
      expect((yield* records.get("backlog", "WEB-001")).value.header.rev).toBe(1)
      expect(yield* records.decisionLog).toEqual([row])
      yield* records.write({ records: [item("WEB-001", { priority: 3 }, 1)], ...by })
      expect((yield* records.get("backlog", "WEB-001")).value.header).toMatchObject({ rev: 2, priority: 3 })
    }))

  test("leaves the checkout as the branch, and the base as it was", {}, (records, world) =>
    Effect.gen(function*() {
      yield* records.write({ records: [item("WEB-001")], ...by })
      expect(readFileSync(join(world.records, "backlog/WEB-001.md"), "utf8")).toContain("id: WEB-001")
      expect(yield* (yield* Git).dirtyFiles(world.records)).toEqual([])
      expect(yield* world.git("rev-parse", "main")).toBe(world.base)
    }))

  test("keeps what a person edited in the checkout, and is done all the same", {}, (records, world) =>
    Effect.gen(function*() {
      yield* records.write({ records: [item("WEB-001")], ...by })
      const file = join(world.records, "backlog/WEB-001.md")
      writeFileSync(file, "mine")
      yield* records.write({ records: [item("WEB-001", { priority: 3 }, 1)], ...by })
      expect(readFileSync(file, "utf8")).toBe("mine")
      expect((yield* records.get("backlog", "WEB-001")).value.header.rev).toBe(2)
    }))

  test("makes the checkout again when it is not there", {}, (records, world) =>
    Effect.gen(function*() {
      yield* world.git("worktree", "remove", "--force", world.records)
      yield* records.write({ records: [item("WEB-001")], ...by })
      expect(existsSync(join(world.records, "backlog/WEB-001.md"))).toBe(true)
    }))

  test("of several is all of it or nothing", {}, (records, world) =>
    Effect.gen(function*() {
      expect(yield* refusedBy(records.write({ records: [item("WEB-001"), item("WEB-002", {}, 4)], ...by }))).toBe("other-rev")
      expect(yield* commits(world)).toBe(1)
      expect(yield* records.find("backlog", "WEB-001")).toBeUndefined()
    }))

  test("may take one out, and its history stays", {}, (records, world) =>
    Effect.gen(function*() {
      yield* records.write({ records: [item("WEB-001")], ...by })
      yield* records.write({ records: [item("WEB-001", { priority: 3 }, 1), item("WEB-002")], ...by })
      const its = records.history("backlog", "WEB-001")
      expect((yield* its).map(({ value: { header: { priority, rev } } }) => [rev, priority])).toEqual([[2, 3], [1, 10]])
      expect(yield* records.history("backlog", "WEB-003")).toEqual([])
      expect(yield* refusedBy(records.write({ removes: [{ kind: "backlog", id: "WEB-001", rev: 1 }], ...by }))).toBe("other-rev")

      yield* records.write({ removes: [{ kind: "backlog", id: "WEB-001", rev: 2 }], records: [item("WEB-002", { priority: 1 }, 1)], ...by })
      expect(yield* commits(world)).toBe(4)
      expect((yield* records.list("backlog")).map(({ id, value }) => [id, value.header.priority])).toEqual([["WEB-002", 1]])
      expect(existsSync(join(world.records, "backlog/WEB-001.md"))).toBe(false)
      expect(yield* (yield* Git).dirtyFiles(world.records)).toEqual([])
      expect((yield* its).map(({ value }) => value.header.rev)).toEqual([2, 1])
    }))

  test("that is made from what is there never loses a line of another one, and is nothing when there is nothing", {}, (records, world) =>
    Effect.gen(function*() {
      const adds = Effect.map(records.decisionLog, (rows) => ({ log: [{ ...row, subject: `WEB-00${rows.length + 1}` }], ...by }))
      yield* Effect.all(Array.from({ length: 8 }, () => records.writeFrom(adds)), { concurrency: "unbounded" })
      expect((yield* records.decisionLog).map(({ subject }) => subject)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((one) => `WEB-00${one}`))
      expect(yield* records.writeFrom(Effect.succeed(undefined))).toBeUndefined()
      expect(yield* commits(world)).toBe(9)
      expect(yield* Effect.flip(records.writeFrom(Effect.fail("why")))).toBe("why")
    }))

  test("is held to what it was decided from, also to what it does not write", {}, (records, world) =>
    Effect.gen(function*() {
      const commit = yield* records.commit
      const read = (...kinds: ReadonlyArray<NewRecord["kind"]>) => ({ commit, kinds })
      yield* records.write({ records: [item("WEB-001")], ...by })
      expect(yield* records.write({ records: [item("WEB-002")], ...by, read: read("change", "project") })).toMatchObject({ records: [{ id: "WEB-002" }] })
      const refused = yield* Effect.flip(records.write({ records: [change("dates")], ...by, read: read("change", "backlog") }))
      expect(refused).toMatchObject({ rule: "other-rev", says: "backlog/WEB-001.md, backlog/WEB-002.md changed since you read" })
      expect(yield* commits(world)).toBe(3)
      const now = yield* records.commit
      yield* records.write({ removes: [{ kind: "backlog", id: "WEB-001", rev: 1 }], ...by })
      expect(yield* refusedBy(records.write({ records: [item("WEB-003")], ...by, read: { commit: now, kinds: ["backlog"] } }))).toBe("other-rev")
      expect(yield* records.write({ records: [item("WEB-003")], ...by, read: { commit: yield* records.commit, kinds: ["backlog"] } })).toMatchObject({ records: [{ id: "WEB-003" }] })
    }))

  test("is known by who made it, since another record was written", {}, (records) =>
    Effect.gen(function*() {
      const last = { kind: "backlog", id: "WEB-001" } as const
      const others = [{ kind: "backlog", id: "WEB-002" }, { kind: "backlog", id: "WEB-003" }] as const
      expect(yield* records.writtenSince(last, others)).toEqual([])
      yield* records.write({ records: [item("WEB-002")], message: "Before", by: "general-cto" })
      yield* records.write({ records: [item("WEB-001")], ...by })
      expect(yield* records.writtenSince(last, others)).toEqual([])
      yield* records.write({ records: [item("WEB-002", {}, 1), item("WEB-003"), item("WEB-004")], message: "One", by: "line-cto/web" })
      yield* records.write({ records: [item("WEB-003", {}, 1)], message: "Two", by: "architect/2026-12-23-dates" })
      expect(yield* records.writtenSince(last, others)).toEqual([
        { ...others[1], by: "architect/2026-12-23-dates" },
        { ...others[0], by: "line-cto/web" },
        { ...others[1], by: "line-cto/web" }
      ])
      expect(yield* records.writtenSince(last, [])).toEqual([])
    }))

  test("of nothing makes no commit", {}, (records, world) =>
    Effect.gen(function*() {
      expect(yield* records.write({ ...by })).toEqual({ commit: yield* records.commit, records: [] })
      expect(yield* commits(world)).toBe(1)
    }))

  test("says every fault of a record at once", {}, (records) =>
    Effect.gen(function*() {
      const refused = yield* Effect.flip(records.write({ records: [item("WEB-001", { opens: "itself", state: "blocked" })], ...by }))
      expect(refused.message).toContain("backlog-blocked")
      expect((refused as Refused).rule).toBe("backlog-opens-itself")
    }))
})

describe("at the same time", () => {
  test("twenty writes make twenty commits", {}, (records, world) =>
    Effect.gen(function*() {
      const ids = Array.from({ length: 20 }, (_, at) => `WEB-${String(at + 1).padStart(3, "0")}`)
      const written = yield* Effect.forEach(ids, (id) => records.write({ records: [item(id)], message: id, by: "general-cto" }), { concurrency: "unbounded" })
      expect(new Set(written.map(({ commit }) => commit)).size).toBe(20)
      expect(yield* commits(world)).toBe(21)
      expect((yield* records.list("backlog")).map(({ id }) => id)).toEqual(ids)
      expect(yield* (yield* Git).dirtyFiles(world.records)).toEqual([])
    }))

  it.live("twenty writers that share nothing but the branch make twenty commits", () =>
    Effect.gen(function*() {
      const { world } = yield* withRecords()
      const ids = Array.from({ length: 20 }, (_, at) => `WEB-${String(at + 1).padStart(3, "0")}`)
      yield* Effect.forEach(ids, (id) =>
        Effect.flatMap(Records, (records) => records.write({ records: [item(id)], message: id, by: "general-cto" })).pipe(
          Effect.provide(recordsOf(world), { local: true })
        ), { concurrency: "unbounded" })
      expect(yield* commits(world)).toBe(21)
      expect((yield* world.git("ls-tree", "--name-only", "mstack/records", "backlog/")).split("\n")).toHaveLength(20)
    }).pipe(Effect.provide(layerSystem)))

  it.live("twenty processes make twenty commits", () =>
    Effect.gen(function*() {
      const { world } = yield* withRecords()
      const processes = yield* Processes
      const all = Array.from({ length: 20 }, (_, at) => `WEB-${String(at + 1).padStart(3, "0")}`)
      const ended = yield* Effect.forEach(all, (id) =>
        processes.run(process.execPath, [join(import.meta.dirname, "fixtures/writes-one.ts"), world.project, id], { cwd: world.project, env: world.env, cleanEnv: true }), {
        concurrency: "unbounded"
      })
      expect(ended.map(({ exitCode, stderr }) => ({ exitCode, stderr }))).toEqual(all.map(() => ({ exitCode: 0, stderr: "" })))
      expect(new Set(ended.map(({ stdout }) => stdout)).size).toBe(20)
      expect(yield* commits(world)).toBe(21)
      expect((yield* world.git("ls-tree", "--name-only", "mstack/records", "backlog/")).split("\n")).toHaveLength(20)
      expect(yield* (yield* Git).dirtyFiles(world.records)).toEqual([])
    }).pipe(Effect.provide(layerSystem)))

  it.live("a write waits for the one that has the lock, and has read nothing before", () =>
    Effect.gen(function*() {
      const { world } = yield* withRecords()
      const git = yield* Git
      const locks = yield* Locks
      const waits = yield* Deferred.make<string>()
      let made = 0
      const seen = Layer.mergeAll(
        Layer.succeed(Git, { ...git, commitTree: (...given) => Effect.andThen(Effect.sync(() => void (made += 1)), git.commitTree(...given)) }),
        Layer.succeed(Locks, { tryHold: (path) => Effect.tapError(locks.tryHold(path), () => Deferred.succeed(waits, path)) })
      )
      const write = Effect.flatMap(Records, (one) => one.write({ records: [item("WEB-001")], ...by })).pipe(
        Effect.provide(recordsOf(world).pipe(Layer.provide(seen)))
      )
      const writing = yield* Effect.scoped(Effect.gen(function*() {
        yield* locks.tryHold(writeLock(world.project))
        const writing = yield* Effect.forkDetach(write, { startImmediately: true })
        expect(yield* Effect.raceFirst(Deferred.await(waits), Effect.as(Fiber.join(writing), "it did not wait"))).toBe(writeLock(world.project))
        expect(made).toBe(0)
        // Whoever had it wrote meanwhile
        yield* world.commitRecords({ "backlog/WEB-002.md": itemText("WEB-002") })
        return writing
      }))
      yield* Fiber.join(writing)
      // It read what the other one left, so it made its commit once
      expect(made).toBe(1)
      expect(yield* commits(world)).toBe(3)
    }).pipe(Effect.provide(layerSystem)))

  test("of twenty that read the same rev, one writes", {}, (records, world) =>
    Effect.gen(function*() {
      const all = yield* Effect.forEach(
        Array.from({ length: 20 }, (_, priority) => priority),
        (priority) => Effect.exit(records.write({ records: [item("WEB-001", { priority })], ...by })),
        { concurrency: "unbounded" }
      )
      expect(all.filter(Exit.isSuccess)).toHaveLength(1)
      expect(yield* commits(world)).toBe(2)
    }))

  it.live("a commit that somebody makes with git between the read and the write is not lost", () =>
    Effect.gen(function*() {
      const { world } = yield* withRecords()
      const git = yield* Git
      let byHand: string | undefined
      // The write has read the branch when it makes its commit, and has not moved it yet
      const commitTree: typeof git.commitTree = (...given) =>
        Effect.andThen(
          byHand === undefined
            ? Effect.tap(Effect.orDie(world.commitRecords({ "backlog/WEB-009.md": itemText("WEB-009") }, "By hand")), (commit) => Effect.sync(() => (byHand = commit)))
            : Effect.void,
          git.commitTree(...given)
        )
      const records = recordsOf(world).pipe(Layer.provide(Layer.succeed(Git, { ...git, commitTree })))
      const { commit } = yield* Effect.flatMap(Records, (one) => one.write({ records: [item("WEB-001")], ...by })).pipe(Effect.provide(records))
      expect(byHand).toBeDefined()
      expect(yield* git.resolve(world.project, `${commit}^`)).toBe(byHand)
      expect((yield* world.git("ls-tree", "--name-only", "mstack/records", "backlog/")).split("\n")).toEqual(["backlog/WEB-001.md", "backlog/WEB-009.md"])
      expect(yield* commits(world)).toBe(3)
    }).pipe(Effect.provide(layerSystem)))

  for (const moment of ["before", "after"] as const) {
    it.live(`a process that is killed ${moment} each thing that it does with git leaves the next one able to write`, () =>
      Effect.gen(function*() {
        const { world } = yield* withRecords()
        const processes = yield* Processes
        const write = (id: string, env: Readonly<Record<string, string>>) =>
          processes.run(process.execPath, [join(import.meta.dirname, "fixtures/writes-one.ts"), world.project, id], { cwd: world.project, env, cleanEnv: true })
        const all: Array<string> = []
        const calls = yield* killedAtEach(world.root, world.env, moment, (env, at) =>
          Effect.gen(function*() {
            const id = `WEB-${String(at).padStart(3, "0")}`
            const { exitCode } = yield* write(id, env)
            // It is whole or it is not there, and who asks again can tell
            const isThere = (yield* world.git("ls-tree", "--name-only", "mstack/records", `backlog/${id}.md`)) !== ""
            if (exitCode === 0 || isThere) all.push(id)
            const next = `API-${String(at).padStart(3, "0")}`
            // Another one that starts now. What the one that was killed left is on the disk and in the locks of the system
            yield* Effect.flatMap(Records, (records) => records.write({ records: [item(next)], message: next, by: "general-cto" })).pipe(
              Effect.provide(recordsOf(world), { local: true })
            )
            all.push(next)
            expect(yield* (yield* Git).dirtyFiles(world.records)).toEqual([])
            expect(yield* commits(world)).toBe(all.length + 1)
            return exitCode !== 0
          }))
        // The commit, the branch and the folder
        expect(calls).toBe(3)
        expect((yield* world.git("ls-tree", "--name-only", "mstack/records", "backlog/")).split("\n")).toHaveLength(all.length)
      }).pipe(Effect.provide(layerSystem)), { timeout: 120_000, concurrent: true })
  }
})

describe("a write is refused", () => {
  const no = (rule: string, name: string, order: Partial<Parameters<Service["write"]>[0]>, records: WorldOptions["records"] = {}) =>
    test(`${rule}: ${name}`, { records }, (service, world) =>
      Effect.gen(function*() {
        expect(yield* refusedBy(service.write({ ...by, ...order }))).toBe(rule)
        expect(yield* commits(world)).toBe(1)
      }))
  no("other-rev", "it is there and 0 was given", { records: [item("WEB-001")] }, { "backlog/WEB-001.md": itemText("WEB-001") })
  no("record-schema", "the id is of another kind", { records: [{ ...item("WEB-001"), id: "../x" } as NewRecord] })
  no("record-schema", "the header has another id", { records: [{ ...item("WEB-001"), id: "WEB-002" } as NewRecord] })
  no("no-key", "a key in a record", { records: [item("WEB-001", { serves: `sk-ant-api03-${"a1B2".repeat(12)}` })] })
  no("no-key", "a key in the log", { log: [{ ...row, why: `sk-ant-api03-${"a1B2".repeat(12)}` }] })
  no("record-headings", "a request that asks nothing", {
    records: [{ kind: "request", id: "2026-12-23-x", rev: 0, value: valueOf("request", requestText().replace("## Pedido", "## Otra")) }]
  })
  const request = valueOf("request", requestText())
  no("record-headings-in-text", "a text with a heading of the record", {
    records: [{ kind: "request", id: "2026-12-23-x", rev: 0, value: { ...request, sections: [{ heading: "Pedido", text: "One\n## Two\n" }] } }]
  })
  no("record-form", "a body in a record that is only YAML", {
    records: [{ kind: "rules", id: "", rev: 0, value: { ...valueOf("rules", rulesText()), before: "Words\n" } }]
  })
  no("after-unknown", "an item that is not there", { records: [item("WEB-001", { after: ["WEB-007"] })] })
  no("after-unknown", "a change that is not there", { records: [change("dates", { after: ["totals"] })] })
  no("after-circular", "itself", { records: [item("WEB-001", { after: ["WEB-001"] })] })
  no("after-circular", "through others", { records: [item("WEB-001", { after: ["WEB-002"] }, 1)] }, {
    "backlog/WEB-001.md": itemText("WEB-001"),
    "backlog/WEB-002.md": itemText("WEB-002", { after: ["WEB-003"] }),
    "backlog/WEB-003.md": itemText("WEB-003", { after: ["WEB-001"] })
  })
  no("after-circular", "two new changes in one write", { records: [change("dates", { after: ["totals"] }), change("totals", { after: ["dates"] })] })
  no("backlog-request", "a request that is not there", { records: [item("WEB-001", { request: "2026-12-23-fechas" })] })
  no("backlog-request", "a request that is a draft", { records: [item("WEB-001", { request: "2026-12-23-fechas" })] }, {
    "requests/2026-12-23-fechas.md": requestText({ state: "draft" })
  })
  no("rule-holder", "a check that the base does not have", {
    records: [{ kind: "rules", id: "", rev: 0, value: valueOf("rules", rulesText({ rules: [{ id: "no-dates", rule: "No date by hand", held_by: { check: "checks/dates.sh" } }] })) }]
  })
})

describe("a write is accepted", () => {
  test("when all that it names comes with it, or is there", {
    records: { "requests/2026-12-23-fechas.md": requestText(), "changes-v1.tsv": "name\titem\toutcome\tdate\tcommit\treason\nold-one\t\tmerged\t\t\t\n" }
  }, (records) =>
    Effect.gen(function*() {
      yield* records.write({
        records: [
          item("WEB-001", { after: ["WEB-002"], request: "2026-12-23-fechas" }),
          item("WEB-002"),
          change("dates", { after: ["old-one"] }),
          { kind: "rules", id: "", rev: 0, value: valueOf("rules", rulesText({ rules: [{ id: "checked", rule: "It is checked", held_by: { check: "check.sh" } }] })) }
        ],
        ...by
      })
      expect(yield* records.check()).toEqual([])
    }))

  test("when the fault was there before, so that the rest can be corrected", {
    records: { "backlog/WEB-001.md": itemText("WEB-001", { after: ["WEB-404"] }) }
  }, (records) =>
    Effect.gen(function*() {
      yield* records.write({ records: [item("WEB-001", { after: ["WEB-404"], priority: 1 }, 1)], ...by })
      expect((yield* records.check()).map(({ refused }) => refused.rule)).toEqual(["after-unknown"])
    }))
})

describe("a read", () => {
  test("is of the last commit, and never of a file that was not committed", {}, (records, world) =>
    Effect.gen(function*() {
      writeFileSync(join(world.records, "project.yaml"), "broken: [")
      expect((yield* records.get("project")).value.header.name).toBe("Facturas")
      expect(yield* refusedBy(records.get("backlog", "WEB-001"))).toBe("no-such-record")
      expect(yield* records.decisionLog).toEqual([])
    }))

  test("sees what another writer did, and an old commit of `mstack.yaml`", {}, (records, world) =>
    Effect.gen(function*() {
      expect(yield* records.list("backlog")).toEqual([])
      yield* world.commitRecords({ "backlog/WEB-002.md": itemText("WEB-002"), "backlog/WEB-001.md": "broken", "backlog/notes.txt": "x" })
      expect((yield* records.list("backlog")).map(({ id }) => id)).toEqual(["WEB-002"])
      expect(yield* refusedBy(records.find("backlog", "WEB-001"))).toBe("record-header")
      const text = readFileSync(join(world.project, "mstack.yaml"), "utf8")
      yield* world.commit({ "mstack.yaml": text.replace("base: main", "base: other") })
      expect((yield* records.mstackYaml(world.base)).base).toBe("main")
      expect(yield* refusedBy(records.mstackYaml())).toBe("mstack-yaml")
    }))

  it.live("says how to bring the branch when the project has none", () =>
    Effect.gen(function*() {
      const { records } = yield* withRecords({ bare: true })
      const error = yield* Effect.flip(Effect.flatMap(Records, (one) => one.commit).pipe(Effect.provide(records)))
      expect(error).toMatchObject({ _tag: "Unavailable" })
      expect(error.message).toContain("mstack init")
    }).pipe(Effect.provide(layerSystem)))
})

describe("check", () => {
  test("finds nothing in a new project", {}, (records) => Effect.gen(function*() {
    expect(yield* records.check()).toEqual([])
  }))

  test("says each problem with its file", {
    records: {
      "backlog/WEB-001.md": itemText("WEB-001", { after: ["WEB-002"] }),
      "backlog/WEB-002.md": itemText("WEB-002", { after: ["WEB-001"] }),
      "backlog/WEB-003.md": itemText("WEB-004"),
      "backlog/nothing.md": itemText("WEB-005"),
      "changes/dates.md": "broken",
      "decision-log.tsv": "other\n",
      "infrastructure/measures.tsv": "at\tmeasure\tvalue\tunit\nyesterday\tdb-writes\tmany\tper second\n",
      "infrastructure/bills.tsv": `at\tprovider\tmonth\tamount\tcurrency\n2026-12-23T09:00:00.000Z\tprovider\t2026-12\t-1\tUSD\n`,
      "infrastructure/notices.tsv": "other\n",
      "sources.ndjson": "\n{}\n",
      "rules.yaml": rulesText({
        rules: [{ id: "a-rule", rule: "One", held_by: { check: "gone.sh" } }],
        exceptions: [{ rule: "a-rule", path: "src", until: "2020-01-01", approved_by: "general-cto", reason: "Because" }]
      })
    }
  }, (records) =>
    Effect.gen(function*() {
      const found = (yield* records.check()).map(({ record, refused }) => `${record} ${refused.rule}`)
      expect(found).toEqual([
        "backlog/WEB-001.md after-circular",
        "backlog/WEB-002.md after-circular",
        "backlog/WEB-003.md record-schema",
        "backlog/nothing.md record-schema",
        "changes/dates.md record-header",
        "rules.yaml rule-exception-past",
        "rules.yaml rule-holder",
        "decision-log.tsv rows-header",
        "infrastructure/measures.tsv rows-schema",
        "infrastructure/bills.tsv rows-schema",
        "infrastructure/notices.tsv rows-header"
      ])
    }))

  test("says what a commit or a tree breaks before it enters", {
    records: { "rules.yaml": rulesText({ rules: [{ id: "a-rule", rule: "One", held_by: { check: "check.sh" } }] }) }
  }, (records, world) =>
    Effect.gen(function*() {
      const rulesOf = (code?: string) => Effect.map(records.check(code), (all) => all.map(({ record, refused }) => [record, refused.rule]))
      const gone = yield* world.change("gone", { "check.sh": null })
      expect(yield* rulesOf(gone)).toEqual([["rules.yaml", "rule-holder"]])
      expect(yield* rulesOf(yield* world.git("rev-parse", `${gone}^{tree}`))).toEqual([["rules.yaml", "rule-holder"]])
      expect(yield* rulesOf(yield* world.change("broken", { "mstack.yaml": "base: main\n" }))).toEqual([["mstack.yaml", "mstack-yaml"]])
      expect(yield* rulesOf()).toEqual([])
    }))

  test("says a holder that left the base, and an `mstack.yaml` that is broken", {
    records: { "rules.yaml": rulesText({ rules: [{ id: "a-rule", rule: "One", held_by: { check: "check.sh" } }] }) }
  }, (records, world) =>
    Effect.gen(function*() {
      yield* world.commit({ "check.sh": null })
      expect((yield* records.check()).map(({ record, refused }) => [record, refused.rule])).toEqual([["rules.yaml", "rule-holder"]])
      yield* world.commit({ "mstack.yaml": "base: main\n" })
      expect((yield* records.check()).map(({ record, refused }) => [record, refused.rule])).toEqual([["mstack.yaml", "mstack-yaml"]])
    }))
})

describe("the remote", () => {
  const withRemote = (world: World) => Effect.gen(function*() {
    const remote = join(world.root, "remote.git")
    yield* world.git("init", "--quiet", "--bare", remote)
    yield* world.git("remote", "add", "origin", remote)
    return Effect.map((yield* Git).resolve(remote, "refs/heads/mstack/records"), (commit) => commit)
  })

  it.live("gets the branch, though who wrote ended at once", () =>
    Effect.gen(function*() {
      const { records, world } = yield* withRecords({ mstackYaml: { merge: { push: "origin" } } })
      const theirs = yield* withRemote(world)
      const { commit } = yield* Effect.flatMap(Records, (one) => one.write({ records: [item("WEB-001")], ...by })).pipe(Effect.provide(records))
      yield* Effect.repeat(Effect.andThen(Effect.sleep("20 millis"), theirs), { until: (at) => at === commit })
      expect(yield* theirs).toBe(commit)
    }).pipe(Effect.provide(layerSystem)))

  /** Records that live long, with the clock in the hand of the test and a line for each push that ended. */
  const living = Effect.gen(function*() {
    const { world } = yield* withRecords({ mstackYaml: { merge: { push: "origin" } } })
    const git = yield* Git
    const pushes: Array<{ readonly push: "sent" | "failed"; readonly at: number }> = []
    // The clock stands while git works, however long that takes
    let working = 0
    const counted = Object.fromEntries(Object.entries(git).map(([name, call]) => [name, (...given: ReadonlyArray<never>) =>
      Effect.suspend(() => (working++, (call as (...all: ReadonlyArray<never>) => Effect.Effect<unknown, unknown>)(...given))).pipe(
        Effect.onExit((exit) =>
          Effect.map(Clock.currentTimeMillis, (at) => {
            working--
            if (name === "push") pushes.push({ push: Exit.isSuccess(exit) ? "sent" : "failed", at })
          })
        )
      )])) as unknown as Git["Service"]
    const records = yield* Layer.build(recordsOf(world).pipe(Layer.provide(Layer.succeed(Git, counted))))
    /** Moves the clock until a push ends, and gives how it did and when. */
    const next = Effect.gen(function*() {
      while (pushes.length === 0) {
        if (working === 0) yield* TestClock.adjust("1 second")
        yield* TestClock.withLive(Effect.sleep("1 millis"))
      }
      return pushes.shift()!
    })
    return { records: Context.get(records, Records), world, next }
  })
  const minute = 60_000

  it.effect("gets it later when it was not there, and no write waits for it", () =>
    Effect.gen(function*() {
      const { next, records, world } = yield* living
      const remote = join(world.root, "remote.git")
      yield* world.git("remote", "add", "origin", remote)
      const { commit } = yield* records.write({ records: [item("WEB-001")], ...by })
      // The write ended before the first try
      expect(yield* Clock.currentTimeMillis).toBe(0)
      expect((yield* next).push).toBe("failed")
      expect((yield* next).push).toBe("failed")
      yield* world.git("init", "--quiet", "--bare", remote)
      const last = yield* next
      expect(last.push).toBe("sent")
      // By trying again, and not by the look that comes every five minutes
      expect(last.at).toBeLessThan(5 * minute)
      expect(yield* (yield* Git).resolve(remote, "refs/heads/mstack/records")).toBe(commit)
    }).pipe(Effect.provide(layerSystem)))

  it.effect("that takes only branches gets the records all the same, and it is said once", () =>
    Effect.gen(function*() {
      const said: Array<string> = []
      const { next, records, world } = yield* Effect.provide(living, Logger.layer([Logger.make(({ message }) => void said.push(String(message)))]))
      const theirs = yield* withRemote(world)
      yield* (yield* Files).write(join(world.root, "remote.git", "hooks", "update"), "#!/bin/sh\ncase \"$1\" in refs/mstack/*) exit 1;; esac\n", 0o755)
      yield* world.change("dates", { "src/dates.txt": "one" })
      yield* records.write({ records: [change("dates")], ...by })
      expect((yield* next).push).toBe("sent")
      // The next push starts when the one of the changes ended
      const { commit } = yield* records.write({ records: [item("WEB-001")], ...by })
      expect((yield* next).push).toBe("sent")
      yield* world.commitRecords({ "backlog/WEB-009.md": itemText("WEB-009") }, "By hand")
      expect((yield* next).push).toBe("sent")
      expect(commit).not.toBe(yield* theirs)
      expect(said.filter((one) => one.includes("the commits of the open changes are not"))).toHaveLength(1)
    }).pipe(Effect.provide(layerSystem)))

  it.effect("gets what somebody else left to send, from who lives long and writes nothing", () =>
    Effect.gen(function*() {
      const { next, world } = yield* living
      const theirs = yield* withRemote(world)
      const commit = yield* world.commitRecords({ "backlog/WEB-009.md": itemText("WEB-009") }, "By hand")
      const { at, push } = yield* next
      expect(push).toBe("sent")
      expect(at).toBeGreaterThanOrEqual(5 * minute)
      expect(yield* theirs).toBe(commit)
    }).pipe(Effect.provide(layerSystem)))
})
