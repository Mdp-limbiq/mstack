import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber } from "effect"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { defaultMstackYaml } from "../../../test/support/world.ts"
import { noChecks } from "../records/new-project/product-file.ts"
import { printYaml } from "../schema/codec.ts"
import abandon from "../../programs/abandon.ts"
import merge from "../../programs/merge.ts"
import { BatchId, ChangeName, Commit, Positive } from "../schema/ids.ts"
import type { BatchRow } from "../schema/tables/index.ts"
import { Files, Git } from "../services/platform.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import { Checks, Tree } from "../services/tree.ts"
import { callProgram, generalCto, refusalOf, supervisor } from "./fixtures/call.ts"
import { at, inBase, itemRecord, layerShop, recordFiles, recordsOf, Shop, submitted } from "./fixtures/shop.ts"
import type { ShopOptions } from "./fixtures/shop.ts"
import { makeSignal } from "./fixtures/signal.ts"

const shopTest = (name: string, options: ShopOptions, test: Effect.Effect<unknown, unknown, any>) =>
  // Some of these run the checks a dozen times
  it.live(name, () => Effect.asVoid(test.pipe(Effect.provide(layerShop(options)))) as Effect.Effect<void, unknown>, 180_000)

const root = `"$(dirname "$(git remote get-url origin)")"`
const checks = { quick: "true", full: `echo full >> ${root}/runs; sh check.sh full`, timeout_minutes: 5 }

const names = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth"] as const
const itemOf = (name: string) => `WEB-00${names.findIndex((one) => one === name) + 1}`
/** A project with the records of the first ones, that count the runs of their full checks. */
const shopOf = (many: number, more: ShopOptions = {}): ShopOptions => ({
  mstackYaml: { checks },
  ...more,
  recordFiles: { ...Object.assign({}, ...names.slice(0, many).map((name) => recordsOf(name, { item: itemOf(name) }))), ...more.recordFiles }
})
/** Approved in the order of their names. */
const approved = (name: (typeof names)[number], contents: Readonly<Record<string, string | null>> = { [`${name}.txt`]: name }) =>
  submitted(name, contents, { item: itemOf(name), approved: `2026-12-21T1${names.indexOf(name)}:00:00.000Z` })

const run = callProgram(merge, supervisor, { run: true })
const runs = Effect.gen(function*() {
  return ((yield* (yield* Files).readIfThere(join((yield* Shop).root, "runs"))) ?? "").split("\n").filter((line) => line !== "").length
})
const base = Effect.flatMap(Tree, (tree) => tree.base)
const stageOf = (name: string) => Effect.map(Effect.flatMap(Stages, (stages) => stages.of(ChangeName.make(name))), ({ stage }) => stage)
const batches = Effect.gen(function*() {
  const store = yield* Store
  const members = yield* store.rows("batch_member", {}, { order: ["batch", "position"] })
  return (yield* store.rows("batch", {}, { order: ["id"] })).map(({ id, state }) =>
    [id, state, ...members.filter(({ batch }) => batch === id).map(({ change, result }) => `${change} ${result}`)].join(", ")
  )
})
const sent = Effect.gen(function*() {
  const store = yield* Store
  return yield* Effect.forEach(yield* store.rows("outbox", {}, { order: ["subject"] }), Effect.fnUntraced(function*(row) {
    return { ...row, body: yield* store.readText({ path: row.body_path, sha256: row.body_sha256 }) }
  }))
})
const said = Effect.map(sent, (all) => all.map(({ kind, subject }) => `${kind} ${subject}`).sort())
const moved = ({ answers }: { readonly answers: ReadonlyArray<Record<string, unknown>> }) => answers.map(({ change, result }) => `${change} ${result}`)
/** The commits that the base got, the oldest first. */
const newLinks = Effect.gen(function*() {
  const shop = yield* Shop
  const git = yield* Git
  return (yield* git.log(shop.project, `${shop.base}..main`, { firstParent: true })).toReversed()
})
const settledAll = Effect.gen(function*() {
  const shop = yield* Shop
  expect(yield* (yield* Store).rows("intent", { done_at: null })).toEqual([])
  expect(yield* shop.git("status", "--porcelain")).toBe("")
})

