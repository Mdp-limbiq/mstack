import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Fiber, Layer, Logger, Redacted } from "effect"
import { spawnSync } from "node:child_process"
import { chmodSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { pass, setClock, someDay } from "../../../test/support/clock.ts"
import { gate } from "../../../test/support/model-server/index.ts"
import { Home, layerMachine } from "../../core/accounts/fixtures/computer.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Time } from "../../core/schema/ids.ts"
import type { Account, Provider } from "../../core/schema/machine/index.ts"
import { Credentials } from "../../core/services/accounts.ts"
import type { Credential } from "../../core/services/accounts.ts"
import { Files } from "../../core/services/platform.ts"
import { documentOf, waitsForAnother } from "./document.ts"
import { recordAt } from "./fixtures/document.ts"
import { hurry } from "./fixtures/hurry.ts"
import { redirectFetch } from "./fixtures/redirect.ts"
import { inTurn, makeTokenServer } from "./fixtures/token-server.ts"
import { bearerOf, mailIn, renewOf, signIn } from "./pi.ts"
import { layerCredentials, SignInEnds } from "./store.ts"

const plan = { id: "plan-1", provider: "chatgpt-plan" } as Account
const key = { id: "key-1", provider: "openai-key", key: "file:a-key", monthly_usd: 5 } as Account
const provider = { id: "chatgpt-plan", reached_by: { adapter: "pi-ai", provider: "openai" }, sign_in: "browser", renew_minutes: 50 } as unknown as Provider

const computer = layerCredentials.pipe(Layer.provideMerge(layerMachine()))
/** What another program of the same computer has. */
const another = Effect.map(Layer.build(Layer.fresh(layerCredentials)), (its) => Context.get(its, Credentials))
const text = (credential: Credential) => Redacted.value(credential.secret)
const credential = (secret: string, renew_at: string | null): Credential => ({ secret: Redacted.make(secret), renew_at: renew_at === null ? null : Time.make(renew_at) })
const past = "2020-01-01T00:00:00.000Z"
const never = () => Effect.die("it was not time to renew it")
/** What is written in the log, and an event for the first line that has this in it. */
const listen = (words: string) => {
  const said: Array<string> = []
  const heard = Promise.withResolvers<void>()
  const layer = Logger.layer([Logger.make(({ message }) => {
    said.push(String(message))
    if (said.at(-1)!.includes(words)) heard.resolve()
  })])
  return { said, heard: Effect.promise(() => heard.promise), layer }
}
/** The sign-in of the owner, against the made-up server. */
const signedIn = Effect.fnUntraced(function*(options?: Parameters<typeof makeTokenServer>[0]) {
  const server = yield* makeTokenServer(options)
  yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ tokens: server.url })), (restore) => Effect.sync(restore))
  const given = yield* inTurn(signIn(provider, "8b0f3a52-3f0a-4a83-9f44-0d6f0a4b1c11", {
    notify: (event) => event.type === "auth_url" ? void server.browser(event.url) : undefined,
    prompt: () => new Promise(() => {})
  }))
  return { server, given }
})

