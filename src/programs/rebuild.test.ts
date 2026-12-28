import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { layerDuties } from "../core/duties/index.ts"
import { callProgram, owner, refusalOf, supervisor } from "../core/tree/fixtures/call.ts"
import { inBase, layerQueueOf, layerShop, recordFiles, recordsOf, Shop, submitted } from "../core/tree/fixtures/shop.ts"
import type { ShopOptions } from "../core/tree/fixtures/shop.ts"
import { Place } from "../core/program/place.ts"
import { layerStores } from "../core/state/index.ts"
import { Duties } from "../core/services/duties.ts"
import { Files, Git, Processes } from "../core/services/platform.ts"
import { Records } from "../core/services/records.ts"
import { Stages } from "../core/services/stages.ts"
import { Store, Stores } from "../core/services/store.ts"
import type { ProjectStore } from "../core/services/store.ts"
import { Tree } from "../core/services/tree.ts"
import { Workspaces } from "../core/services/workspaces.ts"
import { Address } from "../core/schema/address.ts"
import { Time, Uuid } from "../core/schema/ids.ts"
import type { Refused } from "../core/schema/errors.ts"
import { makePush } from "../core/records/push.ts"
import { layerSystem } from "../platform/layer.ts"
import { boardMark } from "../dsh/supervisor/board-left.ts"
import pending from "./pending.ts"
import { rebuildLease, supervisorLease } from "../dsh/supervisor/outside/leases.ts"
import { hostMark } from "../dsh/supervisor/outside/left.ts"
import check from "./check.ts"
import merge from "./merge.ts"
import rebuild from "./rebuild.ts"
import { putAside } from "./rebuild/old-store.ts"

const shopTest = (name: string, options: ShopOptions, test: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.provide(layerShop(options)))) as Effect.Effect<void, unknown>, 180_000)

const two: ShopOptions = { recordFiles: { ...recordsOf("first"), ...recordsOf("second", { item: "WEB-002" }) } }
const approved = "2026-12-21T10:00:00.000Z"

const again = Effect.map(callProgram(rebuild, owner, {}).pipe(Effect.provide(rebuild.layer)), ({ answers }) =>
  Object.fromEntries(answers.map(({ count, what }) => [what, count])))
const state = Effect.map(Shop, ({ project }) => join(project, ".mstack", "state"))
const takeStore = Effect.gen(function*() {
  const files = yield* Files
  for (const name of ["state.db", "state.db-wal", "state.db-shm"]) yield* files.remove(join(yield* state, name))
})
/** With a new connection: the one of the shop may have the file of before. */
const looking = <A, E, R>(look: (store: ProjectStore) => Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    return yield* look(yield* (yield* Stores).open((yield* Shop).project))
  }).pipe(Effect.scoped, Effect.provide(layerStores))
const changesNow = looking((store) =>
  Effect.map(store.rows("change", {}, { order: ["name"] }), (rows) => rows.map(({ name, state }) => `${name} ${state}`)))

const openRecord = (name: string) => Effect.map(Effect.flatMap(Records, (records) => records.get("change", name)), ({ value }) => value.header)

/** With all that `check` and `merge` use, and with a store that nobody had open. */
const anew = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Place, (place) => work.pipe(Effect.provide(layerQueueOf.pipe(Layer.provideMerge(Layer.succeed(Place, place)), Layer.provideMerge(layerSystem)), { local: true })))
const stageOf = (name: string) => anew(Effect.map(Effect.flatMap(Stages, (stages) => stages.of(name as never)), ({ stage }) => stage))

const mergedAndOpen = Effect.gen(function*() {
  yield* submitted("first", { "first.txt": "1" }, { approved })
  yield* submitted("second", { "second.txt": "2" }, { item: "WEB-002" })
  yield* callProgram(merge, supervisor, { run: true })
})

