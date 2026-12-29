import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import { readdirSync, utimesSync } from "node:fs"
import { dirname, join } from "node:path"
import { defaultMstackYaml } from "../../../test/support/world.ts"
import { noChecks } from "../records/new-project/product-file.ts"
import { Place } from "../program/place.ts"
import { Address } from "../schema/address.ts"
import { printYaml } from "../schema/codec.ts"
import { Commit, Text, Uuid } from "../schema/ids.ts"
import type { CheckResultRow } from "../schema/tables/index.ts"
import { Files, Git, Processes } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { Checks, Tree } from "../services/tree.ts"
import { checksFor } from "./check-yaml.ts"
import { layerTree } from "./tree.ts"
import { layerChecks } from "./checks.ts"
import { raiseFlag } from "./flag.ts"
import { layerSandbox, Places } from "./fixtures/host.ts"
import { at, itemRecord, layerShop, recordFiles, recordsOf, Shop, submitted } from "./fixtures/shop.ts"
import type { ShopOptions } from "./fixtures/shop.ts"
import { makeSignal } from "./fixtures/signal.ts"

const shopTest = (name: string, options: ShopOptions, test: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.provide(layerShop(options)))) as Effect.Effect<void, unknown>)

/** In a command of the checks: the folder of the world, which its clone knows by its only remote. */
const root = `"$(dirname "$(git remote get-url origin)")"`
/** Each run leaves a line there. */
const counts = `echo ran >> ${root}/runs`

const runs = Effect.gen(function*() {
  const text = yield* (yield* Files).readIfThere(join((yield* Shop).root, "runs"))
  return (text ?? "").split("\n").length - 1
})
const check = (commit: string, more: { readonly suite?: "quick" | "full"; readonly again?: boolean; readonly merged?: boolean; readonly asked_by?: string } = {}) =>
  Effect.flatMap(Checks, (checks) => checks.run({ commit: Commit.make(commit), suite: "quick", asked_by: "owner", ...more }))
const ended = (commit: string, more: Parameters<typeof check>[1] = {}) =>
  Effect.map(check(commit, more), (one) => {
    if (one._tag !== "Ended") throw new Error("it found a conflict")
    return one
  })
const attempts = Effect.flatMap(Store, (store) => store.rows("check_result", {}, { order: ["started_at", "attempt"] }))
const logOf = (row: CheckResultRow) => Effect.flatMap(Files, (files) => files.read(row.log_path!))
const folders = Effect.map(Shop, ({ project }) => readdirSync(join(project, ".mstack", "workspaces")).filter((name) => name.startsWith("check-")))

