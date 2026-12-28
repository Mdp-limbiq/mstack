import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Layer, Logger, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { existsSync } from "node:fs"
import { pass, setClock, someDay } from "../../../test/support/clock.ts"
import { layerRecords, RecordFiles } from "../../../test/support/records.ts"
import { layerStore } from "../../../test/support/store.ts"
import { startingRecords } from "../../../test/support/world.ts"
import { Home, layerMachine } from "../../core/accounts/fixtures/computer.ts"
import type { Machine } from "../../core/accounts/fixtures/computer.ts"
import { layerAccounts } from "../../core/accounts/index.ts"
import { Place } from "../../core/program/place.ts"
import { providers as someProviders } from "../../core/records/fixtures/machine.ts"
import { AccountId, ProjectName, Time } from "../../core/schema/ids.ts"
import { Accounts, Credentials } from "../../core/services/accounts.ts"
import { Store } from "../../core/services/store.ts"
import { keepSignedIn, lookAtSignIns } from "./browser.ts"
import { documentOf } from "./document.ts"
import { recordAt } from "./fixtures/document.ts"
import { redirectFetch } from "./fixtures/redirect.ts"
import { inTurn, makeTokenServer } from "./fixtures/token-server.ts"
import { keptIn } from "./kept.ts"
import { renewOf, signIn } from "./pi.ts"
import { layerCredentials } from "./store.ts"

// Nobody works in any of these tests: no role asks for an account. The clock is of the test, and the provider is made up.

const plan = { id: "plan-1", provider: "chatgpt-plan", identity: "b***@example.com" }
const saved = { id: "plan-2", provider: "chatgpt-plan", identity: "c***@example.com" }

const computer = ({ accounts, ...machine }: Machine = {}) =>
  layerAccounts.pipe(
    Layer.provideMerge(layerCredentials),
    Layer.provideMerge(layerMachine({ providers: [], ...machine, accounts: { accounts: [plan], pools: { main: { account: "plan-1", projects: "all" } }, ...accounts } }))
  )

/** The page of the provider, and the owner in it. */
const provider = Effect.gen(function*() {
  // The library counts what is left with the clock of the computer, so here only `renew_minutes` decides
  const tokens = yield* makeTokenServer({ lasts: 30 * 24 * 3600 })
  let isDown = false
  let restore = redirectFetch({ tokens: tokens.url })
  yield* Effect.addFinalizer(() => Effect.sync(() => restore()))
  return {
    tokens,
    /** From now on it cannot be reached, or it can again. */
    goDown: (down: boolean) =>
      Effect.sync(() => {
        if (down === isDown) return
        isDown = down
        restore()
        restore = redirectFetch(down ? {} : { tokens: tokens.url })
      }),
    signIn: Effect.fnUntraced(function*(id = "plan-1") {
      const { account, provider } = yield* (yield* Accounts).now(AccountId.make(id))
      const given = yield* inTurn(signIn(provider, "8b0f3a52-3f0a-4a83-9f44-0d6f0a4b1c11", {
        notify: (event) => event.type === "auth_url" ? void tokens.browser(event.url) : undefined,
        prompt: () => new Promise(() => {})
      }))
      yield* (yield* Credentials).keep(account, given)
    })
  }
})

/** What one dsh has: the project is its own, and the accounts are the ones of the computer. */
const projectOf = Effect.fnUntraced(function*(name: string, pool = "main") {
  const place = yield* Place
  const role = { model: "model-a", effort: "high", pool } as const
  const files = startingRecords({ roles: { "general-cto": role, "line-cto": role, writer: role, reviewer: role } })
  const own = yield* Layer.build(Layer.mergeAll(
    layerStore,
    layerRecords({ files }),
    Layer.succeed(Place, { ...place, project: Effect.succeed({ name, path: `/${name}`, host: null, controller: undefined }) })
  ))
  const written = Context.get(own, RecordFiles)
  return {
    inside: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.provideContext(work, own),
    look: Effect.provideContext(lookAtSignIns(new Set()), own),
    notices: () => [...written.files].filter(([path]) => path.startsWith("notices/")).map(([, text]) => text),
    messages: Context.get(own, Store).rows("outbox", {}, { order: ["message"] })
  }
})