describe("rebuild", () => {
  shopTest("recovers a pending, its giver, time and full message from the records alone", {}, Effect.gen(function*() {
    const address = Address.make("general-cto")
    const text = "Compare clocks.\n\n## Proof\nCheck both dates."
    const by = Time.make("2026-01-01T12:00:00Z")
    const { id } = yield* pending.run("give", { address, text, by }, { caller: supervisor, requestId: Uuid.make(randomUUID()) })
    yield* takeStore
    yield* again
    yield* anew(Effect.gen(function*() {
      const duties = yield* Duties
      expect(yield* (yield* Store).rows("outbox")).toEqual([])
      const found = (yield* duties.now).filter(({ kind }) => kind === "pending")
      expect(found).toMatchObject([{ address, subject: `pending/${id}`, attempt: 0, waits_for: null }])
      expect((yield* (yield* Records).get("pending", id)).value.header).toMatchObject({ by, given_by: "supervisor", holder: address })
      expect((yield* duties.message(found[0]!)).body).toMatchObject({ pending: id, text, by })
    }).pipe(Effect.provide(layerDuties)))
  }))

  shopTest("makes the changes again, and the checks and the review of the open one run again", two, Effect.gen(function*() {
    yield* mergedAndOpen
    const files = yield* Files
    const { project } = yield* Shop
    const [handed] = yield* (yield* Store).rows("submission", { change: "second" as never })
    yield* files.write(join(project, ".mstack", "bus", "log"), "a message that no row names")
    expect(yield* again).toEqual({ "old store": 1, "ended changes": 1, "open changes": 1 })
    expect(yield* changesNow).toEqual(["first merged", "second open"])
    yield* looking((store) =>
      Effect.gen(function*() {
        expect(yield* store.rows("submission")).toEqual([handed])
        for (const table of ["review", "approval", "outbox", "batch_member"] as const) expect(yield* store.rows(table)).toEqual([])
        // The next batch does not take a name that the records have
        expect((yield* store.rows("batch")).map(({ id, state }) => [id, state])).toEqual([["b-0001", "merged"]])
        // What happened is not written again
        expect(yield* store.row("event", { kind: "batch.published" })).toBeDefined()
      }))
    expect(yield* stageOf("second")).toBe("checking")
    expect(yield* files.info(join(project, ".mstack", "bus"))).toBeUndefined()
    expect(yield* files.list(join(project, ".mstack", "bus-old"))).toHaveLength(1)
    const [copy] = yield* files.list(join(yield* state, "before"))
    expect(yield* files.list(join(yield* state, "before", copy!))).toContain("state.db")
    // Again changes nothing
    expect(yield* again).toEqual({ "old store": 1, "ended changes": 1, "open changes": 1 })
    expect(yield* changesNow).toEqual(["first merged", "second open"])
  }))

  shopTest("needs nothing of the store: with none there is the same", { recordFiles: { ...two.recordFiles, "sources.ndjson": "{}\n" } }, Effect.gen(function*() {
    yield* mergedAndOpen
    yield* takeStore
    expect(yield* again).toEqual({ "ended changes": 1, "open changes": 1 })
    expect(yield* changesNow).toEqual(["first merged", "second open"])
    yield* looking((store) => Effect.map(store.rows("batch"), (rows) => expect(rows.map(({ id }) => id)).toEqual(["b-0001"])))
  }))

  shopTest("hands over again what the lost store had, says to its reviewer that the report is lost, and a check asks for the review", two, Effect.gen(function*() {
    yield* mergedAndOpen
    const { commit } = (yield* (yield* Store).row("submission", { change: "second" as never }))!
    yield* takeStore
    yield* again
    expect(yield* stageOf("second")).toBe("checking")
    yield* anew(callProgram(check, supervisor, { commit, suite: "quick" }))
    expect(yield* stageOf("second")).toBe("reviewing")
    yield* looking((store) => Effect.gen(function*() {
      const [asked, ...more] = yield* store.rows("outbox", { kind: "review.requested" })
      expect(more).toEqual([])
      expect(asked).toMatchObject({ subject: "second", address: "reviewer/second" })
      expect(yield* store.readText({ path: asked!.body_path, sha256: asked!.body_sha256 })).toContain("The report of its writer was lost with the store")
    }))
    // Again, and it is the same one
    yield* again
    yield* looking((store) => Effect.map(store.rows("submission"), (rows) => expect(rows).toMatchObject([{ change: "second", number: 1, commit }])))
  }))

  shopTest("does not hand over what `submit` would refuse, and says why", two, Effect.gen(function*() {
    const { base, project } = yield* Shop
    yield* submitted("first", { "first.txt": "1" })
    yield* submitted("second", { "second.txt": "2" }, { item: "WEB-002" })
    const git = yield* Git
    const key = ["AKIA", "ABCDEFGHIJKLMNOP"].join("")
    const tree = yield* git.editTree(project, base, [{ path: "src/pay.txt", content: `key: ${key}\n` }])
    const withKey = yield* git.commitTree(project, { tree, parents: [base] as never, message: "Pay", author: { name: "w", email: "w@w" } })
    yield* git.run(project, ["update-ref", "refs/mstack/changes/second", withKey])
    const { answers } = yield* callProgram(rebuild, owner, {}).pipe(Effect.provide(rebuild.layer))
    const { says } = answers.find(({ what }) => what === "open changes")!
    expect(says).toContain("their checks and reviews run again: first. And are open, and nothing of them is checked until their writer hands them over: second (")
    expect(says).toContain("src/pay.txt")
    expect(says).not.toContain(key)
    expect([yield* stageOf("first"), yield* stageOf("second")]).toEqual(["checking", "writing"])
  }))

  shopTest("ends a dsh that its supervisor left alone, before it touches the store", two, Effect.gen(function*() {
    yield* mergedAndOpen
    const processes = yield* Processes
    const left = yield* processes.start(process.execPath, ["-e", "console.log(1); setInterval(() => {}, 1000)"], { env: hostMark((yield* Shop).project), outlives: true })
    yield* Stream.runHead(left.stdout)
    yield* again
    expect(yield* processes.isAlive(left)).toBe(false)
  }).pipe(Effect.scoped))

  shopTest("puts aside a store that is damaged", two, Effect.gen(function*() {
    yield* mergedAndOpen
    yield* takeStore
    writeFileSync(join(yield* state, "state.db"), "this is no store ".repeat(500))
    expect(yield* again).toEqual({ "old store": 1, "ended changes": 1, "open changes": 1 })
    expect(yield* changesNow).toEqual(["first merged", "second open"])
    const [aside] = yield* (yield* Files).list(join(yield* state, "before"))
    expect(yield* (yield* Files).read(join(yield* state, "before", aside!, "state.db"))).toContain("this is no store")
  }))

  shopTest("puts all of it aside, wherever it was killed while it did", two, Effect.gen(function*() {
    yield* mergedAndOpen
    const files = yield* Files
    const folder = yield* state
    const damaged = "this is no store ".repeat(500)
    for (let at = 1;; at += 1) {
      yield* takeStore
      yield* files.remove(join(folder, "before"))
      writeFileSync(join(folder, "state.db"), damaged)
      writeFileSync(join(folder, "state.db-wal"), "the last writes")
      let count = 0
      const cut = <A extends ReadonlyArray<unknown>, B, E>(call: (...given: A) => Effect.Effect<B, E>) => (...given: A) =>
        Effect.suspend(() => {
          count += 1
          return count >= at ? Effect.die("it was killed") : call(...given)
        })
      const killed = Files.of({ ...files, rename: cut(files.rename), write: cut(files.write), remove: cut(files.remove) })
      yield* Effect.exit(putAside(folder, join(folder, "before", "one")).pipe(Effect.provideService(Files, killed)))
      if (count < at) break
      // The one that finds it says where it is, whoever moved it
      expect(yield* again).toMatchObject({ "old store": 1 })
      const asides = yield* files.list(join(folder, "before"))
      const has = (aside: string, name: string, text: string) => Effect.map(files.readIfThere(join(folder, "before", aside, name)), (its) => its === text)
      const whole = yield* Effect.filter(asides, (aside) =>
        Effect.map(Effect.all([has(aside, "state.db", damaged), has(aside, "state.db-wal", "the last writes")]), (both) => both.every((is) => is)))
      expect(whole, `killed at ${at}: ${asides.join(", ")}`).toHaveLength(1)
      expect(yield* changesNow).toEqual(["first merged", "second open"])
    }
  }))

  const cutAfterTheMove = Effect.gen(function*() {
    yield* submitted("first", { "first.txt": "1" }, { approved })
    const tree = yield* Tree
    const cut = Tree.of({ ...tree, publish: (from, to) => Effect.andThen(tree.publish(from, to), Effect.die("the pass was killed")) })
    yield* Effect.exit(callProgram(merge, supervisor, { run: true }).pipe(Effect.provideService(Tree, cut)))
    expect((yield* openRecord("first")).outcome).toBe("open")
    expect(yield* inBase("first.txt")).toBe("1")
  })

  shopTest("finishes first what was cut halfway", two, Effect.gen(function*() {
    yield* cutAfterTheMove
    expect(yield* again).toEqual({ finished: 1, "old store": 1, "ended changes": 1, "open changes": 1 })
    expect(yield* openRecord("first")).toMatchObject({ outcome: "merged", merged: { batch: "b-0001" } })
    expect(yield* changesNow).toEqual(["first merged", "second open"])
  }))

  shopTest("a change that entered does not come back as open, though the store is lost and its record does not say it", two, Effect.gen(function*() {
    yield* cutAfterTheMove
    yield* takeStore
    expect(yield* again).toEqual({ merged: 1, "ended changes": 1, "open changes": 1 })
    expect(yield* openRecord("first")).toMatchObject({ outcome: "merged", merged: { batch: "b-0001" } })
    expect((yield* recordFiles).files.get("backlog/WEB-001.md")).toContain("state: done")
    expect(yield* changesNow).toEqual(["first merged", "second open"])
    yield* takeStore
    expect(yield* again).toEqual({ "ended changes": 1, "open changes": 1 })
  }))

  shopTest("refuses while somebody supervises", two, Effect.gen(function*() {
    yield* mergedAndOpen
    yield* (yield* Store).lease("supervisor", "30 seconds")
    expect(yield* refusalOf(rebuild, owner, {}).pipe(Effect.provide(rebuild.layer))).toBe("supervisor-running")
    expect(yield* (yield* Store).rows("submission")).toHaveLength(2)
  }).pipe(Effect.scoped))

  shopTest("two at once: the refusal names the other `rebuild`, and stops nobody", two, Effect.gen(function*() {
    yield* mergedAndOpen
    const store = yield* Store
    yield* store.lease(rebuildLease, "30 seconds")
    yield* store.lease(supervisorLease, "30 seconds")
    const error = (yield* Effect.flip(callProgram(rebuild, owner, {}).pipe(Effect.provide(rebuild.layer)))) as Refused
    expect(error).toMatchObject({ rule: "rebuild-running", says: `Another \`mstack rebuild\` is at work in this project: the process ${process.pid}` })
    expect(error.satisfy).not.toContain("--stop")
  }).pipe(Effect.scoped))

  shopTest("refuses it also when the store is damaged, by the server of its bus", two, Effect.gen(function*() {
    const { project } = yield* Shop
    yield* takeStore
    writeFileSync(join(yield* state, "state.db"), "this is no store ".repeat(500))
    const program = "require('node:child_process').spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { stdio: 'inherit' }); setInterval(() => {}, 1000)"
    const its = yield* (yield* Processes).start(process.execPath, ["-e", program, "mstack", "supervise"], { env: boardMark(project) })
    yield* Stream.runHead(its.stdout)
    expect(yield* refusalOf(rebuild, owner, {}).pipe(Effect.provide(rebuild.layer))).toBe("supervisor-running")
    expect(yield* (yield* Files).info(join(yield* state, "before"))).toBeUndefined()
  }).pipe(Effect.scoped))

  shopTest("in a clone, takes the records from its remote", two, Effect.gen(function*() {
    yield* mergedAndOpen
    const { project, root } = yield* Shop
    const git = yield* Git
    const clone = join(root, "clone")
    yield* git.run(root, ["clone", "--quiet", project, clone])
    const its = { name: "clone", path: clone, host: null, controller: undefined }
    const place = { ...yield* Place, project: Effect.succeed(its), projects: Effect.succeed([its]), folder: clone }
    const lines = yield* callProgram(rebuild, owner, {}).pipe(Effect.provide(rebuild.layer), Effect.provideService(Place, place))
    expect(lines.answers.map(({ count, what }) => `${what} ${count}`)).toEqual(["records 1", "ended changes 1", "open changes 1"])
  }))
})