describe("a run", () => {
  shopTest("writes a pass, and the same tree is not checked again", { mstackYaml: { checks: { quick: counts, full: counts, timeout_minutes: 5 } } }, Effect.gen(function*() {
    const shop = yield* Shop
    const first = yield* ended(shop.base)
    expect(first).toMatchObject({ before: false, tail: undefined, row: { state: "passed", exit_code: 0, attempt: 1, suite: "quick" } })
    expect(first.row.ended_at).not.toBeNull()
    const log = yield* logOf(first.row)
    const same = yield* shop.change("same", { "docs/use.md": "only a document" })
    expect(yield* ended(same)).toMatchObject({ before: true, key: first.key, row: first.row })
    expect(yield* logOf(first.row)).toBe(log)
    expect(yield* runs).toBe(1)
    expect(yield* ended(same, { again: true })).toMatchObject({ before: false, row: { attempt: 2 } })
    expect(yield* runs).toBe(2)
    expect(yield* folders).toEqual([])
    const events = yield* (yield* Store).rows("event", {}, { order: ["seq"] })
    expect(events.map(({ kind }) => kind)).toEqual(["check.started", "check.ended", "check.started", "check.ended"])
    expect(yield* (yield* Store).rows("process", { state: { not: "ended" } })).toEqual([])
  }))

  shopTest("runs once more by itself before it says that it fails, and shows the end of the log", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const broken = yield* shop.change("bad", { broken: "the sum is wrong" })
    const one = yield* ended(broken)
    expect(one.row).toMatchObject({ state: "failed", exit_code: 1, attempt: 2 })
    expect(one.tail).toContain("the quick checks fail: the sum is wrong")
    expect((yield* attempts).map(({ state }) => state)).toEqual(["failed", "failed"])
    // A failure is not an answer for ever
    expect((yield* ended(broken)).row.attempt).toBe(4)
  }))

  shopTest("has a home, a temporary folder, a git identity and ports of its own, and nothing of who started it", {
    mstackYaml: { checks: { quick: "env; pwd; git config user.name; touch \"$HOME/a\" \"$TMPDIR/b\"", full: "true", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const shop = yield* Shop
    const log = yield* logOf((yield* ended(shop.base)).row)
    const env = Object.fromEntries(log.split("\n").filter((line) => /^\w+=/.test(line)).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]))
    const workspaces = join(shop.project, ".mstack", "workspaces")
    expect(env["HOME"]).toMatch(/check-[0-9a-f]{8}\/home$/)
    expect(env["HOME"]!.startsWith(workspaces)).toBe(true)
    expect(env["TMPDIR"]!.startsWith(workspaces)).toBe(true)
    expect(env["MSTACK_PORT_BASE"]).toBe("21340")
    expect(env["MSTACK_SESSION"]).toMatch(/:check:/)
    expect(env["MSTACK_TEST_WORLD"]).toBeUndefined()
    expect(log).toContain("\nmstack\n")
    expect(log).toContain("no sandbox")
  }))

  shopTest("is refused when the command changes files that git tracks", {
    mstackYaml: { checks: { quick: "echo formatted > src/dates.txt; rm README.md; echo new > coverage.txt", full: "true", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const shop = yield* Shop
    const error = yield* Effect.flip(check(shop.base))
    expect(error).toMatchObject({ _tag: "Refused", rule: "changed-files" })
    expect(error.message).toContain("README.md, src/dates.txt")
    expect(error.message).not.toContain("coverage.txt")
    expect((yield* attempts).map(({ state }) => state)).toEqual(["failed", "failed"])
    expect(yield* (yield* Files).read(join(shop.project, "src/dates.txt"))).toContain("one\n")
  }))

  shopTest("cannot hide what it changed in the git of its own folder", {
    mstackYaml: { checks: { quick: "echo x > src/dates.txt; git add -A; git commit -qm hidden; git config core.fsmonitor false", full: "true", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    expect(yield* Effect.flip(check((yield* Shop).base))).toMatchObject({ rule: "changed-files" })
  }))

  shopTest("takes out of what it shows a line that looks like a key", {
    mstackYaml: { checks: { quick: "echo before; echo 'token ghp_0123456789abcdefghijABCDEFGHIJ012345'; echo after; exit 1", full: "true", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const { row, tail } = yield* ended((yield* Shop).base)
    expect(tail).toContain("before")
    expect(tail).toContain("after")
    expect(tail).not.toContain("ghp_")
    expect(yield* logOf(row)).toContain("ghp_")
  }))

  shopTest("asks for its place with the class of what it is for", {}, Effect.gen(function*() {
    const { base } = yield* Shop
    yield* check(base)
    yield* check(base, { suite: "full" })
    yield* check(base, { suite: "full", merged: true, again: true })
    const places = yield* Places
    expect(places.asked.map((one) => one.class)).toEqual([3, 5, 2])
    expect(places.used).toHaveLength(3)
  }))

  shopTest("asks for its place with the order of the item of its change, and how many open ones wait for it", {
    recordFiles: {
      ...recordsOf("dates", { item: "WEB-001" }),
      "backlog/WEB-002.md": itemRecord("WEB-002", { after: ["WEB-001"] }),
      "backlog/WEB-003.md": itemRecord("WEB-003", { after: ["WEB-001", "WEB-002"] }),
      "backlog/WEB-004.md": itemRecord("WEB-004", { after: ["WEB-001"] }).replace("state: open", "state: done")
    }
  }, Effect.gen(function*() {
    const { base } = yield* Shop
    const { commit } = yield* submitted("dates", { "src/new.txt": "new" })
    yield* check(commit)
    yield* check(commit, { suite: "full" })
    // It is of no change, and the next one is of a writer that did not submit it
    yield* check(base)
    yield* check(base, { again: true, asked_by: "writer/dates" })
    const of = { unblocks: 2, order: 10 }
    expect((yield* Places).asked).toEqual([
      { purpose: "check", class: 3, quick: true, ...of },
      { purpose: "check", class: 5, ...of },
      { purpose: "check", class: 3, quick: true },
      { purpose: "check", class: 3, quick: true, ...of }
    ])
  }))
})

describe("the first checks", () => {
  const marker = { noQuick: true, mstackYaml: { checks: { full: noChecks, timeout_minutes: 5 } } }
  const candidate = (full: string) => printYaml({ ...defaultMstackYaml, checks: { full, timeout_minutes: 1 } })

  it.effect("requires the exact marker and every batch member, and separates trial, first and base keys", () => {
    const commit = Commit.make("1".repeat(40))
    const mixed = Commit.make("2".repeat(40))
    const checks = { quick: "true", full: "true", timeout_minutes: 1 }
    let full = noChecks
    const services = Layer.mergeAll(
      Layer.mock(Place)({
        project: Effect.succeed({ name: "test", path: "project", host: null, controller: undefined }),
        folder: "project", mstackHome: "home", env: {}
      }),
      Layer.mock(Files)({ readIfThere: () => Effect.undefined }),
      Layer.mock(Git)({
        changedFiles: (_, __, to) => Effect.succeed([{ path: "mstack.yaml", status: "M" }, ...(to === mixed ? [{ path: "extra", status: "A" }] : [])]),
        treeWithout: (_, tree, ignore) => Effect.succeed(ignore.includes("mstack.yaml") ? "ignored" : tree)
      }),
      Layer.mock(Records)({
        find: () => Effect.undefined,
        mstackYaml: (at) => Effect.succeed({
          format: "2.0", base: "main", product: [], merge: { push: "none" }, ignore_paths: ["mstack.yaml"],
          checks: at === undefined ? { ...checks, full, timeout_minutes: 5 } : checks
        })
      })
    )
    return Effect.gen(function*() {
      const where = { project: "project", git: yield* Git, records: yield* Records }
      const tree = yield* Tree
      const first = yield* checksFor(where, commit, { members: [commit] })
      expect(first).toMatchObject({ source: "first", yaml: { checks } })
      expect((yield* checksFor(where, commit, { members: [commit, mixed] })).source).toBe("base")
      const key = yield* tree.key(commit, "quick")
      expect(yield* tree.key(commit, "quick", first)).toBe(key)
      expect(yield* tree.key(Commit.make("3".repeat(40)), "quick")).not.toBe(key)
      const trial = yield* tree.key(commit, "quick", yield* checksFor(where, commit, { own: true }))
      full = noChecks + " "
      expect((yield* checksFor(where, commit)).source).toBe("base")
      expect(new Set([key, trial, yield* tree.key(commit, "quick")]).size).toBe(3)
    }).pipe(Effect.provide(layerTree.pipe(Layer.provideMerge(services))))
  })

  shopTest("uses the marker for a mixed change, a missing or malformed file, or an unchanged marker", marker, Effect.gen(function*() {
    const shop = yield* Shop
    const other = yield* shop.change("other", { "mstack.yaml": candidate("true"), "docs/use.md": "ignored by normal keys" })
    const missing = yield* shop.change("missing", { "mstack.yaml": null })
    const malformed = yield* shop.change("malformed", { "mstack.yaml": "[" })
    const unchanged = yield* shop.change("unchanged", { "mstack.yaml": candidate(noChecks) })
    const where = { project: shop.project, git: yield* Git, records: yield* Records }
    expect((yield* checksFor(where, Commit.make(missing))).source).toBe("base")
    for (const commit of [other, malformed, unchanged]) {
      const full = yield* ended(commit, { suite: "full" })
      expect(full.row).toMatchObject({ state: "failed", exit_code: 1 })
      expect(full.tail).toContain("write it in checks.full")
    }
  }))

  shopTest("a real base command still judges a change to mstack.yaml", {
    mstackYaml: { checks: { full: "echo base; exit 9", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const commit = yield* (yield* Shop).change("replace", { "mstack.yaml": candidate("true") })
    expect((yield* ended(commit, { suite: "full" })).row).toMatchObject({ state: "failed", exit_code: 9 })
  }))
})

describe("the full checks", () => {
  shopTest("are of the commit merged with the base of now", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const { commit } = yield* submitted("good", { "src/new.txt": "new" })
    expect((yield* ended(commit, { suite: "full" })).row.state).toBe("passed")
    yield* shop.commit({ broken: "by somebody else" })
    expect((yield* ended(commit)).row.state).toBe("passed")
    const full = yield* ended(commit, { suite: "full" })
    expect(full.row.state).toBe("failed")
    // Which run was of its last base is written in the submission
    expect(yield* (yield* Store).row("submission", { commit })).toMatchObject({ full_key: full.key, conflict: null })
    // The tree of a batch has the base in it already
    expect((yield* ended(commit, { suite: "full", merged: true })).before).toBe(true)
  }))

  shopTest("keep the conflict when there is no merge", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const { change, commit } = yield* submitted("late", { "src/dates.txt": "mine\n" })
    const base = yield* shop.commit({ "src/dates.txt": "theirs\n" })
    expect(yield* check(commit, { suite: "full" })).toEqual({ _tag: "Conflict", base, files: ["src/dates.txt"] })
    expect(yield* (yield* Store).row("submission", { change })).toMatchObject({ full_key: null, conflict: { base, files: ["src/dates.txt"] } })
    expect(yield* attempts).toEqual([])
  }))

  shopTest("look at the records beside the command", { recordFiles: { "backlog/WEB-009.md": "---\nformat: '2.0'\n---\nno title" } }, Effect.gen(function*() {
    const { base } = yield* Shop
    expect((yield* ended(base)).row.state).toBe("passed")
    const full = yield* ended(base, { suite: "full" })
    expect(full.row).toMatchObject({ state: "failed", exit_code: 0 })
    expect(full.tail).toContain("backlog/WEB-009.md")
  }))
})