describe("the changes of the queue go in together", () => {
  shopTest("a failing first check keeps even a reviewed change out of the base", shopOf(1, {
    noQuick: true, mstackYaml: { checks: { full: noChecks, timeout_minutes: 5 } }
  }), Effect.gen(function*() {
    const yaml = printYaml({ ...defaultMstackYaml, checks: { full: "echo candidate; exit 7", timeout_minutes: 1 } })
    yield* approved("first", { "mstack.yaml": yaml })
    expect(moved(yield* run)).toEqual(["first failed"])
    expect(yield* base).toBe((yield* Shop).base)
    expect(yield* (yield* Store).rows("check_result")).toMatchObject([{ exit_code: 7 }, { exit_code: 7 }])
  }))

  shopTest("a mixed batch cannot use the first checks until the yaml change goes alone", shopOf(2, {
    noQuick: true, mstackYaml: { checks: { full: noChecks, timeout_minutes: 5 } }
  }), Effect.gen(function*() {
    yield* approved("first", { "src/other.txt": "other" })
    yield* approved("second", { "mstack.yaml": printYaml(defaultMstackYaml) })
    expect(moved(yield* run)).toEqual(["first failed", "second merged"])
    expect(yield* inBase("src/other.txt")).toBeUndefined()
    expect(yield* inBase("mstack.yaml")).toBe(printYaml(defaultMstackYaml))
  }))

  shopTest("up to eight with one run of the checks, and the ninth in the next batch", shopOf(9, {
    recordFiles: {
      "backlog/WEB-020.md": itemRecord("WEB-020", { after: ["WEB-002"] }),
      "backlog/WEB-021.md": itemRecord("WEB-021", { after: ["WEB-001", "WEB-003"] }),
      "backlog/WEB-022.md": itemRecord("WEB-022", { after: ["WEB-001", "WEB-023"] }),
      "backlog/WEB-023.md": itemRecord("WEB-023"),
      "backlog/WEB-024.md": itemRecord("WEB-024", { after: ["WEB-004"], milestone: null })
    }
  }), Effect.gen(function*() {
    const shop = yield* Shop
    const git = yield* Git
    const store = yield* Store
    const commits = yield* Effect.forEach(names, (name) => approved(name))
    expect(yield* run).toMatchObject({ code: 0, answers: names.map((change) => ({ change, result: "merged" })) })
    expect(yield* runs).toBe(2)
    expect(yield* batches).toEqual([
      `b-0001, merged, ${names.slice(0, 8).map((name) => `${name} merged`).join(", ")}`,
      "b-0002, merged, ninth merged"
    ])

    // Each link is the merge of one reviewed commit over the link before it
    const links = yield* newLinks
    expect(links.map(({ subject }) => subject)).toEqual(names.map((name) => `Merge ${name}`))
    expect(links.map(({ parents }) => parents)).toEqual(commits.map(({ commit }, index) => [links[index - 1]?.commit ?? shop.base, commit]))
    const tip = links[7]!
    const checkedTree = (body: string) => /^Mstack-Checked-Tree: (.*)$/m.exec(body)?.[1]
    for (const link of links.slice(0, 8)) {
      expect(link.body).toContain("Mstack-Batch: b-0001")
      expect(checkedTree(link.body)).toBe(tip.tree)
    }
    // The ones in the middle say so: what was checked is not what they are
    expect(links.map(({ body, tree }) => checkedTree(body) === tree)).toEqual([...Array<boolean>(7).fill(false), true, true])
    expect(yield* store.rows("check_result", { state: "passed" })).toHaveLength(2)
    expect(yield* store.row("check_result", { tree_key: yield* (yield* Tree).key(Commit.make(tip.commit), "full") })).toMatchObject({ state: "passed" })

    // One receipt, and one message for each change
    const { files, writes } = yield* recordFiles
    expect(writes).toBe(2)
    for (const [index, name] of names.entries()) {
      expect(files.get(`changes/${name}.md`)).toMatch(new RegExp(`outcome: merged[^]*commit: ${links[index]!.commit}[^]*batch: b-000${index < 8 ? 1 : 2}`))
      expect(files.get(`backlog/${itemOf(name)}.md`)).toContain("state: done")
      expect(files.get("decision-log.tsv")).toContain(`Merged at ${links[index]!.commit}`)
      expect(yield* inBase(`${name}.txt`)).toBe(name)
    }
    const messages = yield* sent
    expect(messages.map(({ kind, subject }) => `${kind} ${subject}`).sort()).toEqual(names.map((name) => `change.merged ${name}`).sort())
    // An item that is ready is told once, with the last change that it waited for, and only who gets that is woken. One that
    // is not of the active milestone cannot start yet
    const tells = (item: string) => messages.filter(({ body }) => body.includes(item)).map(({ subject }) => subject)
    expect([tells("WEB-020"), tells("WEB-021"), tells("WEB-022"), tells("WEB-024")]).toEqual([["second"], ["third"], [], []])
    expect(messages.filter(({ wakes }) => wakes === "yes").map(({ subject }) => subject).sort()).toEqual(["second", "third"])
    expect((yield* store.rows("event", { kind: "batch.built" }, { order: ["seq"] })).map(({ data }) => data)).toEqual([
      { batch: "b-0001", changes: names.slice(0, 8) },
      { batch: "b-0002", changes: ["ninth"] }
    ])
    yield* settledAll
  }))

  shopTest("eight with a bad one: seven enter, and the bad one goes back to its writer", shopOf(8), Effect.gen(function*() {
    const shop = yield* Shop
    const all = names.slice(0, 8)
    const good = all.filter((name) => name !== "fourth")
    for (const name of all) yield* name === "fourth" ? approved(name, { broken: "the fourth" }) : approved(name)
    const { answers, code } = yield* run
    expect(code).toBe(1)
    expect(moved({ answers })).toEqual(all.map((name) => `${name} ${name === "fourth" ? "failed" : "merged"}`))
    // All together twice; then one for each good one, and two for the bad one
    expect(yield* runs).toBe(2 + 7 + 2)

    expect((yield* newLinks).map(({ subject }) => subject)).toEqual(good.map((name) => `Merge ${name}`))
    // Alone, each link is a tree that passed
    const tree = yield* Tree
    const passed = new Set((yield* (yield* Store).rows("check_result", { state: "passed" })).map(({ tree_key }) => tree_key))
    for (const link of yield* newLinks) {
      expect(passed.has(yield* tree.key(Commit.make(link.commit), "full"))).toBe(true)
      expect(link.body).toContain(`Mstack-Checked-Tree: ${link.tree}`)
    }
    expect(yield* inBase("broken")).toBeUndefined()
    expect(yield* shop.git("ls-tree", "--name-only", "main")).toContain("eighth.txt")

    expect(yield* stageOf("fourth")).toBe("writing")
    expect(yield* said).toEqual([...good.map((name) => `change.merged ${name}`), "merge.failed fourth"].sort())
    const back = (yield* sent).find(({ kind }) => kind === "merge.failed")
    expect(back).toMatchObject({ address: "writer/fourth", copy_to: "line-cto/web", wakes: "yes" })
    expect(back!.body).toContain("the full checks fail: the fourth")
    expect(yield* batches).toEqual([
      `b-0001, failed, ${all.map((name) => `${name} put_back`).join(", ")}`,
      ...all.map((name, index) => `b-000${index + 2}, ${name === "fourth" ? "failed, fourth failed" : `merged, ${name} merged`}`)
    ])
    yield* settledAll
    expect(yield* run).toMatchObject({ code: 0, answers: [] })
  }))
})

