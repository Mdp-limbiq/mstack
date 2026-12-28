import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber } from "effect"
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { Files, Processes } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { owner } from "../tree/fixtures/call.ts"
import { Shop } from "../tree/fixtures/shop.ts"
import type { ShopOptions } from "../tree/fixtures/shop.ts"
import { layerOffice, left, nothingIsLeft, openChange, openReview, refusedAs, serveAs, slots, supervise, until, writer } from "./fixtures/office.ts"
import { ask, servePage } from "./fixtures/page.ts"
import { ownFolder } from "./sides.ts"

const officeTest = (name: string, options: ShopOptions, test: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.scoped, Effect.provide(layerOffice(options)))) as Effect.Effect<void, unknown>)

describe("the product of a change", () => {
  officeTest("gives its two sides at once to the reviewer, each with its answer and its port", {}, Effect.gen(function*() {
    yield* supervise
    const { change, commit } = yield* openChange("dates")
    const { caller, folder } = yield* openReview(change, commit)
    const [base, branch] = yield* Effect.all([serveAs(caller, { change, side: "base" }), serveAs(caller, { change })], { concurrency: 2 })
    expect(base).toMatchObject({ change, side: "base", commit: (yield* Shop).base, unsaved: false })
    expect(branch).toMatchObject({ change, side: "branch", commit, unsaved: false })
    expect(yield* Effect.promise(() => Promise.all([ask(base.url, "/page"), ask(branch.url, "/page")]))).toEqual(["the base", "dates"])
    const ports = [base, branch].map(({ url }) => Number(new URL(url!).port))
    expect(ports.every((port) => port % 10 === 0)).toBe(true)
    expect(new Set(ports).size).toBe(2)
    expect((yield* slots).map(({ port_base }) => port_base).toSorted()).toEqual(ports.toSorted())

    // Its log is beside the clone and only of this user, and it writes in its clone, in its folder and nowhere else
    expect(branch.log.startsWith(folder)).toBe(false)
    expect(statSync(branch.log).mode & 0o777).toBe(0o600)
    expect(yield* (yield* Files).read(branch.log)).toContain("the page starts")
    const env = JSON.parse(yield* Effect.promise(() => ask(branch.url, "/env"))) as Record<string, string>
    const write = (path: string) => Effect.promise(() => ask(branch.url, `/write?to=${encodeURIComponent(path)}`))
    expect(yield* write("in-the-clone.txt")).toBe("written")
    expect(yield* write(join(env["TMPDIR"]!, "a.txt"))).toBe("written")
    expect(yield* write(join(env["HOME"]!, "a.txt"))).toBe("written")
    expect(yield* write(join(folder, "base", "a.txt"))).toBe("EPERM")
    expect(yield* write(join((yield* Shop).project, "a.txt"))).toBe("EPERM")
    expect(yield* write(branch.log)).toBe("EPERM")
  }))

  officeTest("has a clean environment, with nothing of who started mstack", {}, Effect.gen(function*() {
    yield* Effect.acquireRelease(
      Effect.sync(() => void (process.env["PLANTED"] = "a key")),
      () => Effect.sync(() => void delete process.env["PLANTED"])
    )
    yield* supervise
    yield* openChange("dates")
    const { url } = yield* serveAs(writer("dates"), { change: "dates" })
    const env = JSON.parse(yield* Effect.promise(() => ask(url, "/env"))) as Record<string, string>
    const { home } = yield* Shop
    // The last three are of the shell and of the system, that write them in each program
    const known = ["PATH", "NPM_CONFIG_USERCONFIG", "LANG", "TZ", "HOME", "TMPDIR", "GIT_CONFIG_NOSYSTEM", "MSTACK_SESSION", "MSTACK_PORT_BASE", "MSTACK_CHANGE", "PWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"]
    expect(Object.keys(env).filter((name) => !known.includes(name))).toEqual([])
    expect(env).toMatchObject({ MSTACK_CHANGE: "dates", MSTACK_PORT_BASE: new URL(url!).port })
    expect(env["HOME"]).not.toBe(home)
  }))

  officeTest("asked for twice it is the same one, and it says what has no commit", {}, Effect.gen(function*() {
    yield* supervise
    const { commit, folder } = yield* openChange("dates")
    yield* (yield* Files).write(join(folder, "page.txt"), "half done")
    const [first, second] = yield* Effect.all([serveAs(writer("dates"), { change: "dates" }), serveAs(owner, { change: "dates" })], { concurrency: 2 })
    expect(first).toMatchObject({ side: "change", commit, unsaved: true })
    expect(second).toEqual(first)
    expect(yield* serveAs(owner, { change: "dates" })).toEqual(first)
    expect(yield* slots).toHaveLength(1)
  }))

  officeTest("with `--stop` it ends with all that it started, and asked for again it has the same ports", {
    mstackYaml: { serve: { ...servePage, command: "sleep 1000 & exec node server.mjs" } }
  }, Effect.gen(function*() {
    yield* supervise
    yield* openChange("dates")
    const first = yield* serveAs(writer("dates"), { change: "dates" })
    const { pid } = yield* until("dates", "change", ({ state }) => state === "ready")
    expect(yield* serveAs(writer("dates"), { change: "dates", stop: true })).toEqual({ ...first, url: null })
    expect(yield* (yield* Processes).identify(pid!)).toBeUndefined()
    yield* nothingIsLeft
    const store = yield* Store
    expect(yield* store.row("process", { purpose: "serve" })).toMatchObject({ state: "ended" })
    expect((yield* store.row("event", { kind: "serve.ended" }))?.data).toMatchObject({ change: "dates", side: "change", seconds: expect.any(Number), peak_mib: expect.any(Number) })
    // Ending it once more says the same
    expect(yield* serveAs(writer("dates"), { change: "dates", stop: true })).toEqual({ ...first, url: null })
    // Asked for while it ends, it waits for the end
    expect((yield* serveAs(writer("dates"), { change: "dates" })).url).toBe(first.url)
    const [, again] = yield* Effect.all([
      serveAs(writer("dates"), { change: "dates", stop: true }),
      Effect.andThen(until("dates", "change", ({ state }) => state === "stopping"), serveAs(writer("dates"), { change: "dates" }))
    ], { concurrency: 2 })
    expect(again.url).toBe(first.url)
    expect(yield* Effect.promise(() => ask(again.url, "/page"))).toBe("dates")
  }))

  officeTest("with `--stop` before it starts it says the commit that is there", {}, Effect.gen(function*() {
    const { change, commit, folder } = yield* openChange("dates")
    yield* (yield* Files).write(join(folder, "page.txt"), "half done")
    const stopAsked = (before = "") =>
      Effect.andThen(until("dates", "change", ({ asked_at }) => asked_at !== before), serveAs(writer("dates"), { change, stop: true }))
    // The supervisor comes after both, so nobody looked at the folder when the end is asked for
    const asked = yield* Effect.forkChild(Effect.flip(serveAs(writer("dates"), { change })))
    const first = yield* Effect.forkChild(stopAsked())
    yield* until("dates", "change", ({ state }) => state === "stopping")
    yield* supervise
    expect(yield* Fiber.join(first)).toMatchObject({ change, commit, unsaved: true, url: null })
    expect(yield* Fiber.join(asked)).toMatchObject({ rule: "did-not-answer", says: expect.stringContaining("writer/dates asked for it") })
    // And with one that has just begun
    for (const _ of [1, 2, 3]) {
      const { asked_at } = yield* until("dates", "change", () => true)
      const again = yield* Effect.forkChild(Effect.exit(serveAs(writer("dates"), { change })))
      expect(yield* stopAsked(asked_at)).toMatchObject({ change, commit, unsaved: true, url: null })
      yield* Fiber.join(again)
    }
    yield* nothingIsLeft
    // One that has no log in its row leaves no folder either, that nobody would know of
    const { log_path } = (yield* (yield* Store).row("serve", { change }))!
    expect(existsSync(ownFolder((yield* Shop).project, { change, side: "change" }).root)).toBe(log_path !== null)
  }))

  officeTest("with `--stop` and no folder it is refused, and not told that it was used wrongly", {}, Effect.gen(function*() {
    const { change, folder } = yield* openChange("dates")
    const asked = yield* Effect.forkChild(Effect.exit(serveAs(writer("dates"), { change })))
    yield* until("dates", "change", ({ state }) => state === "wanted")
    yield* (yield* Files).remove(folder)
    yield* supervise
    yield* Fiber.join(asked)
    expect(yield* refusedAs(writer("dates"), { change, stop: true })).toBe("no-clone")
  }))

  officeTest("one that never answers ends with the end of its log, and nothing of it is left", {
    mstackYaml: { serve: { command: "echo it thinks; exec sleep 1000", ready: { path: "/" }, timeout_seconds: 1 } }
  }, Effect.gen(function*() {
    yield* supervise
    yield* openChange("dates")
    const error = yield* Effect.flip(serveAs(writer("dates"), { change: "dates" }))
    expect(error).toMatchObject({ _tag: "Refused", rule: "did-not-answer", says: expect.stringMatching(/did not answer in 1 seconds[^]*it thinks[^]*The whole log: /) })
    // It did run: its row has its pid
    expect(yield* (yield* Store).rows("process", { purpose: "serve", pid: { not: null } })).toHaveLength(1)
    yield* nothingIsLeft
  }))

  officeTest("one that ends before it answers says with what, and its log", {
    mstackYaml: { serve: { command: "echo no such file; exit 3", ready: { command: "false" } } }
  }, Effect.gen(function*() {
    yield* supervise
    yield* openChange("dates")
    const error = yield* Effect.flip(serveAs(writer("dates"), { change: "dates" }))
    expect(error).toMatchObject({ rule: "did-not-answer", says: expect.stringMatching(/ended with 3 before[^]*no such file/) })
    yield* nothingIsLeft
  }))

  officeTest("a command may say that it is ready, and only when it exits 0", {
    mstackYaml: { serve: { command: "exec sleep 1000", ready: { command: "test -e up || { touch up; exit 1; }" } } }
  }, Effect.gen(function*() {
    yield* supervise
    const { folder } = yield* openChange("dates")
    yield* serveAs(writer("dates"), { change: "dates" })
    expect(existsSync(join(folder, "up"))).toBe(true)
    expect(yield* left).toEqual(["sleep 1000"])
  }))

  officeTest("one that does not end when it is asked to is killed", {
    mstackYaml: { serve: { command: "trap '' TERM; echo here; while true; do sleep 1; done", ready: { command: "true" } } }
  }, Effect.gen(function*() {
    yield* supervise
    yield* openChange("dates")
    yield* serveAs(writer("dates"), { change: "dates" })
    expect(yield* left).toContainEqual(expect.stringContaining("trap '' TERM"))
    yield* serveAs(writer("dates"), { change: "dates", stop: true })
    yield* nothingIsLeft
  }))
})

