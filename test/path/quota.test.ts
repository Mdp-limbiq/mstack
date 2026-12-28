import { expect, it } from "@effect/vitest"
import { Clock, Effect, Layer } from "effect"
import { join } from "node:path"
import type { Caller } from "../../src/core/program/caller.ts"
import { Address } from "../../src/core/schema/address.ts"
import { parseYaml, printYaml } from "../../src/core/schema/codec.ts"
import { AccountId } from "../../src/core/schema/ids.ts"
import type { Accounts, Provider, Providers } from "../../src/core/schema/machine/index.ts"
import { Files } from "../../src/core/services/platform.ts"
import { MachineStore, Store } from "../../src/core/services/store.ts"
import { layerRecords } from "../../src/core/records/index.ts"
import { identityOf } from "../../src/core/accounts/index.ts"
import { makeCodex, signedInAs } from "../../src/dsh/accounts/fixtures/codex.ts"
import { layerCredentials } from "../../src/dsh/accounts/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import use from "../../src/programs/account/use.ts"
import { act } from "../../src/programs/owner-side/fixtures/desk.ts"
import { gate, makeModelServer, quotaEnded, say } from "../support/model-server/index.ts"
import type { ModelRequest, ModelServer, Turn } from "../support/model-server/index.ts"
import { defaultProject, makeWorld, outsideTemporary } from "../support/world.ts"
import type { World } from "../support/world.ts"
import { keepKey, keys, provider as asItIs, signIn } from "./accounts.ts"
import { confirm, ctosOf, ctoThatReads, first, recordsOf, second, waitUntilMerged, workersOf } from "./case.ts"
import type { Case } from "./case.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"

// An account that ends in a turn, and the owner that changes it, with a real dsh: "Done when" of B5.

const writer = `writer/${first.change}`
const roles = (pools: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(defaultProject.roles).map(([role, row]) => [role, { ...row, pool: pools[role] ?? row.pool }]))

const begin = Effect.fnUntraced(function*(pools: Readonly<Record<string, string>>, before: ReadonlyArray<Turn>) {
  const world = yield* makeWorld({ inside: outsideTemporary, records: recordsOf(first), project: { roles: roles(pools) } })
  const [writes, reviews] = workersOf(first, join(world.project, "outside.txt"))
  const model = yield* makeModelServer({
    sessions: [
      ...ctosOf([first]),
      { ...writes!, turns: [...before, ...writes!.turns as ReadonlyArray<Turn>] },
      reviews!
    ]
  })
  return { world, model }
})

/** Its keys have a limit here, and with one a model needs a price. */
const provider = { ...asItIs, prices: { "model-a": { input: 1, output: 2 }, "model-b": { input: 1, output: 2 } } }

/** Another account of the same provider, that is signed in and that no pool has. */
const withAnother = Effect.fnUntraced(function*(world: World) {
  const files = yield* Files
  yield* signIn(world)
  const path = join(world.mstackHome, "accounts.yaml")
  const all = (yield* Effect.orDie(Effect.fromResult(parseYaml(yield* files.read(path))))) as typeof Accounts.Encoded
  yield* files.write(path, printYaml({ ...all, accounts: [...all.accounts.map((one) => ({ ...one, monthly_usd: 5 })), { id: "key-of-later", provider: provider.id, identity: "o***@example.com", key: "file:key-of-later", monthly_usd: 5 }] }))
  yield* keepKey(world.mstackHome, "key-of-later", "not-a-key-of-anybody")
  yield* files.write(join(world.mstackHome, "providers.yaml"), printYaml({ format: "2.0", providers: [provider] }))
  yield* files.write(join(world.mstackHome, "projects.yaml"), printYaml({ format: "2.0", projects: [{ name: "facturas", path: world.project, host: null, controller: null }] }))
  return [provider as unknown as Provider]
})

const spentNow = (account: string) =>
  Effect.flatMap(MachineStore, (machine) => machine.waitFor(machine.row("account_state", { account: AccountId.make(account), state: "spent" })))
/** This server is told the effort as the most that the model may think. */
const works = ({ json, model }: ModelRequest) => `${model} ${JSON.stringify(json["thinking"])}`
/** What each request of a session came with: nothing of it changes because of quota. */
const cameWith = (model: ModelServer, session: string) => [...new Set(model.requestsOf(session).map((one) => `${one.credential} ${works(one)}`))]

