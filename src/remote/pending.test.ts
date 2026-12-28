import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber } from "effect"
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { Uuid } from "../core/schema/ids.ts"
import { chat, makeTwo } from "./fixtures/two.ts"
import type { Two } from "./fixtures/two.ts"

// What happens to a command that cannot get to the server, or whose answer does not come back.

const kept = (two: Two) => Effect.map(two.machine.rows("pending", {}, { order: ["at"] }), (rows) => rows.map(({ program }) => program))
const files = (two: Two, project = "facturas") => {
  const folder = join(two.mstackHome, "remote", project, "kept")
  return existsSync(folder) ? readdirSync(folder) : []
}
/** What was kept of a command besides its row and its input. */
const besideOf = (two: Two, id: string) =>
  join(two.mstackHome, "remote", "facturas", "kept", files(two).find((name) => name.startsWith(id) && name.endsWith(".json"))!)

describe("with no connection", () => {
  it.live("a command that writes is kept, says so, and goes later in its order with the same id", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      const ids = [randomUUID(), randomUUID(), randomUUID()]
      const first = yield* two.writes("answer", ["d-1", "--option", "B"], { requestId: ids[0]!, input: Buffer.from("Dale, $1500\n"), caller: chat })
      assert.strictEqual(first.code, 0)
      assert.match(first.out, /^kept, not sent yet: there is no connection with casa since \d\d:\d\d\./)
      assert.deepStrictEqual(JSON.parse((yield* two.writes("send", ["general-cto", "--json"], { requestId: ids[1]! })).out).kept, true)
      yield* two.writes("priority", ["w/a", "1"], { requestId: ids[2]! })
      assert.deepStrictEqual(yield* kept(two), ["answer", "send", "priority"])
      assert.include((yield* Effect.flip(two.remote.sendPending(two.project))).message, "there is no connection with it")
      assert.include((yield* Effect.flip(two.run("inbox"))).message, "there is no connection with it")

      yield* Effect.promise(two.link.mend)
      assert.deepStrictEqual(yield* two.remote.sendPending(two.project), [])
      assert.deepStrictEqual(two.arrived().map(({ id }) => id), ids)
      const [its] = two.arrived()
      assert.deepStrictEqual([its!.args.slice(4), Buffer.from(its!.input, "base64").toString(), its!.caller], [["d-1", "--option", "B"], "Dale, $1500\n", "controller:claude:chat-1"])
      assert.deepStrictEqual([yield* kept(two), files(two)], [[], []])
      assert.deepStrictEqual(yield* two.remote.sendPending(two.project), [])
      assert.strictEqual(two.arrived().length, 3)
    }).pipe(Effect.scoped))

  it.live("one that is given when it is back goes after the ones that were kept", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      yield* two.writes("answer")
      yield* Effect.promise(two.link.mend)
      assert.strictEqual((yield* two.writes("send")).out, "")
      assert.deepStrictEqual(two.done(), ["answer", "send"])
    }).pipe(Effect.scoped))

  it.live("one that cannot be done now holds the ones that come after it", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      yield* two.writes("answer")
      yield* Effect.promise(two.link.mend)
      two.answers({ answer: { code: 3, err: "the store is busy\n" } })
      const { code, err, out } = yield* two.writes("send")
      assert.strictEqual(code, 0)
      assert.include(out, "kept, not sent yet: one that was kept before goes first")
      assert.include(err, "the store is busy")
      assert.deepStrictEqual([yield* kept(two), two.done()], [["answer", "send"], []])
      two.answers({ answer: {} })
      yield* two.remote.sendPending(two.project)
      assert.deepStrictEqual(two.done(), ["answer", "send"])
    }).pipe(Effect.scoped))

  it.live("one that never can be done is told, and does not hold the others for ever", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      const id = randomUUID()
      yield* two.writes("answer", [], { requestId: id })
      yield* two.writes("send")
      yield* Effect.promise(two.link.mend)
      two.answers({ answer: { code: 3, err: "the disk is full\n" } })
      yield* Effect.flip(two.remote.sendPending(two.project))
      // More than an hour ago
      const old = () => writeFileSync(besideOf(two, id), JSON.stringify({ caller: "service", failing_since: new Date(Date.now() - 3_700_000).toISOString() }))
      old()
      // The time that it is cut does not count
      yield* Effect.promise(two.link.close)
      yield* Effect.flip(two.remote.sendPending(two.project))
      yield* Effect.promise(two.link.mend)
      assert.include((yield* Effect.flip(two.remote.sendPending(two.project))).message, "the disk is full")
      old()
      assert.deepStrictEqual(yield* two.remote.sendPending(two.project), [{ requestId: id, program: "answer", says: "the disk is full" }])
      assert.deepStrictEqual(two.done(), ["send"])
    }).pipe(Effect.scoped))

  it.live("one that the server refuses is given with what it said, and its row stays until it is told", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      const [refused, bad] = [randomUUID(), randomUUID()]
      yield* two.writes("answer", [], { requestId: refused })
      yield* two.writes("draft", [], { requestId: bad })
      yield* two.writes("send")
      yield* Effect.promise(two.link.mend)
      two.answers({ answer: { code: 1, err: "mstack answer: refused: already-answered\n" }, draft: { code: 2, err: "no such option\n" } })
      assert.deepStrictEqual(yield* two.remote.sendPending(two.project), [
        { requestId: refused, program: "answer", says: "mstack answer: refused: already-answered" },
        { requestId: bad, program: "draft", says: "no such option" }
      ])
      assert.deepStrictEqual([yield* kept(two), two.done()], [["answer", "draft"], ["send"]])
    }).pipe(Effect.scoped))

  it.live("what was kept and is broken is told, and the rest goes", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      const id = randomUUID()
      yield* two.writes("answer", [], { requestId: id })
      yield* two.writes("send")
      yield* Effect.promise(two.link.mend)
      rmSync(besideOf(two, id))
      const other = randomUUID()
      yield* Effect.promise(two.link.close)
      yield* two.writes("answer", [], { requestId: other, input: Buffer.from("Dale") })
      yield* Effect.promise(two.link.mend)
      rmSync(besideOf(two, other).replace(/json$/, "input"))
      const told = yield* two.remote.sendPending(two.project)
      assert.deepStrictEqual(told.map(({ requestId }) => requestId), [id, other])
      for (const { says } of told) assert.include(says, "cannot be read")
      assert.deepStrictEqual(two.done(), ["send"])
    }).pipe(Effect.scoped))

  it.live("what a program left that was killed before its row is taken out after a day, and nothing else", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      yield* two.writes("answer")
      const mine = files(two)
      const folder = join(two.mstackHome, "remote", "facturas", "kept")
      const old = new Date(Date.now() - 2 * 86_400_000)
      for (const name of ["old.input", "old.json", ".half"]) {
        writeFileSync(join(folder, name), "")
        utimesSync(join(folder, name), old, old)
      }
      writeFileSync(join(folder, "new.input"), "")
      for (const name of mine) utimesSync(join(folder, name), old, old)
      yield* Effect.promise(two.link.mend)
      two.answers({ answer: { code: 1, err: "refused: already-answered\n" } })
      yield* two.remote.sendPending(two.project)
      assert.deepStrictEqual(files(two).sort(), [...mine, "new.input"].sort())
    }).pipe(Effect.scoped))

  it.live("same-request-id: the same command given again is one, and another one with its id is refused", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      const requestId = randomUUID()
      const once = () => two.writes("answer", ["d-1"], { requestId, input: Buffer.from("Dale") })
      yield* once()
      assert.include((yield* once()).out, "kept, not sent yet")
      const { code, err } = yield* two.writes("answer", ["d-2"], { requestId, input: Buffer.from("Dale") })
      assert.strictEqual(code, 1)
      assert.include(err, "refused: same-request-id")
      assert.strictEqual((yield* two.writes("answer", ["d-1"], { requestId, input: Buffer.from("No") })).code, 1)
      assert.deepStrictEqual(yield* kept(two), ["answer"])
      yield* Effect.promise(two.link.mend)
      assert.strictEqual((yield* once()).code, 0)
      assert.deepStrictEqual([yield* kept(two), two.done()], [[], ["answer"]])
    }).pipe(Effect.scoped))

  it.live("a project that nobody follows keeps nothing, and says why", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      const project = { ...two.project, name: "/srv/other" }
      assert.include((yield* Effect.flip(two.writes("answer", [], { project }))).message, "It was not kept")
      assert.deepStrictEqual(yield* kept(two), [])
    }).pipe(Effect.scoped))
})

