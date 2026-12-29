import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { existsSync } from "node:fs"
import { chmod, rm } from "node:fs/promises"
import { join } from "node:path"
import { layerStores } from "../../../test/support/store.ts"
import { layerSystem } from "../../platform/layer.ts"
import type { Machine } from "../../core/accounts/fixtures/computer.ts"
import { makeProjects } from "../../core/accounts/fixtures/projects.ts"
import { byShare, layerTeam, session, teamFiles, thatIsRead } from "../../core/accounts/fixtures/team.ts"
import { finishCutUses, recordsOf, storeOf } from "../../core/accounts/index.ts"
import type { Caller } from "../../core/program/caller.ts"
import type { Project } from "../../core/program/place.ts"
import { accounts as someAccounts } from "../../core/records/fixtures/machine.ts"
import { readOpened } from "../../core/records/machine-files.ts"
import { parseYaml } from "../../core/schema/codec.ts"
import { dutyId } from "../../core/schema/duties.ts"
import { sha256 } from "../../core/schema/hash.ts"
import { Address } from "../../core/schema/address.ts"
import { AccountId, Time } from "../../core/schema/ids.ts"
import { Credentials } from "../../core/services/accounts.ts"
import { FileFailed, Files } from "../../core/services/platform.ts"
import { MachineStore, Stores } from "../../core/services/store.ts"
import type { ProjectWrites } from "../../core/services/store.ts"
import { act, controller, project, read, refusal } from "../owner-side/fixtures/desk.ts"
import use from "./use.ts"

const owner: Caller = { _tag: "Owner", inputIsTerminal: true }
const to2 = { provider: "plan", account: "plan-2" }
const all = { ...to2, all: true }

/** One provider that allows several at once, so that a project moves alone. */
const several = thatIsRead.map((one) => ({ ...one, active_accounts: null }))
const free: Machine = { providers: several }

const usedOf = (mstackHome: string) =>
  Effect.gen(function*() {
    const text = yield* (yield* Files).read(join(mstackHome, "accounts.yaml"))
    return ((yield* Effect.fromResult(parseYaml(text))) as Record<string, any>)["used"] as Record<string, Record<string, string>> | undefined
  })

const writes = (project: Project, body: (tx: ProjectWrites) => Effect.Effect<unknown, any>) =>
  Effect.scoped(Effect.flatMap(storeOf(project), (store) => store.transaction(body)))

/** What a project says that happened: its log, its events and what is still open. */
const saidIn = (project: Project) =>
  Effect.scoped(Effect.gen(function*() {
    const store = yield* storeOf(project)
    const log = (yield* (yield* recordsOf(project)).decisionLog).filter(({ subject }) => subject.startsWith("account/"))
    const events = yield* store.rows("event", { kind: "account.used" }, { order: ["seq"] })
    return {
      log: log.map(({ decision }) => decision),
      why: log.map(({ why }) => why),
      actors: log.map(({ actor }) => actor as string),
      events: events.map(({ data }) => data),
      open: (yield* store.rows("intent", { done_at: null })).length,
      intents: (yield* store.rows("intent")).length
    }
  }))

const done = { log: ["plan-1 -> plan-2"], events: [{ provider: "plan", account: "plan-2", before: "plan-1", words: null }], open: 0, intents: 1 }

const waits = (kind: "write" | "take-request", subject: string, address: string) => (tx: ProjectWrites) =>
  tx.insert("duty_state", {
    duty: dutyId({ kind, subject: subject as never, address: Address.make(address) }),
    revision: sha256(subject), since: tx.at, given: 0, attempt: 0, waits_for: "account", waits_since: tx.at, passed_to: null
  })