describe("a machine that is lost", () => {
  const sending: ShopOptions = { ...two, mstackYaml: { merge: { push: "origin" } } }
  const refsOf = (repo: string) => Effect.map(Effect.flatMap(Git, (git) => git.refs(repo, "refs/")), (all) => new Map(all.map(({ commit, ref }) => [ref, commit])))
  const until = <E, R>(what: Effect.Effect<boolean, E, R>) => Effect.repeat(Effect.andThen(Effect.sleep("50 millis"), what), { until: (is) => is })
  /** A remote with the base, as the owner sends it, and with nothing of mstack. */
  const remoteOf = Effect.gen(function*() {
    const { base, commitRecords, git, root } = yield* Shop
    const remote = join(root, "remote.git")
    yield* git("init", "--quiet", "--bare", remote)
    yield* git("remote", "add", "origin", remote)
    yield* git("push", "--quiet", "origin", "main")
    yield* commitRecords({ "changes/second.md": sending.recordFiles!["changes/second.md"]!.replace("1".repeat(40), base) })
    return remote
  })
  const hasRecords = Effect.fnUntraced(function*(remote: string) {
    const [here, there] = [yield* refsOf((yield* Shop).project), yield* refsOf(remote)]
    return there.get("refs/heads/mstack/records") === here.get("refs/heads/mstack/records")
  })

  /** What `rebuild` says of the open changes in a new clone, and what the start of the team makes for the writer of `second`. */
  const goesOnIn = Effect.fnUntraced(function*(remote: string) {
    const { git, root } = yield* Shop
    const clone = join(root, "clone")
    yield* git("clone", "--quiet", remote, clone)
    const its = { name: "clone", path: clone, host: null, controller: undefined }
    const place = { ...yield* Place, project: Effect.succeed(its), projects: Effect.succeed([its]), folder: clone }
    return yield* Effect.gen(function*() {
      const { answers } = yield* callProgram(rebuild, owner, {}).pipe(Effect.provide(rebuild.layer))
      const workspaces = yield* Workspaces
      yield* workspaces.repair
      const { head } = yield* workspaces.look(workspaces.folderOf(Address.make("writer/second")))
      const { stage } = yield* (yield* Stages).of("second" as never)
      return { says: answers.find(({ what }) => what === "open changes")!.says, head, stage }
    }).pipe(Effect.provide(layerQueueOf.pipe(Layer.provideMerge(Layer.succeed(Place, place)), Layer.provideMerge(layerSystem)), { local: true }))
  })

  shopTest("an open change goes on in a clone from its last commit, that went to the remote beside the records", sending, Effect.gen(function*() {
    const remote = yield* remoteOf
    yield* submitted("first", { "first.txt": "1" }, { approved })
    const { commit } = yield* submitted("second", { "second.txt": "2" }, { item: "WEB-002" })
    const records = yield* Records
    const { value } = yield* records.get("backlog", "WEB-002")
    yield* records.write({ records: [{ kind: "backlog", id: "WEB-002", rev: value.header.rev, value }], by: "general-cto", message: "The same again" })
    yield* until(Effect.map(refsOf(remote), (refs) => refs.has("refs/mstack/changes/first") && refs.has("refs/mstack/changes/second")))
    // The one that ends is taken out
    yield* callProgram(merge, supervisor, { run: true })
    yield* until(Effect.map(refsOf(remote), (refs) => !refs.has("refs/mstack/changes/first")))
    expect(yield* hasRecords(remote)).toBe(true)
    // Nothing else is there. The base is the one that `merge` sent
    const there = yield* refsOf(remote)
    expect([...there.keys()]).toEqual(["refs/heads/main", "refs/heads/mstack/records", "refs/mstack/changes/second"])
    expect(there.get("refs/heads/main")).toBe((yield* refsOf((yield* Shop).project)).get("refs/heads/main"))
    expect(there.get("refs/mstack/changes/second")).toBe(commit)

    const { head, says, stage } = yield* goesOnIn(remote)
    expect(stage).toBe("checking")
    expect(says).toBe("are open at their last commit, and their checks and reviews run again: second")
    expect(head).toBe(commit)
  }))

  shopTest("with a remote that takes only branches, the records arrive, and `rebuild` says that the commits are not here", sending, Effect.gen(function*() {
    const remote = yield* remoteOf
    yield* (yield* Files).write(join(remote, "hooks", "update"), "#!/bin/sh\ncase \"$1\" in refs/mstack/*) echo 'only branches' >&2; exit 1;; esac\n", 0o755)
    yield* mergedAndOpen
    yield* until(hasRecords(remote))
    const { head, says } = yield* goesOnIn(remote)
    expect(says).toBe("are open, and no commit of them is here, so each one starts again from the base where it was opened: second. Why: origin does not have them")
    expect(head).toBe((yield* Shop).base)
  }))

  // ---------------------------------------------------------------- the same change in two computers

  const alone: ShopOptions = { ...sending, recordFiles: recordsOf("second", { item: "WEB-002" }) }
  const ref = "refs/mstack/changes/second"
  const refAt = (repo: string, name = ref) => Effect.map(refsOf(repo), (refs) => refs.get(name))
  /** Something is written, so the records go to the remote, and the commits of the changes with them. */
  const touch = Effect.gen(function*() {
    const records = yield* Records
    const { value } = yield* records.get("backlog", "WEB-002")
    yield* records.write({ records: [{ kind: "backlog", id: "WEB-002", rev: value.header.rev, value }], by: "general-cto", message: "The same again" })
  })
  /** What a writer hands over in one of the computers. */
  const handsOver = Effect.fnUntraced(function*(repo: string, files: Readonly<Record<string, string>>, ...parents: ReadonlyArray<string>) {
    const git = yield* Git
    const tree = yield* git.editTree(repo, parents[0]!, Object.entries(files).map(([path, content]) => ({ path, content })))
    const commit = yield* git.commitTree(repo, { tree, parents: parents as never, message: "More work", author: { name: "w", email: "w@w" } })
    yield* git.run(repo, ["update-ref", ref, commit])
    return commit
  })
  /** What a program does that writes a record and ends: its git goes on alone, and says there what the remote answered. */
  const command = Effect.gen(function*() {
    const { project } = yield* Shop
    yield* Effect.scoped(Effect.flatten(makePush(project)))
  })
  const flagTexts = Effect.gen(function*() {
    const store = yield* Store
    return yield* Effect.forEach(yield* store.rows("flag", { subject: "second" }), ({ text_path: path, text_sha256: sha256 }) => store.readText({ path, sha256 }))
  })
  const secondSent = Effect.fnUntraced(function*(remote: string) {
    const { commit } = yield* submitted("second", { "second.txt": "2" }, { item: "WEB-002" })
    yield* touch
    yield* until(Effect.map(refAt(remote), (at) => at === commit))
    yield* until(Effect.map(refAt((yield* Shop).project, "refs/mstack/pushed/origin/second"), (at) => at === commit))
    return commit
  })

  shopTest("the computer of before does not write over what another one sent, says it once, and joins the two", alone, Effect.gen(function*() {
    const remote = yield* remoteOf
    const { git, project, root } = yield* Shop
    const x = yield* secondSent(remote)
    yield* until(hasRecords(remote))
    yield* goesOnIn(remote)
    const clone = join(root, "clone")
    const y = yield* handsOver(clone, { "second.txt": "newer" }, x)
    yield* git("-C", clone, "push", "--quiet", "origin", `${y}:${ref}`)

    // Here it is only older
    yield* touch
    yield* until(Effect.map(refAt(project, "refs/mstack/seen/origin/second"), (at) => at === y))
    expect(yield* flagTexts).toEqual([])
    expect(yield* refAt(remote)).toBe(y)

    const z = yield* handsOver(project, { "other.txt": "never sent" }, x)
    yield* command
    const log = join(project, ".mstack", "logs", "push-records.log")
    yield* until(Effect.map(Effect.flatMap(Files, (files) => files.readIfThere(log)), (text) => text?.includes("stale info") === true))
    expect(yield* refAt(remote)).toBe(y)
    yield* touch
    yield* until(Effect.map(flagTexts, (all) => all.length > 0))
    const [text] = yield* flagTexts
    expect(text).toContain(z)
    expect(text).toContain(y)

    // The writer goes on, and it is the same flag
    const later = yield* handsOver(project, { "other.txt": "more" }, z)
    yield* git("update-ref", "-d", "refs/mstack/seen/origin/second")
    yield* touch
    yield* until(Effect.map(refAt(project, "refs/mstack/seen/origin/second"), (at) => at === y))

    const joined = yield* handsOver(project, { "second.txt": "newer" }, later, y)
    yield* touch
    yield* until(Effect.map(refAt(remote), (at) => at === joined))
    expect(yield* flagTexts).toHaveLength(1)
  }))

  shopTest("a writer that made its commits again sends them over its own", sending, Effect.gen(function*() {
    const remote = yield* remoteOf
    yield* secondSent(remote)
    const { base, project } = yield* Shop
    const again = yield* handsOver(project, { "second.txt": "again" }, base)
    yield* command
    yield* until(Effect.map(refAt(remote), (at) => at === again))
  }))

  shopTest("one that ended is taken out though nobody noted that it went, and not when another computer went on with it", sending, Effect.gen(function*() {
    const remote = yield* remoteOf
    const { base, git, project } = yield* Shop
    yield* submitted("first", { "first.txt": "1" }, { approved })
    const x = yield* secondSent(remote)
    yield* until(Effect.map(refAt(project, "refs/mstack/pushed/origin/first"), (at) => at !== undefined))
    // Its git died between the two
    yield* git("update-ref", "-d", "refs/mstack/pushed/origin/first")
    yield* callProgram(merge, supervisor, { run: true })
    yield* until(Effect.map(refAt(remote, "refs/mstack/changes/first"), (at) => at === undefined))

    const y = yield* handsOver(project, { "second.txt": "newer" }, x)
    yield* git("push", "--quiet", "origin", `${y}:${ref}`)
    yield* git("update-ref", ref, x)
    const records = yield* Records
    const { text, value } = yield* records.get("change", "second")
    expect(text).toContain("outcome: open")
    yield* records.write({
      records: [{ kind: "change", id: "second", rev: value.header.rev, value: { ...value, header: { ...value.header, outcome: "abandoned", abandoned: { at: approved as never, by: "general-cto" as never, reason: "No" as never } } } }],
      by: "general-cto", message: "Abandon second"
    })
    yield* until(Effect.map(flagTexts, (all) => all.length > 0))
    expect((yield* flagTexts)[0]).toContain(y)
    expect(yield* refAt(remote)).toBe(y)
    expect(base).not.toBe(y)
  }))

  const openNow = Effect.map(callProgram(rebuild, owner, {}).pipe(Effect.provide(rebuild.layer)), ({ answers }) => answers.find(({ what }) => what === "open changes")!.says)

  shopTest("`rebuild` brings the newer commit of the remote, and says when the two went apart or when it could not ask", alone, Effect.gen(function*() {
    const remote = yield* remoteOf
    const { git, project } = yield* Shop
    const x = yield* secondSent(remote)
    const y = yield* handsOver(project, { "second.txt": "newer" }, x)
    yield* git("push", "--quiet", "origin", `${y}:${ref}`)
    yield* git("update-ref", ref, x)
    yield* (yield* Files).makeFolder(join(project, ".mstack", "workspaces", "second"))
    expect(yield* openNow).toContain("are open at a newer commit, that came from origin, and the folder of their writer here is older: second.")
    expect(yield* refAt(project)).toBe(y)

    const z = yield* handsOver(project, { "other.txt": "never sent" }, x)
    const says = yield* openNow
    expect(says).toContain(`second, that is at ${z} here and at ${y} in origin`)
    expect(yield* refAt(project)).toBe(z)

    yield* git("remote", "set-url", "origin", join(remote, "gone"))
    expect(yield* openNow).toMatch(/^are open at their last commit.*: second\. And it is not known whether origin has newer ones: /)
  }))

  // ---------------------------------------------------------------- a key in a commit

  const lines: ShopOptions = { ...sending, lines: ["web", "api"] }
  shopTest("a commit that adds a key does not leave the computer, its CTO reads where it is and never what it says, and the records go", lines, Effect.gen(function*() {
    const remote = yield* remoteOf
    const { base, project } = yield* Shop
    const key = ["AKIA", "ABCDEFGHIJKLMNOP"].join("")
    yield* submitted("second", { "second.txt": "2" }, { item: "WEB-002" })
    const withKey = yield* handsOver(project, { "src/pay.txt": `one\nkey: ${key}\n` }, base)
    // It took it out later, and who gets the commits gets it all the same
    const out = yield* handsOver(project, { "src/pay.txt": "one\n" }, withKey)
    yield* command
    yield* touch
    yield* until(Effect.map(flagTexts, (all) => all.length > 0))
    yield* until(hasRecords(remote))
    expect(yield* refAt(remote)).toBeUndefined()
    const [text, ...more] = yield* flagTexts
    expect(more).toEqual([])
    expect(text).toContain("- line 2 of src/pay.txt: a key of Amazon")
    expect(text).toContain(out.slice(0, 8))
    expect(text).not.toContain(key)
    expect(yield* (yield* Store).rows("outbox", { kind: "flag" })).toMatchObject([{ address: "line-cto/web", subject: "second" }])
    const log = yield* (yield* Files).readIfThere(join(project, ".mstack", "logs", "push-records.log"))
    expect(log ?? "").not.toContain(key)

    const clean = yield* handsOver(project, { "src/pay.txt": "one\n" }, base)
    yield* touch
    yield* until(Effect.map(refAt(remote), (at) => at === clean))
  }))
})