it.live("an account ends in a turn: its role waits and goes on at the reset with the same account, and another account works meanwhile", () =>
  Effect.gen(function*() {
    const lasts = 12
    const { model, world } = yield* begin({ "general-cto": "second", "line-cto": "second", reviewer: "second" }, [[quotaEnded({ headers: { "retry-after": String(lasts) } })]])
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, { providers: withAnother(world) })
      yield* confirm(world, first)
      const { resets_at } = yield* dsh.unlessItEnds(spentNow("main"))
      expect(resets_at).not.toBeNull()
      yield* dsh.unlessItEnds(store.waitFor(store.row("duty_state", { waits_for: "account" })))
      const asked = model.requestsOf("general-cto").length
      const at = yield* Clock.currentTimeMillis
      // The role of the other account is told something, and answers before the reset
      yield* store.transaction((tx) => tx.send({ kind: "reply", from: Address.make("controller"), to: Address.make("general-cto"), subject: first.change, body: { text: "The owner likes it." } }))
      yield* dsh.unlessItEnds(store.waitFor(Effect.gen(function*() {
        const cto = yield* store.row("session", { address: Address.make("general-cto"), state: "idle" })
        return cto !== undefined && model.requestsOf("general-cto").length > asked ? cto : undefined
      })))
      expect(at).toBeLessThan(Date.parse(resets_at!))
      expect(model.requestsOf(writer)).toHaveLength(1)

      yield* dsh.unlessItEnds(waitUntilMerged(first))
      const back = yield* store.row("event", { kind: "account.open" }, { order: ["seq"] })
      expect(Date.parse(back!.at)).toBeGreaterThanOrEqual(Date.parse(resets_at!))
      expect(cameWith(model, writer)).toEqual([expect.stringMatching(new RegExp(`^${keys.main} model-a .*budget_tokens`))])
      expect(cameWith(model, "general-cto")).toEqual([expect.stringMatching(new RegExp(`^${keys.second} model-a `))])
      expect(cameWith(model, "line-cto/web")).toEqual([expect.stringMatching(new RegExp(`^${keys.second} model-a `))])
      expect(yield* store.rows("session", { role: "writer" })).toMatchObject([{ account: "main", model: "model-a", effort: "high" }])

      // The one that is saved: nobody used it, and nobody heard of it
      expect(model.requests.map(({ credential }) => credential)).not.toContain("not-a-key-of-anybody")
      expect(model.requests.filter(({ body }) => /account use|key-of-later/.test(body.toString())).map(({ number }) => number)).toEqual([])
      expect(yield* world.git("grep", "-n", "-e", "key-of-later", "-e", "account use", "mstack/records", "--").pipe(Effect.orElseSucceed(() => ""))).toBe("")
      expect(JSON.stringify([yield* store.rows("event"), yield* store.rows("outbox")])).not.toMatch(/account use|key-of-later/)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

const controller: Caller = { _tag: "Controller", tool: "claude", chat: "a" }
const toSaved = { provider: provider.id, account: "key-of-later", words: "usa la otra cuenta" }
const changes = (world: World): Effect.Effect<ReadonlyArray<Record<string, unknown>>, unknown, Files> =>
  act(use, "only", toSaved, { caller: controller }).pipe(
    Effect.provide(layerCredentials.pipe(Layer.provideMerge(layerRecords), Layer.provideMerge(layerStoresOf(world))))
  )

it.live("the owner changes the account: a role in a turn takes it when the turn ends, one at rest at once, with the same model and effort", () =>
  Effect.gen(function*() {
    const holds = gate()
    const { model, world } = yield* begin({}, [[say("I looked at it.", { hold: holds })]])
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, { providers: withAnother(world) })
      yield* confirm(world, first)
      yield* dsh.unlessItEnds(holds.arrived)
      const cto = store.row("session", { address: Address.make("general-cto"), state: "idle" })
      yield* dsh.unlessItEnds(store.waitFor(cto))
      const said = yield* changes(world)
      expect(said).toContainEqual(expect.objectContaining({ address: writer, moves: "at turn end" }))
      expect(said).toContainEqual(expect.objectContaining({ address: "general-cto", moves: "now" }))
      yield* dsh.unlessItEnds(store.waitFor(store.row("session", { address: Address.make("general-cto"), account: AccountId.make("key-of-later") })))
      expect(yield* store.row("session", { address: Address.make(writer) })).toMatchObject({ account: "main", state: "busy" })
      yield* holds.open

      yield* dsh.unlessItEnds(waitUntilMerged(first))
      const [one, ...more] = model.requestsOf(writer)
      expect(one!.credential).toBe(keys.main)
      expect(new Set(more.map(({ credential }) => credential))).toEqual(new Set(["not-a-key-of-anybody"]))
      expect([...new Set(model.requestsOf(writer).map(works))]).toEqual([expect.stringMatching(/^model-a .*budget_tokens/)])
      expect(cameWith(model, `reviewer/${first.change}`)).toEqual([expect.stringMatching(/^not-a-key-of-anybody model-b /)])
      expect(yield* store.rows("session", { role: "writer" })).toMatchObject([{ account: "key-of-later", model: "model-a", effort: "high" }])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("a change of account that was cut before the file is finished by dsh when it starts", () =>
  Effect.gen(function*() {
    const { model, world } = yield* begin({}, [])
    yield* Effect.gen(function*() {
      const store = yield* Store
      const files = yield* Files
      yield* withAnother(world)
      yield* store.transaction((tx) =>
        tx.intend({
          id: "00000000-0000-4000-8000-000000000001" as never,
          kind: "account",
          subject: provider.id as never,
          data: { provider: provider.id, to: "key-of-later", projects: [{ name: "facturas", from: ["main"] }], words: null }
        }))
      const dsh = yield* startDsh(world, model.url, undefined, { providers: Effect.succeed([provider as unknown as Provider]) })
      yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "account.used" })))
      expect(yield* files.read(join(world.mstackHome, "accounts.yaml"))).toMatch(/used:\n +facturas:\n +path-key: key-of-later/)
      expect(yield* world.git("show", "mstack/records:decision-log.tsv")).toContain("main -> key-of-later")
      yield* confirm(world, first)
      yield* dsh.unlessItEnds(waitUntilMerged(first))
      expect(new Set(model.requests.map(({ credential }) => credential))).toEqual(new Set(["not-a-key-of-anybody"]))
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

// ---------------------------------------------------------------- the limit of a request

/** What the real guidance tells a CTO in its place. */
const toldToLeave = /^- The request `([^`]+)` waits for the limit that the owner put in it.*$/gm
/** The general CTO takes any request that it reads of. This one leaves the ones that it is told to leave, and nothing else. */
const ctoThatObeys = (all: ReadonlyArray<Case>) => {
  const script = ctoThatReads(all)
  return (request: ModelRequest) =>
    script({ ...request, conversation: request.conversation.map((one) => one.kind === "user" ? { ...one, text: one.text.replace(toldToLeave, "") } : one) })
}
/** While it is held, a CTO that works in the other request reads of this one only that it has to leave it. */
const saysOnlyToLeave = (model: ModelServer, cto: string, one: Case, before: number) => {
  const told = model.requestsOf(cto).filter(({ at }) => at < before).flatMap(({ conversation }) => conversation.filter(({ kind }) => kind === "user").map(({ text }) => text))
  expect(told.flatMap((text) => [...text.matchAll(toldToLeave)].map(([, request]) => request))).toContain(one.request)
  const rest = told.map((text) => text.replace(toldToLeave, "")).join("\n")
  expect(rest).not.toContain(one.request)
  expect(rest).not.toContain(one.item)
  expect(rest).not.toContain(one.change)
}

/** The two requests at once. The first one has the limit, and was confirmed with it. */
const beginTwo = Effect.fnUntraced(function*(limit: object, more: Partial<typeof Providers.Encoded["providers"][number]> = {}) {
  const both = [first, second]
  const world = yield* makeWorld({ inside: outsideTemporary, records: { ...recordsOf(first), ...recordsOf(second) } })
  const model = yield* makeModelServer({
    sessions: [
      ...ctosOf(both, { general: ctoThatObeys(both) }),
      ...both.flatMap((one) => workersOf(one, join(world.project, "outside.txt")))
    ]
  })
  const files = yield* Files
  yield* withAnother(world)
  const its = { ...provider, ...more }
  yield* files.write(join(world.mstackHome, "providers.yaml"), printYaml({ format: "2.0", providers: [its] }))
  /** Both are confirmed, and the limit is in the first one from then on. */
  const start = Effect.gen(function*() {
    yield* confirm(world, second)
    yield* confirm(world, first)
    const path = `requests/${first.request}.md`
    const text = yield* world.git("show", `mstack/records:${path}`)
    yield* world.commitRecords({ [path]: `${text.replace("limit: null", `limit: ${JSON.stringify(limit)}`)}\n` }, "The limit of the owner")
  })
  return { world, model, start, providers: Effect.succeed([its as unknown as Provider]) }
})

const mergedOf = (one: Case) => Effect.flatMap(Store, (store) => store.waitFor(store.row("change", { name: one.change as never, state: "merged" })))
const isLimited = Effect.flatMap(Store, (store) => store.waitFor(Effect.map(store.rows("duty_state", { waits_for: "limit" }), (rows) => rows[0])))
const requestsAbout = (model: ModelServer, one: Case) => model.requests.filter(({ session }) => session === `writer/${one.change}` || session === `reviewer/${one.change}`)
/** By the hour of each request and not by what there is when a test looks, that on a busy computer is late. */
const onlyAfter = (model: ModelServer, end: number) => {
  expect(requestsAbout(model, first).filter(({ at }) => at < end)).toEqual([])
  expect(requestsAbout(model, second).filter(({ at }) => at < end)).not.toEqual([])
  saysOnlyToLeave(model, "general-cto", first, end)
  saysOnlyToLeave(model, "line-cto/web", first, end)
}
const hour = (millis: number) => new Date(millis).toISOString().slice(11, 16)

it.live("a request with a limit of hours stops at it and goes on after it, while the other one is done", () =>
  Effect.gen(function*() {
    const now = yield* Clock.currentTimeMillis
    const end = Math.floor(now / 60_000) * 60_000 + 120_000
    const { model, providers, start, world } = yield* beginTwo({ words: "ahora no", not_between: [hour(now - 60_000), hour(end)], time_zone: "UTC", until_used_percent: null })
    yield* Effect.gen(function*() {
      const store = yield* Store
      yield* start
      const dsh = yield* startDsh(world, model.url, undefined, { providers })
      yield* dsh.unlessItEnds(isLimited)
      yield* dsh.unlessItEnds(mergedOf(second))
      yield* dsh.unlessItEnds(mergedOf(first))
      onlyAfter(model, end)
      const opened = yield* store.row("change", { name: first.change as never })
      expect(Date.parse(opened!.opened_at)).toBeGreaterThanOrEqual(end)
      expect(yield* store.rows("outbox", { kind: "duty.escalated", subject: { not: "general-cto" } })).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 300_000)

it.live("a request with a share of the plan stops at it, and goes on when the week starts again although nobody else used the account", () =>
  Effect.gen(function*() {
    const resets = Math.floor((yield* Clock.currentTimeMillis) / 1000) * 1000 + 75_000
    const mail = "somebody@example.com"
    const codex = yield* makeCodex(signedInAs(mail, { secondary: { used: 60, resets: new Date(resets).toISOString() } }))
    const { model, providers, start, world } = yield* beginTwo(
      { words: "hasta la mitad", not_between: null, time_zone: "UTC", until_used_percent: 50 },
      { paid: "plan", left: { source: "codex-app-server", gives: ["percent"], needs: "a made-up Codex", version: "1" } }
    )
    const files = yield* Files
    const path = join(world.mstackHome, "accounts.yaml")
    const all = (yield* Effect.orDie(Effect.fromResult(parseYaml(yield* files.read(path))))) as typeof Accounts.Encoded
    yield* files.write(path, printYaml({ ...all, accounts: all.accounts.map((one) => one.id === "main" ? { ...one, ...identityOf(mail), quota_from: codex.folder } : one) }))
    yield* Effect.gen(function*() {
      const store = yield* Store
      const machine = yield* MachineStore
      yield* start
      const dsh = yield* startDsh(world, model.url, undefined, { providers, env: { PATH: `${codex.path}:${world.env["PATH"]}` } })
      yield* dsh.unlessItEnds(machine.waitFor(machine.row("account_window", { account: AccountId.make("main"), used_percent: 60 })))
      yield* codex.says(signedInAs(mail, { secondary: { used: 0, resets: new Date(resets + 7 * 24 * 3_600_000).toISOString() } }))
      yield* dsh.unlessItEnds(isLimited)
      yield* dsh.unlessItEnds(mergedOf(second))
      yield* dsh.unlessItEnds(mergedOf(first))
      onlyAfter(model, resets)
      const opened = yield* store.row("change", { name: first.change as never })
      expect(Date.parse(opened!.opened_at)).toBeGreaterThanOrEqual(resets)
      // It was read again as soon as it began
      expect(yield* machine.row("account_window", { account: AccountId.make("main"), window: "week" })).toMatchObject({ used_percent: 0 })
      expect(new Set(model.requests.map(({ credential }) => credential))).toEqual(new Set([keys.main]))
      expect(yield* store.rows("outbox", { kind: "duty.escalated", subject: { not: "general-cto" } })).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 300_000)