describe("it is refused", () => {
  officeTest("to who does not work on that change, or asks for a side that is not theirs", { lines: ["web", "api"] }, Effect.gen(function*() {
    const { change, commit } = yield* openChange("dates")
    yield* openChange("prices")
    const { caller } = yield* openReview(change, commit)
    expect(yield* refusedAs(writer("prices"), { change: "dates" })).toBe("not-your-change")
    expect(yield* refusedAs(caller, { change: "prices" })).toBe("not-your-change")
    const lineCto = { _tag: "Role", role: "line-cto", address: "line-cto/api", session: "s-1" } as const
    expect(yield* refusedAs(lineCto, { change: "dates" })).toBe("not-your-change")
    expect(yield* refusedAs(writer("dates"), { change: "dates", side: "base" })).toBe("side-not-yours")
    expect(yield* refusedAs(owner, { change: "dates", side: "base" })).toBe("side-not-yours")
  }))

  officeTest("when there is no such change, it ended, or it has no clone", {}, Effect.gen(function*() {
    const { change, folder } = yield* openChange("dates")
    expect(yield* refusedAs(owner, { change: "nothing" })).toBe("no-such-change")
    yield* (yield* Files).remove(folder)
    expect(yield* refusedAs(owner, { change })).toBe("no-clone")
    yield* (yield* Store).transaction((tx) => tx.update("change", { name: change }, { state: "merged", ended_at: tx.at }))
    expect(yield* refusedAs(owner, { change })).toBe("change-ended")
  }))

  officeTest("when the `mstack.yaml` of that folder has no `serve`, or is a link", {}, Effect.gen(function*() {
    const files = yield* Files
    const { folder } = yield* openChange("dates")
    const path = join(folder, "mstack.yaml")
    const text = yield* files.read(path)
    yield* files.write(path, text.slice(0, text.indexOf("serve:")) + text.slice(text.indexOf("product:")))
    expect(yield* refusedAs(owner, { change: "dates" })).toBe("no-serve")
    yield* files.remove(path)
    yield* (yield* Processes).run("ln", ["-s", join((yield* Shop).project, "mstack.yaml"), path])
    expect(yield* Effect.flip(serveAs(owner, { change: "dates" }))).toMatchObject({ _tag: "Unavailable", says: expect.stringContaining("a link") })
  }))

  officeTest("when its clone is a link, because the sandbox would open where it leads", {}, Effect.gen(function*() {
    yield* supervise
    const { change, commit } = yield* openChange("dates")
    const { caller, folder } = yield* openReview(change, commit)
    const files = yield* Files
    yield* files.rename(join(folder, "branch"), join(folder, "other"))
    yield* (yield* Processes).run("ln", ["-s", (yield* Shop).project, join(folder, "branch")])
    expect(yield* Effect.flip(serveAs(caller, { change }))).toMatchObject({ rule: "did-not-answer", says: expect.stringContaining("it is a link, and not a clone") })
    yield* nothingIsLeft
  }))

  officeTest("when nobody is there to start it", {}, Effect.gen(function*() {
    yield* openChange("dates")
    expect(yield* Effect.flip(serveAs(owner, { change: "dates" }))).toMatchObject({ _tag: "Unavailable", needs: "the supervisor" })
  }))
})