describe("a change of a batch that does not merge", () => {
  shopTest("and one that meets what merged says which change it is, also from its full checks", shopOf(2), Effect.gen(function*() {
    yield* approved("first", { "src/dates.txt": "of the first\n" })
    const { commit } = yield* submitted("second", { "src/dates.txt": "of the second\n" }, { review: "none" })
    yield* run
    yield* Effect.flatMap(Checks, (checks) => checks.run({ commit, suite: "full", asked_by: "owner" }))
    expect((yield* sent).filter(({ kind }) => kind === "merge.conflict").map(({ body, subject }) => [subject, /meets: (.*)/.exec(body)?.[1]])).toEqual([["second", "first"]])
  }))

  shopTest("with the base goes back at once, and with an earlier one it waits for the next batch", shopOf(5), Effect.gen(function*() {
    const store = yield* Store
    yield* approved("first", { "src/dates.txt": "of the first\n" })
    yield* approved("second", { "docs/use.md": "of the second\n" })
    yield* approved("third", { "src/dates.txt": "of the third\n" })
    yield* approved("fourth")
    const now = yield* (yield* Shop).commit({ "docs/use.md": "of the owner\n" })
    const { answers } = yield* run
    expect(moved({ answers })).toEqual(["second conflict", "first merged", "fourth merged", "third conflict"])
    expect(yield* runs).toBe(1)
    expect(yield* batches).toEqual([
      "b-0001, merged, first merged, second conflict, third put_back, fourth merged",
      "b-0002, failed, third conflict"
    ])
    expect(yield* said).toEqual(["change.merged first", "change.merged fourth", "merge.conflict second", "merge.conflict third"])
    const bodies = new Map((yield* sent).map(({ body, subject }) => [subject, body]))
    expect(bodies.get("second")).toContain("docs/use.md")
    expect(bodies.get("third")).toContain("src/dates.txt")
    // Who wrote there: a change that merged, or somebody who is none
    expect(bodies.get("third")).toContain("meets: first")
    expect(bodies.get("second")).toContain("meets: null")
    expect(yield* store.row("submission", { change: ChangeName.make("second") })).toMatchObject({ conflict: { base: now, files: ["docs/use.md"] } })
    expect([yield* stageOf("second"), yield* stageOf("third")]).toEqual(["writing", "writing"])
    yield* settledAll
  }))

  shopTest("with an earlier one that turns out to be bad, goes in", shopOf(3), Effect.gen(function*() {
    yield* approved("first", { "src/dates.txt": "of the first\n", broken: "the first" })
    yield* approved("second", { "src/dates.txt": "of the second\n" })
    yield* approved("third")
    expect(moved(yield* run)).toEqual(["first failed", "third merged", "second merged"])
    expect(yield* inBase("src/dates.txt")).toBe("of the second\n")
    expect(yield* batches).toEqual([
      "b-0001, failed, first put_back, second put_back, third put_back",
      "b-0002, failed, first failed",
      "b-0003, merged, third merged",
      "b-0004, merged, second merged"
    ])
  }))
})

