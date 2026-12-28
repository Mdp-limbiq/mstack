import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Layer, Logger, Redacted } from "effect"
import { dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { Home, layerMachine } from "../../core/accounts/fixtures/computer.ts"
import { AccountId } from "../../core/schema/ids.ts"
import { Accounts, Credentials } from "../../core/services/accounts.ts"
import type { Credential } from "../../core/services/accounts.ts"
import { Files } from "../../core/services/platform.ts"
import { layerAccounts } from "../../core/accounts/index.ts"
import { documentOf } from "./document.ts"
import { recordAt } from "./fixtures/document.ts"
import { hurry } from "./fixtures/hurry.ts"
import { layerCredentials } from "./store.ts"

// A computer of before, with a file for each key and for each sign-in.

const later = "2099-01-01T00:00:00.000Z"
const day = "2026-12-23T12:00:00.000Z"

const computer = layerAccounts.pipe(Layer.provideMerge(layerCredentials), Layer.provideMerge(layerMachine({
  accounts: {
    accounts: [
      { id: "plan-1", provider: "chatgpt-plan", identity: "a***@example.com" },
      { id: "plan-2", provider: "chatgpt-plan", identity: "b***@example.com" },
      { id: "plan-3", provider: "chatgpt-plan", identity: "c***@example.com" },
      { id: "key-1", provider: "openai-key", key: "file:mine", monthly_usd: 5 },
      { id: "9-key", provider: "openai-key", key: "file:nine", monthly_usd: 5 },
      { id: "key-2", provider: "openai-key", key: "file:open", monthly_usd: 5 }
    ],
    pools: { main: { account: "plan-1", projects: "all" } }
  }
})))

const text = (credential: Credential) => Redacted.value(credential.secret)
const never = () => Effect.die("it was not time to renew it")
const accountOf = (id: string) => Effect.map(Effect.flatMap(Accounts, (all) => all.now(AccountId.make(id))), ({ account }) => account)

const oldFiles = Effect.gen(function*() {
  const files = yield* Files
  const { mstackHome } = yield* Home
  const put = (path: string, secret: string) => files.writeSecret(join(mstackHome, path), Redacted.make(secret))
  yield* put("credentials/plan-1", JSON.stringify({ secret: "the-sign-in", renew_at: later }))
  yield* put("credentials/plan-2", JSON.stringify({ secret: "ended", renew_at: day, ended_at: day, told: true }))
  yield* put("credentials/plan-3", "{ it was cut")
  yield* put("keys/mine", "a-made-up-key\n")
  yield* put("keys/nine", "of-a-name-that-dsh-refuses")
  yield* put("keys/mcp-facturas-notes", "SERVICE_TOKEN=of-another\n")
  yield* files.write(join(mstackHome, "keys", "open"), "seen-by-others", 0o644)
  return { files, mstackHome, names: Effect.all([files.list(join(mstackHome, "keys")), files.list(dirname(documentOf(mstackHome)))]) }
})

/** They are moved beside the work of who opened the store. */
const until = <E, R>(names: Effect.Effect<ReadonlyArray<ReadonlyArray<string>>, E, R>, expected: ReadonlyArray<ReadonlyArray<string>>) =>
  Effect.repeat(Effect.delay(names, "10 millis"), { until: (now) => isDeepStrictEqual(now, expected) })
/** Another program that starts. */
const another = Effect.map(Layer.build(Layer.fresh(layerCredentials)), (its) => Context.get(its, Credentials))
/** A process that lives has it. */
const heldLock = Effect.gen(function*() {
  const files = yield* Files
  const lock = `${documentOf((yield* Home).mstackHome)}.lock`
  yield* files.write(lock, `${process.pid}\n`)
  return { letGo: files.remove(lock) }
})

describe("the files of before", () => {
  it.live("they go to the store of dsh once, whoever is the first to need one, and the files are taken out", () =>
    Effect.gen(function*() {
      const { mstackHome, names } = yield* oldFiles
      const credentials = yield* Credentials
      // Two programs that start at once
      const other = yield* another
      const plan = yield* accountOf("plan-1")
      const both = yield* Effect.all([credentials.current(plan, never), other.current(plan, never)], { concurrency: "unbounded" })
      assert.deepStrictEqual(both.map(text), ["the-sign-in", "the-sign-in"])
      assert.strictEqual(both[0].renew_at, later)
      assert.strictEqual(text(yield* credentials.current(yield* accountOf("key-1"), never)), "a-made-up-key")
      // The one of a service is of no account. The ones that others could read, or that nobody can, are not taken
      yield* until(names, [["mcp-facturas-notes", "nine", "open"], ["credentials.yaml", "plan-3"]])
      // Told already, and at that hour
      assert.deepStrictEqual(yield* recordAt(mstackHome, "plan-2"), { kind: "grant", payload: { ended_at: day, told: true } })
      assert.isUndefined(yield* recordAt(mstackHome, "plan-3"))
      assert.isFalse(yield* credentials.isThere(yield* accountOf("key-2")))
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("after a cut between the two steps the file is taken out, and one with another secret stays and is said", () =>
    Effect.gen(function*() {
      const { files, mstackHome, names } = yield* oldFiles
      yield* files.writeSecret(documentOf(mstackHome), Redacted.make([
        "version: 1\nrecords:",
        `  mstack/plan-1:\n    kind: grant\n    payload: { renew_at: ${JSON.stringify(later)}, secret: the-sign-in }`,
        "  mstack/key-1:\n    kind: api-key\n    key: another-one\n"
      ].join("\n")))
      assert.strictEqual(text(yield* (yield* Credentials).current(yield* accountOf("key-1"), never)), "another-one")
      yield* until(names, [["mcp-facturas-notes", "mine", "nine", "open"], ["credentials.yaml", "plan-3"]])
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a key that is put in its old file later is not used and not taken out, and the log says it", () =>
    Effect.gen(function*() {
      const { files, mstackHome } = yield* oldFiles
      const key = yield* accountOf("key-1")
      const path = join(mstackHome, "keys", "mine")
      const said: Array<string> = []
      const read = Effect.gen(function*() {
        const now = yield* (yield* another).current(key, never)
        yield* Effect.repeat(Effect.delay(Effect.sync(() => said.some((line) => line.startsWith("key-1"))), "10 millis"), { until: (is) => is })
        return text(now)
      }).pipe(Effect.scoped, Effect.provide(Logger.layer([Logger.make(({ message }) => void said.push(String(message)))])))
      const ofKey = () => said.splice(0).filter((line) => line.startsWith("key-1"))

      assert.strictEqual(yield* read, "a-made-up-key")
      assert.deepStrictEqual(ofKey(), [`key-1: its secret went from ${path} to the store of credentials`])
      yield* files.writeSecret(path, Redacted.make("a-later-one"))
      assert.strictEqual(yield* read, "a-made-up-key")
      assert.strictEqual(Redacted.value((yield* files.readSecret(path))!), "a-later-one")
      const [no, ...more] = ofKey()
      assert.lengthOf(more, 0)
      assert.include(no, `${path} was not used and stays there`)
      assert.notInclude(no, "a-later-one")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("with one that stays, a program that starts while the lock is held reads every account", () =>
    Effect.gen(function*() {
      const { files, mstackHome, names } = yield* oldFiles
      yield* (yield* Credentials).isThere(yield* accountOf("key-1"))
      yield* until(names, [["mcp-facturas-notes", "nine", "open"], ["credentials.yaml", "plan-3"]])
      yield* files.writeSecret(join(mstackHome, "keys", "mine"), Redacted.make("a-later-one"))
      yield* heldLock
      const other = yield* another
      assert.strictEqual(text(yield* other.current(yield* accountOf("plan-1"), never)), "the-sign-in")
      assert.strictEqual(text(yield* other.current(yield* accountOf("key-1"), never)), "a-made-up-key")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("one that is not moved yet is read where it is while the lock is held, and is moved later", () =>
    Effect.gen(function*() {
      const { mstackHome, names } = yield* oldFiles
      const { letGo } = yield* heldLock
      const credentials = yield* Credentials
      assert.strictEqual(text(yield* credentials.current(yield* accountOf("plan-1"), never)), "the-sign-in")
      assert.strictEqual(text(yield* credentials.current(yield* accountOf("key-1"), never)), "a-made-up-key")
      assert.isUndefined(yield* recordAt(mstackHome, "plan-1"))
      yield* letGo
      yield* until(names, [["mcp-facturas-notes", "nine", "open"], ["credentials.yaml", "plan-3"]])
      assert.strictEqual(text(yield* credentials.current(yield* accountOf("plan-1"), never)), "the-sign-in")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a program that ends as soon as it read one has moved them all", () =>
    Effect.gen(function*() {
      const { names } = yield* oldFiles
      const key = yield* accountOf("key-1")
      const read = Effect.scoped(Effect.flatMap(another, (its) => its.current(key, never)))
      assert.strictEqual(text(yield* read), "a-made-up-key")
      assert.deepStrictEqual(yield* names, [["mcp-facturas-notes", "nine", "open"], ["credentials.yaml", "plan-3"]])
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a move that did not get the lock is tried again when a secret is read", () =>
    Effect.gen(function*() {
      const { names } = yield* oldFiles
      const { letGo } = yield* heldLock
      const [credentials, key] = [yield* Credentials, yield* accountOf("key-1")]
      const gaveUp = Promise.withResolvers<void>()
      const logger = Logger.layer([Logger.make(({ message }) => String(message).includes("stays for now") && gaveUp.resolve())])
      yield* Effect.scoped(Effect.gen(function*() {
        yield* hurry
        yield* Effect.provide(credentials.current(key, never), logger)
        yield* Effect.promise(() => gaveUp.promise)
      }))
      yield* letGo
      assert.strictEqual(text(yield* credentials.current(key, never)), "a-made-up-key")
      yield* until(names, [["mcp-facturas-notes", "nine", "open"], ["credentials.yaml", "plan-3"]])
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("who waits to move one that another program took and closed does not bring it back", () =>
    Effect.gen(function*() {
      const { files, mstackHome, names } = yield* oldFiles
      const { letGo } = yield* heldLock
      const [credentials, key] = [yield* Credentials, yield* accountOf("key-1")]
      assert.isTrue(yield* credentials.isThere(key))
      yield* files.remove(join(mstackHome, "keys", "mine"))
      yield* letGo
      yield* until(names, [["mcp-facturas-notes", "nine", "open"], ["credentials.yaml", "plan-3"]])
      assert.isFalse(yield* credentials.isThere(key))
      assert.isUndefined(yield* recordAt(mstackHome, "key-1"))
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a new one, or none, takes the place of one that was not moved", () =>
    Effect.gen(function*() {
      const { mstackHome, names } = yield* oldFiles
      const credentials = yield* Credentials
      const [plan, key] = [yield* accountOf("plan-1"), yield* accountOf("key-1")]
      yield* Effect.all([
        credentials.keep(key, { secret: Redacted.make("a-new-one"), renew_at: null }),
        credentials.remove(plan)
      ], { concurrency: "unbounded" })
      yield* until(names, [["mcp-facturas-notes", "nine", "open"], ["credentials.yaml", "plan-3"]])
      assert.strictEqual(text(yield* credentials.current(key, never)), "a-new-one")
      assert.isFalse(yield* credentials.isThere(plan))
      assert.isUndefined(yield* recordAt(mstackHome, "plan-1"))
    }).pipe(Effect.scoped, Effect.provide(computer)))
})