/** Another one that asks for the same. It is given once it waits for who has the lease. */
const whoWaits = Effect.fnUntraced(function*(commit: string) {
  const store = yield* Store
  const waits = yield* Deferred.make<void>()
  const itsStore = Layer.succeed(Store, { ...store, waitFor: (look) => Effect.andThen(Deferred.succeed(waits, undefined), store.waitFor(look)) })
  const running = yield* Effect.forkChild(ended(commit).pipe(Effect.provide(Layer.provide(layerChecks, itsStore), { local: true })))
  yield* Deferred.await(waits)
  return running
})

describe("two at once, and what is cut", () => {
  shopTest("the second one waits for the first and runs nothing", {
    mstackYaml: { checks: { quick: `${counts}; echo here > ${root}/reached; cat ${root}/go`, full: "true", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const { base } = yield* Shop
    const reached = yield* makeSignal("reached")
    const go = yield* makeSignal("go")
    const first = yield* Effect.forkChild(ended(base))
    yield* reached.heard
    const second = yield* whoWaits(base)
    yield* go.said
    const [a, b] = [yield* Fiber.join(first), yield* Fiber.join(second)]
    expect(b.row).toEqual(a.row)
    expect(yield* runs).toBe(1)
  }))

  for (const [third, state] of [["exit 0", "passed"], ["exit 1", "failed"]] as const) {
    shopTest(`one failure of a run that is then stopped is not the result of who waits: the next try ${state}`, {
      mstackYaml: {
        checks: {
          quick: `${counts}; case $(grep -c ran ${root}/runs) in 1) echo here > ${root}/reached; cat ${root}/go; exit 1;; 2) echo here > ${root}/reached; sleep 1000;; *) ${third};; esac`,
          full: "true",
          timeout_minutes: 5
        }
      }
    }, Effect.gen(function*() {
      const { base } = yield* Shop
      const [reached, go] = [yield* makeSignal("reached"), yield* makeSignal("go")]
      const first = yield* Effect.forkChild(ended(base))
      yield* reached.heard
      const second = yield* whoWaits(base)
      yield* go.said
      yield* reached.heard
      yield* Fiber.interrupt(first)
      expect(yield* Fiber.join(second)).toMatchObject({ before: false, row: { state, attempt: 3 } })
      expect((yield* attempts).map((one) => one.state)).toEqual(["failed", "interrupted", state])
      expect(yield* runs).toBe(3)
    }))
  }

  shopTest("two failures are the result of who waits too, and it runs nothing", {
    mstackYaml: { checks: { quick: `${counts}; echo here > ${root}/reached; cat ${root}/go; exit 1`, full: "true", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const { base } = yield* Shop
    const [reached, go] = [yield* makeSignal("reached"), yield* makeSignal("go")]
    const first = yield* Effect.forkChild(ended(base))
    yield* reached.heard
    const second = yield* whoWaits(base)
    yield* go.said
    yield* reached.heard
    yield* go.said
    const [a, b] = [yield* Fiber.join(first), yield* Fiber.join(second)]
    expect(b.row).toEqual(a.row)
    expect(b.row).toMatchObject({ state: "failed", attempt: 2 })
    expect(yield* runs).toBe(2)
  }))

  shopTest("one that is stopped is not a result, and leaves nothing running", {
    mstackYaml: { checks: { quick: `echo here > ${root}/reached; sleep 1000`, full: "true", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const { base } = yield* Shop
    const reached = yield* makeSignal("reached")
    const first = yield* Effect.forkChild(check(base))
    yield* reached.heard
    const [row] = yield* (yield* Store).rows("process", { state: "running" })
    yield* Fiber.interrupt(first)
    expect((yield* attempts).map(({ state }) => state)).toEqual(["interrupted"])
    expect(yield* (yield* Processes).isAlive({ pid: row!.pid!, startedAt: row!.pid_started_at! })).toBe(false)
    expect(yield* folders).toEqual([])
    const key = yield* (yield* Tree).key(Commit.make(base), "quick")
    expect(yield* (yield* Checks).last(key, "quick")).toBeUndefined()
  }))

  shopTest("the next run ends what one that was killed left", {}, Effect.gen(function*() {
    const { base, project } = yield* Shop
    const store = yield* Store
    const files = yield* Files
    const key = yield* (yield* Tree).key(Commit.make(base), "quick")
    const id = Uuid.make("aaaaaaaa-0000-4000-8000-000000000000")
    const left = yield* (yield* Processes).start("sleep", ["1000"])
    yield* store.transaction((tx) =>
      Effect.gen(function*() {
        yield* tx.insert("process", { id, purpose: "check", session: null, marker: Text.make("x"), pid: left.pid, pid_started_at: left.startedAt, group: left.group, state: "running" })
        yield* tx.insert("check_result", { tree_key: key, suite: "quick", attempt: 1, asked_by: Address.make("general-cto"), state: "running", exit_code: null, log_path: null, seconds: null, started_at: at("2026-12-20T10:00:00.000Z"), ended_at: null })
      })
    )
    const folder = join(project, ".mstack", "workspaces", "check-aaaaaaaa")
    const fresh = join(project, ".mstack", "workspaces", "check-bbbbbbbb")
    yield* files.write(join(folder, "clone", "a"), "a")
    yield* files.makeFolder(fresh)
    const then = new Date(Date.now() - 120_000)
    yield* Effect.sync(() => utimesSync(folder, then, then))
    expect((yield* ended(base)).row).toMatchObject({ state: "passed", attempt: 2 })
    expect((yield* attempts).map(({ state }) => state)).toEqual(["interrupted", "passed"])
    expect(yield* left.exitCode).toBeGreaterThan(128)
    expect(yield* folders).toEqual(["check-bbbbbbbb"])
  }))

  it.effect("one that does not end in its time failed", () =>
    Effect.gen(function*() {
      const { base } = yield* Shop
      const reached = yield* makeSignal("reached")
      const running = yield* Effect.forkChild(ended(base))
      for (const _ of ["the first", "the second"]) {
        yield* reached.heard
        yield* TestClock.adjust("5 minutes")
      }
      const { row, tail } = yield* Fiber.join(running)
      expect(row).toMatchObject({ state: "failed", exit_code: null, attempt: 2 })
      expect(tail).toContain("did not end in 5 minutes")
    }).pipe(Effect.provide(layerShop({
      mstackYaml: { checks: { quick: `echo here > ${root}/reached; sleep 1000`, full: "true", timeout_minutes: 5 } }
    }))) as Effect.Effect<void, unknown>)
})

describe("inside dsh", () => {
  const writeOutside = (suite: "quick" | "full") =>
    `touch inside.new "$HOME/b" "$TMPDIR/c" ${root}/${suite}-outside && printf 'clone=%s\nhome=%s\n' "$PWD" "$HOME"`

  it.live("quick and full can write outside their private folders, but prepare cannot", () =>
    Effect.gen(function*() {
      const { base, project, root: world } = yield* Shop
      const files = yield* Files
      const workspaces = join(project, ".mstack", "workspaces")
      for (const suite of ["quick", "full"] as const) {
        const { row } = yield* ended(base, { suite })
        expect(row).toMatchObject(suite === "quick" ? { state: "passed", exit_code: 0 } : { state: "failed", exit_code: 7 })
        for (const attempt of (yield* attempts).filter((one) => one.suite === suite)) {
          const log = yield* logOf(attempt)
          expect(log.split("\n")[0]).toContain(`(if run): ${suite} suite: no sandbox; prepare: dsh sandbox`)
          expect(log).toContain(`\nclone=${workspaces}/check-`)
          expect(log).toContain(`\nhome=${workspaces}/check-`)
          expect(log).toMatch(/\/clone\nhome=.*\/home\n/)
          if (suite === "quick") expect(log).toContain("\nprepare was denied\n")
          else expect(log).not.toContain("prepare was denied")
        }
        expect(yield* files.info(join(world, `${suite}-outside`))).toBeDefined()
      }
      expect(yield* files.info(join(world, "prepare-outside"))).toBeUndefined()
    }).pipe(Effect.provide(layerShop({
      mstackYaml: {
        prepare: `if (touch ${root}/prepare-outside) 2>/dev/null; then exit 9; fi; echo prepare was denied`,
        checks: {
          quick: writeOutside("quick"),
          full: `${writeOutside("full")} && exit 7`,
          timeout_minutes: 5
        }
      }
    }).pipe(Layer.provide(layerSandbox)))) as Effect.Effect<void, unknown>)
})

describe("what `prepare` makes", () => {
  const prepare = `echo ran >> ${root}/runs; mkdir -p node_modules/dep web/node_modules; cp lock node_modules/dep/version; echo web > web/node_modules/one`
  const options: ShopOptions = {
    files: { lock: "1", "web/app.txt": "app" },
    mstackYaml: { prepare, prepare_inputs: ["lock"], checks: { quick: "cat node_modules/dep/version web/node_modules/one web/app.txt; echo spoiled > node_modules/dep/version", full: "true", timeout_minutes: 5 } }
  }
  const prepared = Effect.map(Shop, ({ project }) => readdirSync(join(project, ".mstack", "prepared")).sort())

  shopTest("is made once, and each run has a copy", options, Effect.gen(function*() {
    const shop = yield* Shop
    const first = yield* ended(shop.base)
    expect(first.row.state).toBe("passed")
    expect(yield* logOf(first.row)).toContain("1web\napp")
    const second = yield* ended(yield* shop.change("other", { "a.txt": "a" }))
    expect(yield* logOf(second.row)).toContain("1web\napp")
    expect(yield* runs).toBe(1)
    const folder = yield* (yield* Checks).prepared(Commit.make(shop.base))
    expect(yield* (yield* Files).read(join(folder!, "node_modules/dep/version"))).toBe("1")
    // Only what it made
    expect(readdirSync(folder!).sort()).toEqual(["node_modules", "web"])
    expect(readdirSync(join(folder!, "web"))).toEqual(["node_modules"])
  }))

  shopTest("goes with its links, whatever they name", {
    files: { "config.example.json": "{\"port\": 1}\n", "packages/a/x.txt": "of a\n" },
    mstackYaml: {
      prepare: "ln -s config.example.json config.json; ln -s packages/a current; mkdir -p node_modules; ln -s ../packages/a node_modules/a; ln -s ../../config.example.json packages/a/config.json; ln -s nowhere lost",
      prepare_inputs: ["config.example.json"],
      checks: { quick: "cat config.json node_modules/a/x.txt current/x.txt packages/a/config.json && readlink config.json current lost && git status --short", full: "true", timeout_minutes: 5 }
    }
  }, Effect.gen(function*() {
    const { base } = yield* Shop
    for (const again of [false, true]) {
      const { row } = yield* ended(base, { again })
      expect(yield* logOf(row)).toContain("{\"port\": 1}\nof a\nof a\n{\"port\": 1}\nconfig.example.json\npackages/a\nnowhere\n")
      expect(row.state).toBe("passed")
    }
  }))

  shopTest("is only of the change that brought its inputs, until that change is merged", options, Effect.gen(function*() {
    const shop = yield* Shop
    const store = yield* Store
    const { change, commit } = yield* submitted("newer", { lock: "2" })
    expect((yield* ended(commit)).row.state).toBe("passed")
    const [mine] = yield* prepared
    expect(mine).toMatch(/^[0-9a-f]{64}\.newer$/)
    // Another change with the same inputs makes its own
    const other = yield* submitted("other", { lock: "2", "a.txt": "a" }, { item: "WEB-002" })
    yield* ended(other.commit)
    expect(yield* runs).toBe(2)
    yield* shop.commit({ lock: "2" })
    yield* store.transaction((tx) => tx.update("change", { name: change }, { state: "merged" }))
    expect((yield* ended(yield* shop.git("rev-parse", "main"), { again: true })).row.attempt).toBe(2)
    expect(yield* runs).toBe(2)
    expect(yield* prepared).toContain(mine!.slice(0, 64))
  }))

  const token = `${"npm"}_${"Ab1".repeat(12)}`
  const settings = `test -z "$NPM_CONFIG_GLOBALCONFIG" && grep -Fxq 'registry=https://packages.example.com/' "$NPM_CONFIG_USERCONFIG" && ! grep -Fq '_authToken' "$NPM_CONFIG_USERCONFIG"`
  const privatePackages: ShopOptions = {
    ...options,
    mstackYaml: {
      ...options.mstackYaml,
      prepare: `grep -Fq ':_authToken=' "$NPM_CONFIG_USERCONFIG" && ! grep -Fq 'of-the-user' "$NPM_CONFIG_USERCONFIG" && echo "$NPM_CONFIG_GLOBALCONFIG" > with`,
      checks: { quick: settings, full: settings, timeout_minutes: 5 }
    },
    recordFiles: {
      ...recordsOf("dates", { item: "WEB-001" }),
      "infrastructure/credentials.yaml": printYaml({
        format: "2.0", rev: 1, test_keys: null, tools: [], packages: "npm-read",
        credentials: [{
          name: "npm-read", what: "publish-token", environment: "none", created_by: "owner", lives_in: "~/.mstack/keys/npm-facturas", used_by: ["prepare"], can: "Only read the packages",
          rotation: { due: "2030-01-01", how: "By hand" }, revoke: { by: "owner", how: "Its page" }, logged_in: "The one of the registry"
        }]
      })
    }
  }
  it.live("reads the private packages with a token that neither suite gets inside dsh", () => Effect.gen(function*() {
    const { base } = yield* Shop
    const files = yield* Files
    const { mstackHome, project } = yield* Place
    const { name } = yield* project
    yield* files.write(join(dirname(mstackHome), ".npmrc"), `registry=https://packages.example.com/\n//packages.example.com/:_authToken=${token}of-the-user\n`)
    // Without the file nobody can prepare, and who has to put it is told
    expect(yield* Effect.flip(check(base))).toMatchObject({ _tag: "Unavailable", needs: join(mstackHome, "keys", `npm-${name}`) })
    yield* files.write(join(mstackHome, "keys", `npm-${name}`), `//packages.example.com/:_authToken=${token}\n`, 0o600)
    for (const suite of ["quick", "full"] as const) {
      const { row } = yield* ended(base, { suite })
      expect(row.state).toBe("passed")
    }
    const made = yield* files.read(join((yield* (yield* Checks).prepared(Commit.make(base)))!, "with"))
    expect(made.trim()).toBe(join(mstackHome, "npmrc"))
  }).pipe(Effect.provide(layerShop(privatePackages).pipe(Layer.provide(layerSandbox)))) as Effect.Effect<void, unknown>)

  shopTest("that cannot be made is a failure of the checks", {
    ...options,
    mstackYaml: { ...options.mstackYaml, prepare: "echo no network; exit 7" }
  }, Effect.gen(function*() {
    const { base } = yield* Shop
    const { row, tail } = yield* ended(base)
    expect(row).toMatchObject({ state: "failed", exit_code: 7 })
    const log = yield* logOf(row)
    expect(log.split("\n")[0]).toContain("(if run): quick suite: no sandbox; prepare: no sandbox")
    expect(log).toContain("`prepare` failed, so the checks did not run:")
    expect(tail).toContain("no network")
    expect(yield* Effect.flip((yield* Checks).prepared(Commit.make(base)))).toMatchObject({ _tag: "Unavailable" })
  }))

  shopTest("is nothing in a project that has none", {}, Effect.gen(function*() {
    expect(yield* (yield* Checks).prepared(Commit.make((yield* Shop).base))).toBeUndefined()
  }))
})

describe("what several runs say together", () => {
  shopTest("a flag goes to the CTO of what it names", { lines: ["web", "api"], recordFiles: recordsOf("dates") }, Effect.gen(function*() {
    const store = yield* Store
    yield* raiseFlag(store, { facts: "one", subject: "dates", text: "Look at it" })
    // What git says may not fit in a message
    yield* raiseFlag(store, { facts: "two", subject: "checks-time", text: "Look at it\n".repeat(2000) })
    yield* raiseFlag(store, { facts: "two", subject: "checks-time", text: "Look at it" })
    expect((yield* store.rows("outbox", { kind: "flag" }, { order: ["subject"] })).map(({ address, subject }) => [subject, address])).toEqual([["checks-time", "general-cto"], ["dates", "line-cto/web"]])
  }))

  shopTest("a test that fails and then passes three times in a week is an item", {
    mstackYaml: {
      checks: {
        quick: `mark=${root}/failed-$(cat turn); if [ -e "$mark" ]; then exit 0; fi; touch "$mark"; echo "FAIL dates.test > rounds the total (12 ms)"; exit 1`,
        full: "true",
        timeout_minutes: 5
      }
    },
    files: { turn: "0" }
  }, Effect.gen(function*() {
    const shop = yield* Shop
    const items = Effect.map(recordFiles, ({ files }) => [...files.keys()].filter((path) => path.startsWith("backlog/")))
    for (const turn of ["1", "2"]) {
      expect((yield* ended(yield* shop.change(`t${turn}`, { turn }))).row).toMatchObject({ state: "passed", attempt: 2 })
    }
    expect(yield* items).toEqual([])
    yield* ended(yield* shop.change("t3", { turn: "3" }))
    expect(yield* items).toEqual(["backlog/WEB-001.md"])
    const { files } = yield* recordFiles
    expect(files.get("backlog/WEB-001.md")).toContain("state: proposed")
    expect(files.get("backlog/WEB-001.md")).toContain("rounds the total")
    yield* ended(yield* shop.change("t4", { turn: "4" }))
    expect(yield* items).toHaveLength(1)
  }))

  shopTest("one that was cut between the failure and the pass does not hide it", {
    mstackYaml: { checks: { quick: `mark=${root}/failed; if [ -e "$mark" ]; then exit 0; fi; touch "$mark"; echo "FAIL dates.test > rounds the total"; exit 1`, full: "true", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const { base, root: world } = yield* Shop
    const log = join(world, "before.log")
    yield* (yield* Files).write(log, "FAIL dates.test > rounds the total\n")
    const time = at(new Date(Date.now() - 3_600_000).toISOString())
    yield* (yield* Store).transaction((tx) =>
      Effect.gen(function*() {
        for (const key of ["a", "b"]) {
          for (const [number, state] of (["failed", "interrupted", "passed"] as const).entries()) {
            yield* tx.insert("check_result", { tree_key: key.repeat(64) as CheckResultRow["tree_key"], suite: "quick", attempt: number + 1 as CheckResultRow["attempt"], asked_by: Address.make("general-cto"), state, exit_code: null, log_path: Text.make(log), seconds: null, started_at: time, ended_at: time })
          }
        }
      })
    )
    yield* ended(base)
    expect([...(yield* recordFiles).files.keys()].filter((path) => path.startsWith("backlog/"))).toEqual(["backlog/WEB-001.md"])
  }))

  it.effect("a project with no quick checks is told once, also after its flag was settled, and goes on", () =>
    Effect.gen(function*() {
      const { base } = yield* Shop
      const store = yield* Store
      expect((yield* ended(base, { suite: "full" })).row.state).toBe("passed")
      const [flag, ...more] = yield* store.rows("flag")
      expect(more).toEqual([])
      expect(flag).toMatchObject({ subject: "quick-checks", state: "open" })
      yield* store.transaction((tx) => tx.update("flag", { id: flag!.id }, { state: "settled", settled_by: Address.make("general-cto") }))
      yield* TestClock.adjust("30 days")
      expect((yield* ended(base, { suite: "full", again: true })).row.state).toBe("passed")
      expect(yield* store.rows("flag")).toHaveLength(1)
      expect((yield* store.rows("outbox", { kind: "flag" })).map(({ address }) => address)).toEqual(["general-cto"])
    }).pipe(Effect.provide(layerShop({ noQuick: true }))) as Effect.Effect<void, unknown>)
})