describe("something moves while a batch is being checked", () => {
  const gated = { checks: { ...checks, full: `echo full >> ${root}/runs; echo here > ${root}/reached; cat ${root}/go > /dev/null; sh check.sh full` } }

  shopTest("the base: all of it starts again over the new one", shopOf(2, { mstackYaml: gated }), Effect.gen(function*() {
    const [reached, go] = [yield* makeSignal("reached"), yield* makeSignal("go")]
    yield* approved("first")
    yield* approved("second")
    const pass = yield* Effect.forkChild(run)
    yield* reached.heard
    const other = yield* (yield* Shop).commit({ "other.txt": "of the owner" })
    yield* go.said
    yield* reached.heard
    expect(yield* base).toBe(other)
    yield* go.said
    expect(moved(yield* Fiber.join(pass))).toEqual(["first merged", "second merged"])
    expect((yield* newLinks).map(({ subject }) => subject).slice(-2)).toEqual(["Merge first", "Merge second"])
    expect(yield* batches).toEqual(["b-0001, failed, first put_back, second put_back", "b-0002, merged, first merged, second merged"])
    yield* settledAll
  }))

  shopTest("one of its changes: the others go in without it", shopOf(3, { mstackYaml: gated }), Effect.gen(function*() {
    const store = yield* Store
    const [reached, go] = [yield* makeSignal("reached"), yield* makeSignal("go")]
    yield* approved("first")
    const second = yield* approved("second")
    yield* approved("third")
    const pass = yield* Effect.forkChild(run)
    yield* reached.heard
    // While it is there it cannot be abandoned
    expect(yield* refusalOf(abandon, generalCto, { change: "third", reason: "Ya no hace falta" })).toBe("in-a-batch")
    const row = yield* store.row("submission", { change: second.change })
    const commit = Commit.make(yield* (yield* Shop).change("second", { "second.txt": "another" }))
    yield* store.transaction((tx) => tx.insert("submission", { ...row!, number: Positive.make(2), commit }))
    yield* go.said
    yield* reached.heard
    yield* go.said
    expect(moved(yield* Fiber.join(pass))).toEqual(["first merged", "third merged"])
    expect(yield* inBase("second.txt")).toBeUndefined()
    expect(yield* batches).toEqual([
      "b-0001, failed, first put_back, second put_back, third put_back",
      "b-0002, merged, first merged, third merged"
    ])
    yield* settledAll
  }))
})