describe("an answer that is lost halfway", () => {
  it.live("the test ends the program that stayed there", () =>
    Effect.gen(function*() {
      const two = yield* Effect.scoped(Effect.gen(function*() {
        const two = yield* makeTwo
        two.answers({ answer: { hangs: true } })
        yield* Effect.forkChild(two.writes("answer"))
        while (two.hanging().length === 0) yield* Effect.sleep("20 millis")
        return { pids: two.hanging() }
      }))
      for (const pid of two.pids) assert.throws(() => process.kill(pid, 0))
    }))

  it.live("a command that was done there is not done again", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      two.answers({ answer: { hangs: true, out: "half" } })
      const requestId = randomUUID()
      const running = yield* Effect.forkChild(two.writes("answer", [], { requestId }))
      while (two.done().length === 0) yield* Effect.sleep("20 millis")
      two.answers({ answer: { out: "whole\n" } })
      yield* Effect.promise(two.link.close)
      const { code, out } = yield* Fiber.join(running)
      assert.strictEqual(code, 0)
      assert.include(out, "kept, not sent yet")
      assert.notInclude(out, "half")
      yield* Effect.promise(two.link.mend)
      assert.deepStrictEqual(yield* two.remote.sendPending(two.project), [])
      assert.deepStrictEqual([two.done(), two.arrived().map(({ id }) => id)], [["answer"], [requestId, requestId]])
      assert.strictEqual(yield* two.machine.row("pending", { request_id: Uuid.make(requestId) }), undefined)
    }).pipe(Effect.scoped))
})

