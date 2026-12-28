import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { vi } from "vitest"
import { ProjectName } from "../core/schema/ids.ts"
import { chat, makeTwo } from "./fixtures/two.ts"
import type { Two } from "./fixtures/two.ts"

// What this computer does with what a program answered on the server.

const line = (value: object) => `${JSON.stringify(value)}\n`
const working = { about: "change", subject: "importar", state: "writing", text: "importar  writing" }
const waiting = { about: "item", subject: "i-1", state: "waits", text: "i-1  waits for importar" }
const lastStatus = (two: Two) => join(two.mstackHome, "remote", "facturas", "last-status.json")
const printed = (two: Two) => {
  const file = join(two.mstackHome, "chats", "claude-chat-1.json")
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { printed: ReadonlyArray<string> }).printed : []
}

describe("mstack status", () => {
  it.live("says what there is there, and with no connection the last that it said, marked as old", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      vi.stubEnv("TZ", "UTC")
      two.answers({ status: { out: line(working) + line(waiting) } })
      assert.deepStrictEqual(yield* two.run("status"), { code: 0, out: "importar  writing\ni-1  waits for importar\n", err: "" })
      assert.deepStrictEqual(yield* two.run("status", ["--json"]), { code: 0, out: line(working) + line(waiting), err: "" })

      yield* Effect.promise(two.link.close)
      yield* two.writes("answer")
      const without = yield* two.run("status")
      assert.strictEqual(without.code, 0)
      assert.match(without.out, /^without connection since \d\d:\d\d\n1 command is kept, not sent yet\nOLD, as it was at \d\d:\d\d:\nimportar  writing\ni-1  waits for importar\n$/)
      assert.notInclude((yield* two.run("status", ["i-1"])).out, "writing")
      assert.strictEqual((yield* two.run("status", ["nothing"])).code, 3)
      const [first, ...rest] = (yield* two.run("status", ["--json"])).out.trim().split("\n").map((one) => JSON.parse(one) as Record<string, unknown>)
      assert.strictEqual(first!["kept"], 1)
      assert.isString(first!["without_connection_since"])
      assert.deepStrictEqual(rest.map((one) => one["subject"]), ["importar", "i-1"])
      // The page of the owner does not take it for what is now
      assert.include((yield* Effect.flip(two.run("status", ["--json"], { caller: { _tag: "Service" } }))).message, "there is no connection")

      yield* Effect.promise(two.link.mend)
      assert.strictEqual((yield* two.run("status")).out, "importar  writing\ni-1  waits for importar\n")
      assert.strictEqual(existsSync(join(two.mstackHome, "remote", "facturas", "without-connection.json")), false)
    }).pipe(Effect.scoped))

  it.live("the hour of the first program that found it out stays, and another day has its date", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      vi.stubEnv("TZ", "UTC")
      yield* Effect.promise(two.link.close)
      assert.include((yield* two.run("status")).out, "No state was known before that.")
      const file = join(two.mstackHome, "remote", "facturas", "without-connection.json")
      writeFileSync(file, JSON.stringify({ since: "2026-12-20T14:02:00.000Z" }))
      assert.match((yield* two.run("status")).out, /^without connection since .*20.*14:02\n/)
    }).pipe(Effect.scoped))

  it.live("one name is not the state of everything, and what the server refuses is said", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      two.answers({ status: { out: line(working) } })
      yield* two.run("status", ["importar"])
      assert.isFalse(existsSync(lastStatus(two)))
      two.answers({ status: { code: 1, err: "refused: no-such-name\n" } })
      assert.deepStrictEqual(yield* two.run("status", ["x"]), { code: 1, out: "", err: "refused: no-such-name\n" })
      two.answers({ status: { out: "{\"what\":1}\n" } })
      assert.include((yield* Effect.flip(two.run("status"))).message, "does not know")
    }).pipe(Effect.scoped))
})

describe("what the registered chat has read", () => {
  const id = "2026-12-23-exportar"
  const hash = "0123456789abcdef"

  it.live("the draft that it wrote there is not printed again by the hooks of here", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      const draft = { id, hash, text: "Exportar a CSV", limit: null, product: null }
      two.answers({ request: { out: line(draft) } })
      const { code, err, out } = yield* two.writes("request", ["draft"], { caller: chat, input: Buffer.from("Exportar") })
      assert.deepStrictEqual({ code, err }, { code: 0, err: "" })
      assert.include(out, "Exportar a CSV")
      assert.deepStrictEqual(printed(two), [`facturas request/${id}@${hash}`])
    }).pipe(Effect.scoped))

  it.live("what it says that it told, also when that is kept", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* two.writes("inbox", ["--shown", `decision/${id}@${hash}`], { caller: chat })
      yield* Effect.promise(two.link.close)
      yield* two.writes("inbox", [`--shown=notice/${id}@${hash}`], { caller: chat })
      assert.deepStrictEqual(printed(two), [`facturas decision/${id}@${hash}`, `facturas notice/${id}@${hash}`])
    }).pipe(Effect.scoped))
})