describe("a pass that was cut with several changes", () => {
  /** Rows as the pass that was killed left them. */
  const left = Effect.fnUntraced(function*(id: string, state: BatchRow["state"], changes: ReadonlyArray<string>) {
    const shop = yield* Shop
    yield* (yield* Store).transaction((tx) =>
      Effect.gen(function*() {
        yield* tx.insert("batch", { id: BatchId.make(id), base_commit: Commit.make(shop.base), tip_commit: null, tip_tree: null, state, at: at(`2026-12-21T20:00:0${id.at(-1)}.000Z`) })
        for (const [index, change] of changes.entries()) {
          yield* tx.insert("batch_member", { batch: BatchId.make(id), position: Positive.make(index + 1), change: ChangeName.make(change), submission: Positive.make(1), link_commit: null, result: "waiting" })
        }
      })
    )
  })

  shopTest("while they went one by one, goes on with the ones that had no turn", shopOf(4), Effect.gen(function*() {
    // The oldest approval is not of the batch that failed, and it waits
    yield* approved("first")
    yield* approved("second", { broken: "the second" })
    yield* approved("third")
    yield* approved("fourth")
    yield* left("b-0001", "one_by_one", ["second", "third", "fourth"])
    yield* left("b-0002", "checking", ["second"])
    expect(yield* refusalOf(abandon, generalCto, { change: "fourth", reason: "Ya no hace falta" })).toBe("in-a-batch")
    expect(moved(yield* run)).toEqual(["second failed", "third merged", "fourth merged", "first merged"])
    // Never together again: two for the bad one, and one for each of the others
    expect(yield* runs).toBe(5)
    expect(yield* batches).toEqual([
      "b-0001, failed, second put_back, third put_back, fourth put_back",
      "b-0002, failed, second put_back",
      "b-0003, failed, second failed",
      "b-0004, merged, third merged",
      "b-0005, merged, fourth merged",
      "b-0006, merged, first merged"
    ])
    // Nothing holds the one that went back
    expect(yield* callProgram(abandon, generalCto, { change: "second", reason: "Otro camino" })).toMatchObject({ code: 0 })
  }))

  shopTest("while they went one by one, and one of them is no longer what was approved", shopOf(2), Effect.gen(function*() {
    const store = yield* Store
    const { change } = yield* approved("first")
    yield* approved("second")
    yield* left("b-0001", "one_by_one", ["first", "second"])
    const row = yield* store.row("submission", { change })
    const commit = Commit.make(yield* (yield* Shop).change("first", { "first.txt": "another" }))
    yield* store.transaction((tx) => tx.insert("submission", { ...row!, number: Positive.make(2), commit }))
    expect(moved(yield* run)).toEqual(["second merged"])
    expect(yield* batches).toEqual(["b-0001, failed, first put_back, second put_back", "b-0002, merged, second merged"])
  }))

  for (const when of ["before", "after"] as const) {
    shopTest(`right ${when} git moved the base, has all of them in once`, shopOf(3), Effect.gen(function*() {
      const tree = yield* Tree
      for (const name of names.slice(0, 3)) yield* approved(name)
      const cut = Tree.of({
        ...tree,
        publish: (from, to) => Effect.andThen(when === "after" ? tree.publish(from, to) : Effect.void, Effect.die("the pass was killed"))
      })
      yield* Effect.exit(run.pipe(Effect.provideService(Tree, cut)))
      expect(yield* (yield* Store).rows("intent", { done_at: null })).toHaveLength(1)
      expect(moved(yield* run)).toEqual(["first merged", "second merged", "third merged"])
      expect(moved(yield* run)).toEqual([])
      expect(yield* runs).toBe(1)
      expect((yield* newLinks).map(({ subject }) => subject)).toEqual(["Merge first", "Merge second", "Merge third"])
      expect((yield* recordFiles).writes).toBe(1)
      expect(yield* said).toEqual(["change.merged first", "change.merged second", "change.merged third"])
      expect(yield* batches).toEqual(["b-0001, merged, first merged, second merged, third merged"])
      yield* settledAll
    }))
  }
})