/** What the store has of the sign-in. */
const keptOf = (id = "plan-1") =>
  Effect.gen(function*() {
    const kept = keptIn(yield* recordAt((yield* Home).mstackHome, id))
    return kept._tag === "Works" ? { renew_at: kept.credential.renew_at! } : kept._tag === "Ended" ? { ended_at: kept.at, told: kept.isTold } : undefined
  })
const renewedAt = Effect.map(keptOf(), (kept) => kept !== undefined && "renew_at" in kept ? kept.renew_at : "")

const minutesAfter = (time: string, minutes: number) => new Date(Date.parse(time) + minutes * 60_000).toISOString()

describe("a sign-in while nobody works", () => {
  it.effect("in a night of ten hours it is renewed each fifty minutes, by one of the two projects each time", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { signIn, tokens } = yield* provider
      yield* signIn()
      const lock = `${documentOf((yield* Home).mstackHome)}.lock`
      for (const name of ["facturas", "otro"]) yield* Effect.forkScoped((yield* projectOf(name)).inside(keepSignedIn()))
      yield* Effect.forEach(Array.from({ length: 12 }, (_, at) => at + 1), Effect.fnUntraced(function*(time) {
        const due = yield* renewedAt
        yield* setClock(minutesAfter(due, -1))
        assert.lengthOf(tokens.renewals, time - 1, "it was not its time")
        // The clock of the test does not wait for the disk, so a look may still be at the one of before. While a renewal has
        // the lock it does not move: a minute would end its 15 seconds, after the provider gave the new one
        const next = Effect.suspend(() => existsSync(lock) ? Effect.void : pass("1 minute"))
        yield* Effect.repeat(
          Effect.andThen(Effect.andThen(next, TestClock.withLive(Effect.sleep("20 millis"))), renewedAt),
          { until: (now) => now > due }
        )
      }))
      assert.deepStrictEqual(tokens.renewals, Array.from({ length: 12 }, (_, at) => ({ refresh: `refresh-${at + 1}`, given: true })))
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.effect("one that came due while the computer slept is renewed at the first look", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { signIn, tokens } = yield* provider
      yield* signIn()
      const { look } = yield* projectOf("facturas")
      yield* look
      assert.lengthOf(tokens.renewals, 0)
      yield* setClock(minutesAfter(someDay, 9 * 60))
      yield* look
      assert.lengthOf(tokens.renewals, 1)
      assert.strictEqual(yield* renewedAt, minutesAfter(someDay, 9 * 60 + 50))
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.effect("the one that is saved and that no pool uses is kept alive too, and nobody is told when it ends", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { signIn, tokens } = yield* provider
      yield* signIn("plan-2")
      const { look, messages, notices } = yield* projectOf("facturas", "spare")
      yield* setClock(minutesAfter(someDay, 60))
      yield* look
      assert.deepStrictEqual(tokens.renewals, [{ refresh: "refresh-1", given: true }])
      tokens.end()
      yield* setClock(minutesAfter(someDay, 120))
      yield* look
      assert.containsSubset(yield* keptOf("plan-2"), { told: false })
      assert.deepStrictEqual([notices(), yield* messages], [[], []])
    }).pipe(Effect.scoped, Effect.provide(computer({ accounts: { accounts: [plan, saved] } }))))

  it.effect("a key is not looked at during sign-in renewals", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { tokens } = yield* provider
      const { look } = yield* projectOf("facturas")
      yield* look
      assert.lengthOf(tokens.renewals, 0)
    }).pipe(Effect.scoped, Effect.provide(computer({
      accounts: {
        accounts: [{ id: "key-1", provider: "openai-key", key: "file:nowhere", monthly_usd: 5 }],
        pools: { main: { account: "key-1", projects: "all" } }
      }
    }))))
})