describe("the product of a change that runs there", () => {
  const served = (url: string | null) => line({ change: "importar", side: "change", url, commit: "a".repeat(40), log: "/srv/log", unsaved: false })
  const product = Effect.acquireRelease(
    Effect.promise(() => new Promise<ReturnType<typeof createServer>>((done) => {
      const its = createServer((_, answer) => void answer.setHeader("connection", "close").end("the product")).listen(0, "127.0.0.1", () => done(its))
    })),
    (its) => Effect.promise(() => new Promise<void>((done) => void its.close(() => done())))
  )
  const portOf = (its: ReturnType<typeof createServer>) => (its.address() as AddressInfo).port
  const asks = (url: string) => Effect.promise(() => fetch(url, { headers: { connection: "close" } }).then((one) => one.text(), () => "nobody"))
  const urlIn = (text: string) => /http:\/\/127\.0\.0\.1:\d+/.exec(text)![0]
  const rows = (two: Two) => two.machine.rows("forward", { project: ProjectName.make("facturas") })

  it.live("opens here with an address of here, goes with the connection and comes back with it, and ends with what serves it", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      const its = yield* product
      const there = portOf(its)
      two.answers({ serve: { out: served(`http://127.0.0.1:${there}`) } })
      const { code, out } = yield* two.writes("serve", ["importar"])
      assert.strictEqual(code, 0)
      const url = urlIn(out)
      // The server of the test is this computer, where that number is taken
      assert.notInclude(url, String(there))
      assert.strictEqual(yield* asks(url), "the product")
      assert.include((yield* two.writes("serve", ["importar", "--json"])).out, url)
      assert.strictEqual((yield* rows(two)).length, 1)

      yield* Effect.promise(two.link.close)
      while ((yield* asks(url)) !== "nobody") yield* Effect.sleep("20 millis")
      yield* Effect.promise(two.link.mend)
      yield* two.forwards.follow(two.project, [there])
      assert.strictEqual(yield* asks(url), "the product")
      yield* two.forwards.follow(two.project, [there])

      two.answers({ serve: { out: served(null) } })
      assert.include((yield* two.writes("serve", ["importar", "--stop"])).out, "is not running")
      assert.deepStrictEqual([yield* rows(two), yield* asks(url)], [[], "nobody"])
    }).pipe(Effect.scoped))

  it.live("comes back at another number when somebody took its own one while there was no connection", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      const there = portOf(yield* product)
      const its = { change: "importar" as never, side: "change" as const }
      const before = yield* two.forwards.open(two.project, its, there)
      const url = (port: number) => `http://127.0.0.1:${port}`
      yield* Effect.promise(two.link.close)
      while ((yield* asks(url(before))) !== "nobody") yield* Effect.sleep("20 millis")
      yield* Effect.acquireRelease(
        Effect.promise(() => new Promise<ReturnType<typeof createServer>>((done) => {
          const one = createServer((_, answer) => void answer.setHeader("connection", "close").end("another thing")).listen(before, "127.0.0.1", () => done(one))
        })),
        (one) => Effect.promise(() => new Promise<void>((done) => void one.close(() => done())))
      )
      yield* Effect.promise(two.link.mend)
      yield* two.forwards.follow(two.project, [there])
      const [row, ...more] = yield* rows(two)
      assert.deepStrictEqual([more, row!.remote_port], [[], there])
      assert.notStrictEqual(row!.local_port, before)
      assert.deepStrictEqual([yield* asks(url(row!.local_port)), yield* asks(url(before))], ["the product", "another thing"])
      assert.strictEqual(yield* two.forwards.open(two.project, its, there), row!.local_port)
    }).pipe(Effect.scoped))

  it.live("has the same number when nobody has it here, and what is not served any more is taken away", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      const its = yield* product
      const free = portOf(its)
      yield* Effect.promise(() => new Promise<void>((done) => void its.close(() => done())))
      const change = "importar" as never
      assert.strictEqual(yield* two.forwards.open(two.project, { change, side: "change" }, free), free)
      // The other side of the same change cannot have it too
      assert.notStrictEqual(yield* two.forwards.open(two.project, { change, side: "base" }, free), free)
      const [one] = yield* rows(two)
      // A line that was on its way does not name it yet
      yield* two.forwards.follow(two.project, [])
      assert.strictEqual((yield* rows(two)).length, 2)
      const old = new Date(Date.now() - 60_000).toISOString() as never
      yield* two.machine.transaction((tx) => tx.update("forward", { project: one!.project }, { at: old }))
      yield* two.forwards.follow(two.project, [])
      assert.deepStrictEqual(yield* rows(two), [])
    }).pipe(Effect.scoped))

  it.live("what a project that is gone had is taken away by another one", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      const at = new Date().toISOString() as never
      yield* two.machine.transaction((tx) =>
        tx.insert("forward", { host: "casa", project: "ido", change: "a-1", side: "change", remote_port: 4001, local_port: 4001, at } as never))
      const port = yield* two.forwards.open(two.project, { change: "importar" as never, side: "change" }, 4001)
      assert.deepStrictEqual((yield* two.machine.rows("forward")).map(({ project, local_port }) => [project as string, local_port]), [["facturas", port]])
    }).pipe(Effect.scoped))
})