shopTest("with a file of a person in the way of one of them, all of the batch waits, and nothing runs again", shopOf(2), Effect.gen(function*() {
  const shop = yield* Shop
  yield* approved("first")
  yield* approved("second", { "src/dates.txt": "new\n" })
  yield* shop.edit({ "src/dates.txt": "half written" })
  for (const _ of ["the first time", "and again"]) {
    expect(moved(yield* run)).toEqual(["first put-back", "second put-back"])
  }
  expect(yield* base).toBe(shop.base)
  const [notice, ...more] = yield* sent
  expect(more).toEqual([])
  expect(notice).toMatchObject({ kind: "notice", address: "controller" })
  const text = [...(yield* recordFiles).files].find(([path]) => path.startsWith("notices/"))![1]
  expect(text).toContain("- Que first funcione")
  expect(text).toContain("- Que second funcione")
  yield* shop.git("checkout", "--", "src/dates.txt")
  expect(moved(yield* run)).toEqual(["first merged", "second merged"])
  expect(yield* runs).toBe(1)
}))

shopTest("a file of a person that is in the way again on the same day, after the queue went on, is told again", shopOf(2), Effect.gen(function*() {
  const shop = yield* Shop
  const notices = Effect.map(sent, (all) => all.filter(({ kind }) => kind === "notice").length)
  yield* approved("first", { "src/dates.txt": "new\n" })
  for (const text of ["half written", "written a little more"]) {
    yield* shop.edit({ "src/dates.txt": text })
    expect(moved(yield* run)).toEqual(["first put-back"])
    expect(yield* notices).toBe(1)
  }
  yield* shop.git("checkout", "--", "src/dates.txt")
  expect(moved(yield* run)).toEqual(["first merged"])
  yield* approved("second", { "src/dates.txt": "newer\n" })
  yield* shop.edit({ "src/dates.txt": "half written" })
  for (const _ of ["the first time", "and again"]) {
    expect(moved(yield* run)).toEqual(["second put-back"])
    expect(yield* notices).toBe(2)
  }
}))