describe("account use", () => {
  it.live("moves every role of the provider, the ones at rest now and the ones in a turn when it ends, and writes who did it", () =>
    Effect.gen(function*() {
      const { layer, mstackHome, projects: [facturas, otro] } = yield* makeProjects(free)
      yield* Effect.gen(function*() {
        yield* writes(facturas!, (tx) =>
          Effect.gen(function*() {
            yield* tx.insert("session", session("line-cto/web", { state: "busy" }))
            yield* tx.insert("session", session("writer/dates", { state: "waiting" }))
            yield* tx.insert("session", session("reviewer/tax"))
            yield* tx.insert("session", session("writer/pdf", { model: "model-b", effort: "low" }))
            yield* tx.insert("session", session("writer/old", { state: "ended" }))
            // With an account of another provider
            yield* tx.insert("session", session("operator/copies", { account: AccountId.make("key-1") }))
            yield* waits("take-request", "2026-12-22-fechas", "general-cto")(tx)
          }))
        const text = yield* read(use, "only", to2, { caller: owner })
        assert.strictEqual(text.trimEnd(), "plan: plan-1 -> plan-2\nnow          general-cto, reviewer/tax, writer/pdf\nat turn end  line-cto/web, writer/dates")
        assert.deepStrictEqual(yield* usedOf(mstackHome), { facturas: { plan: "plan-2" } })
        const said = yield* saidIn(facturas!)
        assert.deepInclude(said, done)
        assert.deepStrictEqual(said.actors, ["owner"])
        assert.deepInclude(yield* saidIn(otro!), { log: [], events: [], intents: 0 })

        // Again: it is so already
        assert.strictEqual((yield* read(use, "only", to2, { caller: owner })).trimEnd(), "plan: it was plan-2 already, and nothing moved")
        assert.deepInclude(yield* saidIn(facturas!), done)

        const now = yield* act(use, "only", {}, { caller: owner })
        assert.deepStrictEqual(now.map(({ account, provider }) => [provider, account]), [["plan", "plan-2"], ["keys", "key-1"], ["keys", "key-2"]])
        assert.strictEqual(now[0]!["identity"], "c***@example.com")
        assert.isString(now[0]!["since"])
        assert.deepInclude(now[1], { identity: "key key-1", since: null })
        assert.match(yield* read(use, "only", {}, { caller: owner }), /^plan  plan-2  c\*\*\*@example\.com  since \d{4}-\d\d-\d\d\nkeys  key-1   key key-1/)
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live("from the registered chat with the owner's words, that stay in the log, in all the projects together", () =>
    Effect.gen(function*() {
      const { layer, mstackHome, projects } = yield* makeProjects()
      yield* Effect.gen(function*() {
        const words = "pasa todo\ta la otra cuenta"
        const outputs = yield* act(use, "only", { ...all, words }, { caller: controller })
        assert.deepStrictEqual(outputs.map(({ from, project, to }) => [project, from, to]), [["facturas", "plan-1", "plan-2"], ["otro", "plan-1", "plan-2"]])
        assert.deepStrictEqual(yield* usedOf(mstackHome), { facturas: { plan: "plan-2" }, otro: { plan: "plan-2" } })
        for (const project of projects) {
          assert.deepInclude(yield* saidIn(project), { ...done, why: [words], events: [{ ...done.events[0]!, words }] })
        }
        assert.match(yield* read(use, "only", { all: true }, { caller: controller }), /^facturas\nplan .*plan-2[\s\S]*\n\notro\nplan .*plan-2/)
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live("a call that is repeated with its id says the same", () =>
    Effect.gen(function*() {
      const { layer, projects: [facturas] } = yield* makeProjects(free)
      yield* Effect.gen(function*() {
        const id = "0b5f3c52-6f6d-4f0e-9a39-6d737461636b" as never
        yield* act(use, "only", to2, { caller: owner, id })
        yield* act(use, "only", to2, { caller: owner, id })
        assert.deepInclude(yield* saidIn(facturas!), done)
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live("names each request with a share of the plan that the new account cannot tell", () =>
    Effect.gen(function*() {
      const { layer } = yield* makeProjects(free, { records: teamFiles(byShare) })
      yield* Effect.gen(function*() {
        yield* (yield* MachineStore).transaction((tx) =>
          tx.put("account_window", {
            account: AccountId.make("plan-1"), window: "week", minutes: 10_080, used_percent: 1, amount: null, currency: null,
            resets_at: Time.make(new Date(Date.now() + 86_400_000).toISOString()), read_at: tx.at, source: "a-reader", error: null
          }))
        const stops = (yield* act(use, "only", to2, { caller: owner })).filter((one) => "request" in one)
        assert.lengthOf(stops, 1)
        assert.strictEqual(stops[0]!["request"], "2026-12-22-fechas")
        assert.include(stops[0]!["says"], "what plan-2 used of its week cannot be read here")
        // To one that can be read, nobody is named
        assert.isEmpty((yield* act(use, "only", { ...to2, account: "plan-1" }, { caller: owner })).filter((one) => "request" in one))
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
})

describe("account use refuses", () => {
  const refused = (rule: string, machine: Machine, given: object, caller: Caller = owner, before: Effect.Effect<unknown, any, any> = Effect.void) =>
    Effect.gen(function*() {
      const { layer, mstackHome, projects } = yield* makeProjects(machine)
      yield* Effect.gen(function*() {
        yield* before
        assert.strictEqual(yield* refusal(use, "only", given, { caller }), rule)
        assert.isUndefined(yield* usedOf(mstackHome))
        for (const project of projects) assert.deepInclude(yield* saidIn(project), { log: [], events: [], intents: 0 })
      }).pipe(Effect.provide(layer as Layer.Layer<any, any>))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)) as Effect.Effect<void, any>
  const no = (rule: string, when: string, ...rest: [Machine, object, Caller?, Effect.Effect<unknown, any, any>?]) =>
    it.live(`${rule}: ${when}`, () => refused(rule, ...rest), 60_000)

  no("not-the-owner", "no words, and the input is not a terminal", free, to2, { _tag: "Owner", inputIsTerminal: false })
  no("not-the-owner", "words, and it is not the registered chat", free, { ...to2, words: "cámbiala" }, owner)
  no("not-the-owner", "the registered chat with no words of the owner", free, to2, controller)
  no("other-provider", "the account is of another one", free, { provider: "plan", account: "key-1" })
  no("not-signed-in", "its sign-in is not here", free, to2, owner, Effect.gen(function*() {
    yield* (yield* Credentials).remove({ id: "plan-2", provider: "plan" } as never)
  }))
  no("no-consent", "it asks for one that this account does not have", { providers: several.map((one) => ({ ...one, consent: ["keep-paid-credits-off"] })) }, to2)
  no("provider-not-there", "the provider does not run where the project is", { providers: several.map((one) => ({ ...one, runs_on: ["server"] as const })) }, to2)
  no("too-many-accounts", "another project would go on with the old one", {}, to2)

  // Who may not run it is held by the frame, before the program: a role has no tool for it, and its shell is refused
  it("no role, hook, schedule or supervisor may run it", () => {
    assert.deepStrictEqual(use.roles.only as ReadonlyArray<string>, ["owner", "controller"])
  })

  it.live("too many accounts: it names the ones that would stay, and --all moves them together", () =>
    Effect.gen(function*() {
      const { layer } = yield* makeProjects()
      yield* Effect.gen(function*() {
        const error = yield* Effect.flip(act(use, "only", to2, { caller: owner }))
        assert.include(error.message, "otro would go on with the old one")
        assert.include(error.message, "--all")
        assert.lengthOf(yield* act(use, "only", all, { caller: owner }), 2)
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live("a provider, an account or a use of it that is not there is a wrong use, and no address or key comes out", () =>
    Effect.gen(function*() {
      const { layer } = yield* makeProjects({ ...free, accounts: { pools: { main: someAccounts.pools["main"]! } } })
      yield* Effect.gen(function*() {
        for (const given of [{ provider: "nobody", account: "plan-2" }, { provider: "plan", account: "plan-9" }, { provider: "keys", account: "key-1" }]) {
          const error = yield* Effect.flip(act(use, "only", given, { caller: owner }))
          assert.strictEqual((error as { readonly _tag: string })._tag, "Misused", JSON.stringify(given))
          assert.notMatch(error.message, /@|secret/)
        }
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
})

// ---------------------------------------------------------------- cut

describe("account use, when it cannot write", () => {
  const layerFileFails =
    Layer.effect(Files, Effect.map(Files, (files) => ({
      ...files,
      write: (path: string, ...rest: [any, any?]) =>
        path.endsWith("accounts.yaml") ? Effect.fail(new FileFailed({ path, reason: "Other", why: "the disk is full" })) : files.write(path, ...rest)
    }) as Files["Service"]))

  it.live("the file: nothing changed, and nothing is left to finish", () =>
    Effect.gen(function*() {
      const { layer, mstackHome, projects } = yield* makeProjects()
      const error = yield* Effect.flip(act(use, "only", all, { caller: owner })).pipe(Effect.provide(layerFileFails), Effect.provide(layer))
      assert.strictEqual((error as { readonly _tag: string })._tag, "FileFailed")
      yield* Effect.gen(function*() {
        assert.isUndefined(yield* usedOf(mstackHome))
        for (const project of projects) assert.deepInclude(yield* saidIn(project), { log: [], events: [], open: 0 })
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live("the record of one project: it is named, the other one is done, and it can be repeated", () =>
    Effect.gen(function*() {
      const { layer, layerOfOther, mstackHome, projects: [facturas, otro] } = yield* makeProjects()
      // Its branch can be read and not written
      const refs = join(otro!.path, ".git", "refs", "heads", "mstack")
      yield* Effect.promise(() => chmod(refs, 0o500))
      const error = yield* Effect.flip(act(use, "only", all, { caller: owner })).pipe(Effect.provide(layer))
      assert.strictEqual((error as { readonly _tag: string })._tag, "Unavailable")
      assert.include(error.message, "otro")
      assert.notInclude(error.message, "facturas (")
      yield* Effect.promise(() => chmod(refs, 0o700))
      assert.deepStrictEqual(yield* usedOf(mstackHome), { facturas: { plan: "plan-2" }, otro: { plan: "plan-2" } })
      const again = yield* act(use, "only", all, { caller: owner }).pipe(Effect.provide(layerOfOther))
      assert.deepStrictEqual(again.map(({ from, to }) => [from, to]), [["plan-2", "plan-2"], ["plan-2", "plan-2"]])
      yield* Effect.gen(function*() {
        for (const project of [facturas!, otro!]) assert.deepInclude(yield* saidIn(project), done)
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
})

class Killed extends Schema.TaggedError<Killed>()("Killed", {}) {}

/**
 * The program dies at the write number `at` of all that it does, before it or right after it: nothing of it runs any
 * more, and what was written stays.
 */
const layerDiesAt = (at: number, after: boolean) => {
  let count = 0
  const step = <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      count += 1
      if (count !== at) return work
      return after ? Effect.andThen(work, Effect.die(new Killed())) : Effect.die(new Killed())
    })
  return Layer.mergeAll(
    Layer.effect(Files, Effect.map(Files, (files) => ({
      ...files,
      write: (path: string, ...rest: [any, any?]) => path.endsWith("accounts.yaml") || path.includes("/records/") ? step(files.write(path, ...rest)) : files.write(path, ...rest)
    }) as Files["Service"])),
    Layer.effect(Stores, Effect.map(Stores, (stores) => ({
      open: (folder: string) => Effect.map(stores.open(folder), (store) => ({ ...store, transaction: (body: any) => step(store.transaction(body)) }) as typeof store)
    })))
  )
}

describe("account use by pool", () => {
  const words = "Usa las dos cuentas a la vez"
  const spare = { ...to2, pool: "spare" }
  const lift = { ...spare, several: true, words }
  const day = "2026-12-28"
  const team = Layer.mergeAll(
    layerTeam(teamFiles(null), { accounts: {
      used: { facturas: { plan: "plan-1" } },
      pools: { ...someAccounts.pools, spare: { account: "plan-1", projects: ["facturas"] } }
    } }),
    layerStores,
    Layer.succeed(Credentials, {
      current: () => Effect.die("not needed"), keep: () => Effect.void, remove: () => Effect.void,
      refused: () => Effect.void, isThere: () => Effect.succeed(true)
    })
  )
  const file = Effect.map(readOpened, ({ accounts }): typeof someAccounts => accounts)
  const chosen = { by_pool: { facturas: { spare: "plan-2" } }, several: { plan: { words, day } } }
  const said = {
    log: [`pool spare: plan-1 -> plan-2, limit on active accounts lifted on ${day}`], why: [words], actors: ["owner"],
    events: [{ provider: "plan", account: "plan-2", pool: "spare", before: "plan-1", words }], open: 0, intents: 1
  }

  it.effect("refuses a second account without a lift and a pool of another provider", () =>
    Effect.gen(function*() {
      const before = yield* file
      const error = yield* Effect.flip(act(use, "only", spare, { caller: owner }))
      assert.include(error.message, "too-many-accounts")
      assert.include(error.message, "--several")
      assert.strictEqual(yield* refusal(use, "only", { ...lift, pool: "other" }), "other-provider")
      assert.strictEqual(yield* refusal(use, "only", lift, { caller: owner }), "not-the-owner")
      assert.deepStrictEqual(yield* file, before)
      assert.strictEqual((yield* saidIn(project)).intents, 0)
    }).pipe(Effect.provide(team)))

  it.effect("--several of the owner at a terminal needs no words, and from a chat with none it is refused", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* refusal(use, "only", { ...spare, several: true }, { caller: controller }), "not-the-owner")
      yield* act(use, "only", { ...spare, several: true }, { caller: owner })
      assert.deepStrictEqual((yield* file).by_pool, chosen.by_pool)
      assert.strictEqual((yield* file).several?.plan?.words, "The owner lifted it at their terminal")
    }).pipe(Effect.provide(team)))

  it.effect("a key in the words of a lift reaches neither the file nor an intent", () =>
    Effect.gen(function*() {
      const before = yield* file
      assert.strictEqual(yield* refusal(use, "only", { ...lift, words: "sk-" + "x".repeat(30) }), "no-key")
      assert.deepStrictEqual(yield* file, before)
      assert.strictEqual((yield* saidIn(project)).intents, 0)
    }).pipe(Effect.provide(team)))

  it.effect("--several records the lift and --all moves only roles of the named pool where it is open", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.parse(day))
      yield* writes(project, (tx) => Effect.gen(function*() {
        yield* tx.insert("session", session("writer/pdf"))
        yield* tx.insert("session", session("reviewer/pdf", { state: "busy" }))
        yield* tx.insert("session", session("reviewer/tax"))
        yield* waits("take-request", "2026-12-22-fechas", "general-cto")(tx)
      }))
      const rows = yield* act(use, "only", { ...lift, all: true })
      assert.deepStrictEqual(rows, [
        { project: "facturas", provider: "plan", pool: "spare", from: "plan-1", to: "plan-2" },
        { project: "facturas", address: "reviewer/pdf", moves: "at turn end" },
        { project: "facturas", address: "reviewer/tax", moves: "now" }
      ])
      assert.deepInclude(yield* file, { ...chosen, used: { facturas: { plan: "plan-1" } } })
      assert.deepStrictEqual(yield* saidIn(project), said)
      const now = (yield* act(use, "only", {})).filter(({ provider }) => provider === "plan")
      assert.deepStrictEqual(now.map(({ pool, account, since }) => [pool, account, since]), [
        [undefined, "plan-1", null], ["spare", "plan-2", day + "T00:00:00.000Z"]
      ])
      assert.include(yield* read(use, "only", {}), "pool spare")
    }).pipe(Effect.provide(team)))

  it.effect("a provider-wide choice clears its pool choices and keeps the lift", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.parse(day))
      yield* act(use, "only", lift)
      yield* act(use, "only", { provider: "keys", account: "key-1", pool: "other" }, { caller: owner })
      yield* act(use, "only", to2, { caller: owner })
      assert.deepInclude(yield* file, {
        used: { facturas: { plan: "plan-2" } }, by_pool: { facturas: { other: "key-1" } }, several: chosen.several
      })
      const now = (yield* act(use, "only", {})).filter(({ provider }) => provider === "plan")
      assert.deepStrictEqual(now.map(({ pool, account }) => [pool, account]), [[undefined, "plan-2"]])
    }).pipe(Effect.provide(team)))

  it.effect("a lift still takes effect when the pool already uses that account", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.parse(day))
      yield* act(use, "only", { ...lift, account: "plan-1" })
      assert.deepInclude(yield* file, { by_pool: { facturas: { spare: "plan-1" } }, several: chosen.several })
      yield* act(use, "only", spare, { caller: owner })
      assert.deepInclude(yield* file, chosen)
      assert.lengthOf((yield* saidIn(project)).log, 2)
    }).pipe(Effect.provide(team)))

  it.effect("finishes a 2.0.3 intent and reads its account.used event without a pool or lift", () =>
    Effect.gen(function*() {
      const data = { provider: "keys", to: "key-1", projects: [{ name: "facturas", from: ["key-2"] }], words: null }
      yield* writes(project, (tx) => tx.intend({ kind: "account", subject: "keys", data }))
      assert.strictEqual(yield* finishCutUses(project), 1)
      assert.deepInclude(yield* file, { used: { facturas: { plan: "plan-1", keys: "key-1" } } })
      assert.deepInclude(yield* saidIn(project), {
        log: ["key-2 -> key-1"], events: [{ provider: "keys", account: "key-1", before: "key-2", words: null }], open: 0
      })
      const key = (yield* act(use, "only", {})).find(({ provider }) => provider === "keys")
      assert.isString(key!["since"])
      assert.notProperty(key, "pool")
    }).pipe(Effect.provide(team)))

  it.effect.each([false, true])("finishes a pool order cut at the file write (after it: %s)", (after) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.parse(day))
      const exit = yield* Effect.exit(act(use, "only", lift).pipe(Effect.provide(layerDiesAt(1, after))))
      assert.strictEqual(exit._tag, "Failure")
      assert.strictEqual((yield* saidIn(project)).open, 1)
      assert.strictEqual((yield* file).several !== undefined, after)
      yield* TestClock.adjust("1 day")
      assert.strictEqual(yield* finishCutUses(project), 1)
      assert.strictEqual(yield* finishCutUses(project), 0)
      assert.deepInclude(yield* file, chosen)
      assert.deepStrictEqual(yield* saidIn(project), said)
    }).pipe(Effect.provide(team)))
})

describe("account use, after one that was cut", () => {
  it.live.each([1, 2, 3])("the last account that the owner named stays, also when the older order was cut at its write %i in another project", (at) =>
    Effect.gen(function*() {
      const { layer, layerOfOther, mstackHome, projects: [facturas, otro] } = yield* makeProjects(free)
      yield* Effect.exit(act(use, "only", all, { caller: owner }).pipe(Effect.provide(layerDiesAt(at, true)), Effect.provide(layer)))
      const to1 = yield* act(use, "only", { ...to2, account: "plan-1" }, { caller: owner }).pipe(Effect.provide(layerOfOther))
      assert.deepStrictEqual(to1.map(({ from, to }) => [from, to]), [["plan-2", "plan-1"]])
      yield* finishCutUses(facturas!).pipe(Effect.provide(layer))
      yield* finishCutUses(otro!).pipe(Effect.provide(layerOfOther))
      yield* Effect.gen(function*() {
        assert.deepStrictEqual(yield* usedOf(mstackHome), { facturas: { plan: "plan-2" }, otro: { plan: "plan-1" } })
        assert.deepInclude(yield* saidIn(facturas!), done)
        assert.deepInclude(yield* saidIn(otro!), { log: ["plan-1 -> plan-2", "plan-2 -> plan-1"], open: 0 })
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live("a project of the computer whose folder is not there holds nobody, and gets no folder", () =>
    Effect.gen(function*() {
      const { layer, mstackHome, projects: [, otro] } = yield* makeProjects(free)
      yield* Effect.promise(() => rm(otro!.path, { recursive: true }))
      yield* act(use, "only", to2, { caller: owner }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(yield* usedOf(mstackHome), { facturas: { plan: "plan-2" } })
      assert.isFalse(existsSync(otro!.path))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
})

describe("account use, killed at any point", () => {
  const points = Array.from({ length: 5 }, (_, at) => at + 1)
  it.live.each(points.flatMap((at) => [[at, false], [at, true]] as const))("at the write %i (after it: %s), it is finished at the next start of each project", ([at, after]) =>
    Effect.gen(function*() {
      const { layer, layerOfOther, mstackHome, projects } = yield* makeProjects()
      const [facturas, otro] = projects
      const exit = yield* Effect.exit(act(use, "only", all, { caller: owner }).pipe(Effect.provide(layerDiesAt(at, after)), Effect.provide(layer)))
      assert.strictEqual(exit._tag, "Failure")
      // Nothing was written before the first intent
      const started = !(at === 1 && !after)
      yield* finishCutUses(facturas!).pipe(Effect.provide(layer))
      yield* finishCutUses(otro!).pipe(Effect.provide(layerOfOther))
      yield* Effect.gen(function*() {
        const used = yield* usedOf(mstackHome)
        const [first, second] = [yield* saidIn(facturas!), yield* saidIn(otro!)]
        if (!started) {
          assert.isUndefined(used)
          return assert.deepStrictEqual([first.intents, second.intents], [0, 0])
        }
        assert.deepStrictEqual(used, { facturas: { plan: "plan-2" }, otro: { plan: "plan-2" } })
        assert.deepInclude(first, done)
        assert.deepInclude(second, done)
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
})