describe("one id that is given for two commands", () => {
  const says = (all: ReadonlyArray<{ readonly out: string; readonly err: string }>) =>
    all.map(({ err, out }) => out.startsWith("kept, not sent yet") ? "kept" : err.includes("refused: same-request-id") ? "refused" : `${out}${err}`)

  it.live("in another project it is refused, and never said to be kept", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      const [requestId, input] = [randomUUID(), Buffer.from("hola")]
      const first = yield* two.writes("send", ["general-cto"], { requestId, input })
      const other = yield* two.writes("send", ["general-cto"], { requestId, input, project: two.other })
      assert.deepStrictEqual([says([first, other]), other.code], [["kept", "refused"], 1])
      assert.deepStrictEqual((yield* two.machine.rows("pending")).map(({ project }) => project as string), ["facturas"])
      assert.deepStrictEqual(files(two, "agenda"), [])
      // Another id, and it is kept for its project
      assert.deepStrictEqual(says([yield* two.writes("send", ["general-cto"], { input, project: two.other })]), ["kept"])
      yield* Effect.promise(two.link.mend)
      yield* two.remote.sendPending(two.project)
      yield* two.remote.sendPending(two.other)
      assert.deepStrictEqual(two.arrived().map(({ args }) => args[1]), [two.project.path, two.other.path])
    }).pipe(Effect.scoped))

  it.live("of several at once, one is kept with what is its own, and the others are refused", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      const requestId = randomUUID()
      const names = ["one", "two", "three", "four"]
      const all = yield* Effect.forEach(
        names,
        (name) => two.writes("send", [name], { requestId, input: Buffer.from(name), project: name === "four" ? two.other : two.project }),
        { concurrency: "unbounded" }
      )
      const told = says(all)
      assert.deepStrictEqual([...told].sort(), ["kept", "refused", "refused", "refused"])
      const name = names[told.indexOf("kept")]!
      yield* Effect.promise(two.link.mend)
      yield* two.remote.sendPending(two.project)
      yield* two.remote.sendPending(two.other)
      assert.deepStrictEqual(two.arrived().map(({ args, input }) => [args[4], Buffer.from(input, "base64").toString()]), [[name, name]])
      assert.deepStrictEqual([files(two), files(two, "agenda")], [[], []])
    }).pipe(Effect.scoped))

  it.live("the same command given several times at once is one", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      const requestId = randomUUID()
      const once = two.writes("send", ["one"], { requestId, input: Buffer.from("one") })
      assert.deepStrictEqual(says(yield* Effect.all([once, once, once], { concurrency: 3 })), ["kept", "kept", "kept"])
      assert.deepStrictEqual(yield* kept(two), ["send"])
      yield* Effect.promise(two.link.mend)
      yield* two.remote.sendPending(two.project)
      assert.deepStrictEqual([two.arrived().length, files(two)], [1, []])
    }).pipe(Effect.scoped))
})