describe("what `prepare` makes for a batch", () => {
  const prepare = `echo ran >> ${root}/prepares; mkdir -p made; cat lock other > made/both`
  const options = {
    files: { lock: "1", other: "1" },
    mstackYaml: { prepare, prepare_inputs: ["lock", "other"], checks: { quick: "true", full: `echo full >> ${root}/runs; ls "$(git remote get-url origin)/.mstack/prepared" > ${root}/during; cat made/both`, timeout_minutes: 5 } }
  }
  const prepares = Effect.gen(function*() {
    return ((yield* (yield* Files).readIfThere(join((yield* Shop).root, "prepares"))) ?? "").split("\n").length - 1
  })
  const fullChecks = (commit: Commit) => Effect.flatMap(Checks, (its) => its.run({ commit, suite: "full", asked_by: "supervisor" }))

  shopTest("shares a merged change's prepared copy immediately and discards duplicates", shopOf(1, options), Effect.gen(function*() {
    const files = yield* Files
    const { commit } = yield* approved("first", { lock: "2" })
    const folder = join((yield* Shop).project, ".mstack", "prepared")
    yield* fullChecks(commit)
    const [mine] = yield* files.list(folder)
    expect(mine).toMatch(/^[0-9a-f]{64}\.first$/)
    const other = "a".repeat(64)
    yield* files.write(join(folder, other, "kept"), "original")
    yield* files.write(join(folder, other + ".first", "kept"), "duplicate")
    expect(moved(yield* run)).toEqual(["first merged"])
    expect(yield* files.list(folder)).toEqual([mine!.slice(0, 64), other].sort())
    expect(yield* files.read(join(folder, other, "kept"))).toBe("original")
    expect(yield* files.read(join(folder, mine!.slice(0, 64), "made/both"))).toBe("21")
  }))

  shopTest("removes only the abandoned change's prepared copies", shopOf(2, options), Effect.gen(function*() {
    const folder = join((yield* Shop).project, ".mstack", "prepared")
    for (const name of ["first", "second"] as const) yield* fullChecks((yield* approved(name, { lock: name })).commit)
    const before = readdirSync(folder)
    expect(before).toHaveLength(2)
    expect(yield* callProgram(abandon, generalCto, { change: "first", reason: "Otro camino" })).toMatchObject({ code: 0 })
    expect(readdirSync(folder)).toEqual([before.find((name) => name.endsWith(".second"))])
  }))

  shopTest("is what its one change with new inputs had made", shopOf(3, options), Effect.gen(function*() {
    const { commit } = yield* approved("first", { lock: "2" })
    yield* approved("second")
    yield* fullChecks(commit)
    expect(yield* prepares).toBe(1)
    expect(moved(yield* run)).toEqual(["first merged", "second merged"])
    expect([yield* prepares, yield* runs]).toEqual([1, 2])
  }))

  shopTest("is only of the batch when several bring inputs, and of everybody once it is merged", shopOf(3, options), Effect.gen(function*() {
    const { project } = yield* Shop
    const prepared = Effect.sync(() => readdirSync(join(project, ".mstack", "prepared")))
    yield* approved("first", { lock: "2" })
    yield* approved("second", { other: "2" })
    expect(moved(yield* run)).toEqual(["first merged", "second merged"])
    const during = (yield* (yield* Files).read(join((yield* Shop).root, "during"))).trim()
    expect(during).toMatch(/^[0-9a-f]{64}\.batch\.b-0001$/)
    expect(yield* prepared).toEqual([during.slice(0, 64)])
    yield* approved("third")
    expect(moved(yield* run)).toEqual(["third merged"])
    expect(yield* prepares).toBe(1)
    expect(yield* prepared).toMatchObject([expect.stringMatching(/^[0-9a-f]{64}$/)])
  }))
})