describe("a sign-in that cannot be renewed", () => {
  it.effect("the owner is told one time, in one line, by one of the projects that use it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { signIn, tokens } = yield* provider
      yield* signIn()
      const projects = yield* Effect.forEach([["facturas", "main"], ["otro", "main"], ["ajeno", "spare"]] as const, ([name, pool]) => projectOf(name, pool))
      const lookAll = Effect.forEach(projects, ({ look }) => look, { concurrency: "unbounded", discard: true })
      tokens.end()
      yield* setClock(minutesAfter(someDay, 60))
      yield* projects[2]!.look
      assert.containsSubset(yield* keptOf(), { told: false }, "the first one that saw it does not use it")
      yield* lookAll
      // Each one alone, so that none is quiet only because another one is telling it
      yield* Effect.forEach(projects.toReversed(), ({ look }) => look)
      const notices = projects.flatMap((one) => one.notices())
      assert.lengthOf(notices, 1)
      assert.lengthOf(projects[2]!.notices(), 0)
      const [, header, body] = notices[0]!.split(/^---\n/m)
      assert.include(header, "kind: stopped")
      assert.strictEqual(
        body!.trim(),
        "# Hay que entrar de nuevo a la cuenta b***@example.com: su sesión terminó y el trabajo que la usa está detenido. En una terminal de este computador escribe `mstack account add chatgpt-plan` y entra con esa misma cuenta; después el trabajo sigue solo."
      )
      const messages = (yield* Effect.forEach(projects, (one) => one.messages)).flat()
      assert.deepStrictEqual(messages.map(({ address, from_address, kind, subject, wakes }) => ({ address, from_address, kind, subject, wakes })), [
        { address: "controller", from_address: "supervisor", kind: "notice", subject: "2026-12-23-sign-in-plan-1-130000000", wakes: "yes" }
      ] as never)
      // Nobody asks the provider again for one that it ended
      assert.lengthOf(tokens.renewals, 1)
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.effect("when the owner signs in it is kept alive again, and if that one ends too it is told again", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { signIn, tokens } = yield* provider
      const { look, notices } = yield* projectOf("facturas")
      for (const time of [1, 2]) {
        yield* signIn()
        yield* pass("1 hour")
        yield* look
        assert.lengthOf(notices(), time - 1)
        assert.isTrue(tokens.renewals.at(-1)!.given)
        tokens.end()
        yield* pass("1 hour")
        yield* look
        assert.lengthOf(notices(), time)
      }
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.effect("one that ended in the middle of the work of a role is told too, and so is one that was never signed in here", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { signIn, tokens } = yield* provider
      const { look, notices } = yield* projectOf("facturas")
      yield* look
      assert.lengthOf(notices(), 1)
      yield* signIn()
      tokens.end()
      yield* pass("1 hour")
      const { account, provider: its } = yield* (yield* Accounts).now(AccountId.make("plan-1"))
      yield* Effect.flip((yield* Credentials).current(account, renewOf(its)))
      yield* look
      assert.lengthOf(notices(), 2)
      assert.lengthOf(tokens.renewals, 1)
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.effect("the account that the owner chose by hand for the project is the one that counts", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { signIn } = yield* provider
      const { look, notices } = yield* projectOf("facturas")
      // plan-2, the one of the pool of the others, has no sign-in
      yield* signIn("plan-1")
      yield* look
      assert.deepStrictEqual(notices(), [])
      const other = yield* projectOf("otro")
      yield* other.look
      assert.lengthOf(other.notices(), 1)
      assert.include(other.notices()[0], "c***@example.com")
    }).pipe(Effect.scoped, Effect.provide(computer({
      accounts: {
        accounts: [plan, saved],
        pools: { main: { account: "plan-2", projects: "all" } },
        used: { [ProjectName.make("facturas")]: { "chatgpt-plan": "plan-1" } }
      }
    }))))

  it.effect("a provider that does not answer ends nothing: it is said once in the log, and it goes on when it is back", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { goDown, signIn, tokens } = yield* provider
      yield* signIn()
      const { inside, notices } = yield* projectOf("facturas")
      const said: Array<string> = []
      const failing = new Set<string>()
      const look = inside(lookAtSignIns(failing)).pipe(
        Effect.provide(Logger.layer([Logger.make(({ logLevel, message }) => void (logLevel === "Warn" && said.push(String(message))))]))
      )
      yield* pass("1 hour")
      yield* goDown(true)
      yield* look
      yield* look
      assert.lengthOf(said, 1)
      assert.include(said[0], "plan-1")
      assert.notInclude(said[0], "refresh-1")
      yield* goDown(false)
      yield* look
      assert.deepStrictEqual(tokens.renewals, [{ refresh: "refresh-1", given: true }])
      yield* pass("1 hour")
      yield* goDown(true)
      yield* look
      assert.lengthOf(said, 2)
      assert.deepStrictEqual(notices(), [])
    }).pipe(Effect.scoped, Effect.provide(computer())))
})