describe("a program that is killed there, with a connection that works", () => {
  for (const dies of ["mstack", "shell"] as const) {
    it.live(`${dies}: it is said so, and it is not kept as if there were no connection`, () =>
      Effect.gen(function*() {
        const two = yield* makeTwo
        two.answers({ answer: { dies } })
        const requestId = randomUUID()
        const { message } = yield* Effect.flip(two.writes("answer", [], { requestId }))
        assert.notInclude(message, "no connection")
        assert.include(message, "It is not known whether it was done")
        assert.include(message, `--request-id ${requestId}`)
        assert.deepStrictEqual(yield* kept(two), [])
        two.answers({ inbox: { dies }, status: { dies } })
        for (const program of ["inbox", "status"]) assert.notInclude((yield* Effect.flip(two.run(program))).message, "no connection")
        assert.isFalse(existsSync(join(two.mstackHome, "remote", "facturas", "without-connection.json")))
      }).pipe(Effect.scoped))

    it.live(`${dies}: one that was kept counts for the hour, and is told after it`, () =>
      Effect.gen(function*() {
        const two = yield* makeTwo
        yield* Effect.promise(two.link.close)
        const id = randomUUID()
        yield* two.writes("answer", [], { requestId: id })
        yield* Effect.promise(two.link.mend)
        two.answers({ answer: { dies } })
        assert.notInclude((yield* Effect.flip(two.remote.sendPending(two.project))).message, "no connection")
        const { out } = yield* two.writes("send")
        assert.include(out, "kept, not sent yet: one that was kept before goes first")
        const beside = besideOf(two, id)
        const its = JSON.parse(readFileSync(beside, "utf8")) as { readonly failing_since: string | null }
        assert.isString(its.failing_since)
        // Giving it again does not make it new
        yield* two.writes("answer", [], { requestId: id })
        assert.strictEqual((JSON.parse(readFileSync(beside, "utf8")) as typeof its).failing_since, its.failing_since)
        writeFileSync(beside, JSON.stringify({ ...its, failing_since: new Date(Date.now() - 3_700_000).toISOString() }))
        const [told] = yield* two.remote.sendPending(two.project)
        assert.strictEqual(told!.requestId, id)
        assert.include(told!.says, "It is not known whether it was done")
        assert.deepStrictEqual(two.done(), ["send"])
      }).pipe(Effect.scoped))
  }
})

describe("several programs that send at once", () => {
  it.live("each command goes once, and in its order", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* Effect.promise(two.link.close)
      const ids = Array.from({ length: 8 }, () => randomUUID())
      for (const requestId of ids) yield* two.writes("send", [], { requestId })
      yield* Effect.promise(two.link.mend)
      const last = randomUUID()
      const send = two.remote.sendPending(two.project)
      yield* Effect.all([send, send, two.writes("answer", [], { requestId: last })], { concurrency: 3 })
      assert.deepStrictEqual(two.arrived().map(({ id }) => id), [...ids, last])
    }).pipe(Effect.scoped))
})