describe("the store of credentials", () => {
  it.live("a sign-in is in a file that only its owner reads", () =>
    Effect.gen(function*() {
      const { given } = yield* signedIn({ mail: "bruno@example.com" })
      const credentials = yield* Credentials
      assert.isFalse(yield* credentials.isThere(plan))
      yield* credentials.keep(plan, given)
      assert.isTrue(yield* credentials.isThere(plan))
      const { mstackHome } = yield* Home
      const files = yield* Files
      assert.strictEqual((yield* files.info(documentOf(mstackHome)))!.mode & 0o777, 0o600)
      assert.strictEqual((yield* files.info(dirname(documentOf(mstackHome))))!.mode & 0o777, 0o700)
      assert.strictEqual((yield* recordAt(mstackHome, "plan-1"))?.kind, "grant")
      // No other file has it, and the lock is gone
      assert.deepStrictEqual(yield* files.list(dirname(documentOf(mstackHome))), ["credentials.yaml"])
      const now = yield* credentials.current(plan, never)
      assert.strictEqual(text(now), text(given))
      assert.strictEqual(mailIn(now), "bruno@example.com")
      assert.notInclude(Redacted.value(bearerOf(provider, now)), "refresh")
      // It is renewed as often as the row of the provider says, and before it ends
      assert.isBelow(Date.parse(now.renew_at!), Date.now() + 51 * 60_000)
      yield* credentials.remove(plan)
      assert.isFalse(yield* credentials.isThere(plan))
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("many that need it at once renew it one time, and all get the new one", () =>
    Effect.gen(function*() {
      const { given, server } = yield* signedIn()
      const credentials = yield* Credentials
      yield* credentials.keep(plan, given)
      yield* credentials.refused(plan, given)
      const all = yield* Effect.all(Array.from({ length: 8 }, () => credentials.current(plan, renewOf(provider))), { concurrency: "unbounded" })
      assert.deepStrictEqual(server.renewals, [{ refresh: "refresh-1", given: true }])
      assert.deepStrictEqual([...new Set(all.map((one) => Redacted.value(bearerOf(provider, one))))], ["access-2"])
      // Who was refused with the one of before does not renew it again
      yield* credentials.refused(plan, given)
      assert.strictEqual(text(yield* credentials.current(plan, never)), text(all[0]!))
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a renewal that nobody waits for any more is kept all the same", () =>
    Effect.gen(function*() {
      const { given, server } = yield* signedIn()
      const credentials = yield* Credentials
      yield* credentials.keep(plan, { ...given, renew_at: Time.make(past) })
      const held = gate()
      server.hold(held)
      const ends: Array<string> = []
      const renew = (old: Credential) => Effect.ensuring(renewOf(provider)(old), Effect.sync(() => void ends.push("renewed")))
      const asking = yield* Effect.forkChild(credentials.current(plan, renew))
      yield* held.arrived
      const stopping = yield* Effect.forkChild(Effect.andThen(Fiber.interrupt(asking), Effect.sync(() => void ends.push("stopped"))), { startImmediately: true })
      yield* held.open
      yield* Fiber.join(stopping)
      // A program that is told to stop does not end in the middle
      assert.deepStrictEqual(ends, ["renewed", "stopped"])
      assert.strictEqual(Redacted.value(bearerOf(provider, yield* credentials.current(plan, never))), "access-2")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("one that the provider ended is refused with `not-signed-in`, and is not asked for again", () =>
    Effect.gen(function*() {
      const { given, server } = yield* signedIn()
      const credentials = yield* Credentials
      yield* credentials.keep(plan, { ...given, renew_at: Time.make(past) })
      server.end()
      const no = yield* Effect.flip(credentials.current(plan, renewOf(provider)))
      assert.include(no.message, "not-signed-in")
      assert.notInclude(no.message, "refresh-1")
      assert.include((yield* Effect.flip(credentials.current(plan, never))).message, "not-signed-in")
      assert.isFalse(yield* credentials.isThere(plan))
      assert.lengthOf(server.renewals, 1)
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("one that is over is told until somebody did, always with the same hour, and never while it works", () =>
    Effect.gen(function*() {
      const { given, server } = yield* signedIn()
      const credentials = yield* Credentials
      const { tellOnce } = yield* SignInEnds
      const heard: Array<string> = []
      const tell = (since: string) => Effect.sync(() => void heard.push(since))
      yield* credentials.keep(plan, given)
      yield* tellOnce(plan, tell)
      assert.lengthOf(heard, 0)
      yield* credentials.refused(plan, given)
      server.end()
      yield* Effect.flip(credentials.current(plan, renewOf(provider)))
      const cut = yield* Effect.flip(tellOnce(plan, (since) => Effect.andThen(tell(since), Effect.fail("it was cut" as const))))
      assert.strictEqual(cut, "it was cut")
      yield* Effect.all([tellOnce(plan, tell), tellOnce(plan, tell)], { concurrency: "unbounded" })
      assert.lengthOf(heard, 2)
      assert.strictEqual(heard[0], heard[1])
      // A role that heard of the refusal late changes nothing
      yield* credentials.refused(plan, given)
      yield* tellOnce(plan, tell)
      assert.lengthOf(heard, 2)
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("the owner may sign in while it is told, and the new sign-in stays", () =>
    Effect.gen(function*() {
      const { given, server } = yield* signedIn()
      const credentials = yield* Credentials
      yield* credentials.keep(plan, given)
      yield* credentials.refused(plan, given)
      server.end()
      yield* Effect.flip(credentials.current(plan, renewOf(provider)))
      const { mstackHome } = yield* Home
      // What does not open anything any more is not there
      assert.notInclude(JSON.stringify(yield* recordAt(mstackHome, plan.id)), "refresh-1")
      let signingIn: Fiber.Fiber<void, unknown> | undefined
      yield* (yield* SignInEnds).tellOnce(plan, () => Effect.map(Effect.forkDetach(credentials.keep(plan, credential("new", null))), (one) => void (signingIn = one)))
      yield* Fiber.join(signingIn!)
      assert.strictEqual(text(yield* credentials.current(plan, renewOf(provider))), "new")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.effect("a notice that takes too long lets the lock go, and is tried again with the same hour", () =>
    Effect.gen(function*() {
      yield* setClock()
      const ends = yield* SignInEnds
      const [begun, hours] = [gate(), [] as Array<string>]
      const telling = yield* Effect.forkChild(Effect.flip(ends.tellOnce(plan, (at) => {
        hours.push(at)
        return Effect.andThen(Effect.sync(() => void begun.pass()), Effect.never)
      })))
      yield* begun.arrived
      yield* pass("15 seconds")
      assert.include((yield* Fiber.join(telling)).message, "tried again")
      yield* ends.tellOnce(plan, (at) => Effect.sync(() => void hours.push(at)))
      assert.deepStrictEqual(hours, [someDay, someDay])
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.effect("a provider that does not answer has 15 seconds, and then the change of another account goes on", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { given, server } = yield* signedIn()
      const credentials = yield* Credentials
      const other = yield* another
      yield* credentials.keep(plan, { ...given, renew_at: Time.make(past) })
      const held = gate()
      server.hold(held)
      const renewing = yield* Effect.forkChild(Effect.flip(credentials.current(plan, renewOf(provider))))
      yield* held.arrived
      const writing = yield* Effect.forkChild(other.keep(key, credential("a-key", null)))
      yield* pass("14 seconds")
      assert.isUndefined(renewing.pollUnsafe())
      yield* pass("1 second")
      const no = yield* Fiber.join(renewing)
      assert.strictEqual(no._tag, "Unavailable")
      assert.include(no.message, "15 seconds")
      yield* Fiber.join(writing)
      // Nobody has what the provider gives late, and the sign-in is the one of before
      yield* Effect.promise(server.gone)
      yield* held.open
      assert.strictEqual(Redacted.value(bearerOf(provider, yield* credentials.current(plan, renewOf(provider)))), "access-2")
      assert.deepStrictEqual(server.renewals, [{ refresh: "refresh-1", given: true }])
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a provider that does not answer ends nothing: the next one tries again", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      yield* credentials.keep(plan, credential("old", past))
      const down = () => Effect.fail(new Unavailable({ needs: "the provider", says: "it is down" }))
      assert.strictEqual((yield* Effect.flip(credentials.current(plan, down)))._tag, "Unavailable")
      assert.strictEqual(text(yield* credentials.current(plan, () => Effect.succeed(credential("new", null)))), "new")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("the lock of a program that was killed is taken by the next one", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const { mstackHome } = yield* Home
      yield* credentials.keep(plan, credential("old", past))
      const gone = spawnSync(process.execPath, ["-e", ""]).pid
      yield* (yield* Files).write(`${documentOf(mstackHome)}.lock`, `${gone}\n`)
      assert.strictEqual(text(yield* credentials.current(plan, () => Effect.succeed(credential("new", null)))), "new")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live.each([
    { whose: "a living process does not let go", has: `${process.pid}\n` },
    { whose: "was cut before its process wrote its number", has: "" }
  ])("a lock that $whose is said with its file, and whoever reads goes on", ({ has }) =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const { mstackHome } = yield* Home
      yield* credentials.keep(plan, credential("old", past))
      yield* credentials.keep(key, credential("a-key", null))
      yield* (yield* Files).write(`${documentOf(mstackHome)}.lock`, has)
      yield* hurry
      for (const change of [credentials.current(plan, never), credentials.remove(plan)]) {
        const { layer, said } = listen(waitsForAnother)
        const no = yield* Effect.flip(change.pipe(Effect.provide(layer)))
        assert.strictEqual(no._tag, "Unavailable")
        assert.include(no.message, "credentials.yaml.lock")
        // It tried twice, and between the two it said it
        assert.lengthOf(said.filter((line) => line.includes("credentials.yaml.lock")), 1)
      }
      assert.strictEqual(text(yield* credentials.current(key, never)), "a-key")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a sign-in that the owner just made waits as long as the lock is held, and is kept", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const { mstackHome } = yield* Home
      yield* credentials.keep(key, credential("a-key", null))
      const files = yield* Files
      const lock = `${documentOf(mstackHome)}.lock`
      yield* files.write(lock, `${process.pid}\n`)
      const kept = yield* Effect.scoped(Effect.gen(function*() {
        yield* hurry
        const tries = Promise.withResolvers<void>()
        let count = 0
        const keeping = yield* Effect.forkDetach(credentials.keep(plan, credential("new", null)).pipe(
          Effect.provide(Logger.layer([Logger.make(({ message }) => String(message).includes(lock) && (count += 1) === 5 && tries.resolve())]))
        ))
        yield* Effect.raceFirst(Effect.promise(() => tries.promise), Fiber.join(keeping))
        assert.isUndefined(keeping.pollUnsafe())
        return keeping
      }))
      yield* files.remove(lock)
      yield* Fiber.join(kept)
      assert.strictEqual(text(yield* credentials.current(plan, never)), "new")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a slow renewal holds the changes of the other accounts, and nobody's reading", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const other = yield* another
      const [slow, second] = [gate(), { ...plan, id: "plan-2" } as Account]
      yield* credentials.keep(plan, credential("old", past))
      yield* credentials.keep(second, credential("theirs", null))
      yield* credentials.keep(key, credential("a-key", null))
      yield* Effect.repeat(Effect.delay(other.isThere(key), "10 millis"), { until: (is) => is })

      const renewing = yield* Effect.forkChild(credentials.current(plan, () => Effect.as(Effect.promise(slow.pass), credential("new", null))))
      yield* slow.arrived
      const { heard, layer } = listen(waitsForAnother)
      const third = { ...plan, id: "plan-3" } as Account
      const writing = yield* Effect.forkChild(other.keep(third, credential("third", null)).pipe(Effect.provide(layer)))
      yield* heard
      // In the program that renews and in the other one
      for (const one of [credentials, other]) {
        assert.strictEqual(text(yield* one.current(second, never)), "theirs")
        assert.strictEqual(text(yield* one.current(key, never)), "a-key")
      }
      assert.isUndefined(renewing.pollUnsafe())
      yield* slow.open
      assert.strictEqual(text(yield* Fiber.join(renewing)), "new")
      yield* Fiber.join(writing)
      // Neither of the two is lost
      assert.deepStrictEqual([text(yield* other.current(plan, never)), text(yield* credentials.current(third, never))], ["new", "third"])
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("who takes an account out says that it waits, and takes it out when its turn comes", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const { mstackHome } = yield* Home
      const files = yield* Files
      yield* credentials.keep(key, credential("a-key", null))
      const lock = `${documentOf(mstackHome)}.lock`
      yield* files.write(lock, `${process.pid}\n`)
      const { heard, layer } = listen(waitsForAnother)
      const removing = yield* Effect.forkChild(credentials.remove(key).pipe(Effect.provide(layer)))
      yield* heard
      yield* files.remove(lock)
      yield* Fiber.join(removing)
      assert.isUndefined(yield* recordAt(mstackHome, key.id))
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("who goes away while it waits for its turn changes nothing", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const other = yield* another
      const { mstackHome } = yield* Home
      const [slow, gone] = [gate(), { ...plan, id: "plan-2" } as Account]
      yield* credentials.keep(plan, credential("old", past))
      const renewing = yield* Effect.forkChild(credentials.current(plan, () => Effect.as(Effect.promise(slow.pass), credential("new", null))))
      yield* slow.arrived
      const { heard, layer } = listen(waitsForAnother)
      const writing = yield* Effect.forkChild(other.keep(gone, credential("nobody waits for it", null)).pipe(Effect.provide(layer)))
      yield* heard
      yield* Fiber.interrupt(writing)
      yield* slow.open
      yield* Fiber.join(renewing)
      // The changes of a program go in order, so its turn was before this one
      yield* other.keep(key, credential("a-key", null))
      assert.isUndefined(yield* recordAt(mstackHome, gone.id))
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a program that started when there was no folder sees what others write later, more than once", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const other = yield* another
      assert.isFalse(yield* other.isThere(key))
      for (const secret of ["first", "second", "third"]) {
        yield* credentials.keep(key, credential(secret, null))
        // `current` looks in the file only when it has none
        yield* Effect.repeat(Effect.delay(other.current(key, never), "10 millis"), { until: (now) => text(now) === secret })
      }
      yield* credentials.remove(key)
      yield* Effect.repeat(Effect.delay(other.isThere(key), "10 millis"), { until: (is) => !is })
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("one that seems to be missing is looked for in the file before it is said", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const { mstackHome } = yield* Home
      assert.isFalse(yield* credentials.isThere(key))
      // dsh hears of it a tenth of a second later, at the soonest
      writeFileSync(documentOf(mstackHome), "version: 1\nrecords:\n  mstack/key-1:\n    kind: api-key\n    key: made-up\n", { mode: 0o600 })
      assert.isTrue(yield* credentials.isThere(key))
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("one that another program opens is used at once, and one that it renewed is not renewed again", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const other = yield* another
      assert.isFalse(yield* other.isThere(plan))
      yield* credentials.keep(plan, credential("first", null))
      assert.strictEqual(text(yield* other.current(plan, never)), "first")
      yield* credentials.keep(plan, credential("old", past))
      yield* credentials.current(plan, () => Effect.succeed(credential("new", null)))
      yield* other.refused(plan, credential("first", null))
      assert.strictEqual(text(yield* other.current(plan, never)), "new")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a key is a record as dsh has them, and one that is missing is refused", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const { mstackHome } = yield* Home
      const missing = yield* Effect.flip(credentials.current(key, never))
      assert.include(missing.message, "not-signed-in")
      assert.include(missing.message, "`mstack account add openai-key --monthly-usd 5`")
      assert.include(missing.message, "with the name a-key")
      yield* credentials.keep(key, credential("made-up", null))
      assert.deepStrictEqual(yield* recordAt(mstackHome, key.id), { kind: "api-key", key: "made-up" })
      assert.deepStrictEqual(text(yield* credentials.current(key, never)), "made-up")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a document that others can read is not used, and one that the owner closes again is, with no restart", () =>
    Effect.gen(function*() {
      const credentials = yield* Credentials
      const { mstackHome } = yield* Home
      yield* (yield* Files).write(documentOf(mstackHome), "version: 1\nrecords:\n  mstack/key-1:\n    kind: api-key\n    key: made-up\n", 0o644)
      const no = yield* Effect.flip(credentials.current(key, never))
      assert.strictEqual(no._tag, "FileFailed")
      assert.include(no.message, "chmod 600")
      assert.notInclude(no.message, "made-up")
      assert.strictEqual((yield* Effect.flip(credentials.keep(plan, credential("x", null))))._tag, "FileFailed")
      chmodSync(documentOf(mstackHome), 0o600)
      assert.strictEqual(text(yield* credentials.current(key, never)), "made-up")
      // After it was opened too: nothing is written over it, and nobody renews with it
      yield* credentials.keep(plan, credential("old", past))
      chmodSync(documentOf(mstackHome), 0o644)
      assert.strictEqual((yield* Effect.flip(credentials.current(plan, never)))._tag, "FileFailed")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("a document that was cut is said by its place, and with nothing of what it has", () =>
    Effect.gen(function*() {
      const { mstackHome } = yield* Home
      yield* (yield* Files).write(documentOf(mstackHome), "version: 1\nrecords: { mstack/key-1: made-up", 0o600)
      const no = yield* Effect.flip((yield* Credentials).current(key, never))
      assert.strictEqual(no._tag, "FileFailed")
      assert.include(no.message, documentOf(mstackHome))
      assert.notInclude(no.message, "made-up")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("an account that dsh cannot name is refused by its name", () =>
    Effect.gen(function*() {
      const no = yield* Effect.flip((yield* Credentials).keep({ ...plan, id: "1-plan" } as Account, credential("x", null)))
      assert.include(no.message, "begins with a letter")
    }).pipe(Effect.scoped, Effect.provide(computer)))

})
