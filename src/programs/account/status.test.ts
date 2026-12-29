import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Redacted } from "effect"
import { dirname } from "node:path"
import { pass, setClock, someDay } from "../../../test/support/clock.ts"
import { defaultProject } from "../../../test/support/world.ts"
import { Home, layerMachine } from "../../core/accounts/fixtures/computer.ts"
import type { Machine } from "../../core/accounts/fixtures/computer.ts"
import { makeProjects } from "../../core/accounts/fixtures/projects.ts"
import { change, layerTeam, opens, session, teamFiles, thatIsRead, week, works } from "../../core/accounts/fixtures/team.ts"
import { identityOf, layerAccounts, storeOf } from "../../core/accounts/index.ts"
import type { Caller } from "../../core/program/caller.ts"
import { findPlace } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import { dutyId } from "../../core/schema/duties.ts"
import { sha256 } from "../../core/schema/hash.ts"
import { Address } from "../../core/schema/address.ts"
import { AccountId, Time } from "../../core/schema/ids.ts"
import { Accounts, Credentials } from "../../core/services/accounts.ts"
import { MachineStore, Store } from "../../core/services/store.ts"
import { balanceIs } from "../../dsh/accounts/fixtures/balance.ts"
import { makeCodex, signedInAs } from "../../dsh/accounts/fixtures/codex.ts"
import { layerCredentials } from "../../dsh/accounts/store.ts"
import { layerSystem } from "../../platform/layer.ts"
import { act, read } from "../owner-side/fixtures/desk.ts"
import { statusTable } from "./status-table.ts"
import type { Line } from "./status-table.ts"
import status from "./status.ts"

const writer: Caller = { _tag: "Role", role: "writer", address: "writer/dates", session: "s-1" }
const plan1 = AccountId.make("plan-1")
const saved = ["plan-1", "plan-2", "key-1", "key-2", "small-1"]

const outside = (mstackHome: string) => findPlace({ folder: "/tmp", project: undefined, env: { HOME: dirname(mstackHome) } })

const waits = (subject: string, address: string) =>
  Effect.flatMap(Store, (store) => store.transaction((tx) =>
    tx.insert("duty_state", {
      duty: dutyId({ kind: "write", subject: subject as never, address: Address.make(address) }), revision: sha256(subject), since: tx.at, given: 0, attempt: 0,
      waits_for: "account", waits_since: tx.at, passed_to: null
    })))

describe("account status", () => {
  it.effect("each window of the accounts that the project uses, who uses them and who waits, and no other account", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* opens(change("dates", null), change("pdf", null))
      yield* works(session("writer/dates"), session("writer/pdf", { state: "busy" }), session("reviewer/dates", { account: AccountId.make("key-1") }), session("writer/old", { state: "ended" }))
      yield* waits("dates", "writer/dates")
      yield* waits("pdf", "writer/pdf")
      yield* week(62)
      yield* week(100, { window: "5 h", minutes: 300, resets_at: Time.make("2026-12-23T14:00:00.000Z") })
      // Another piece counts it, against the limit of the owner
      yield* week(0, { account: AccountId.make("key-1"), window: "month", minutes: null, used_percent: null, amount: 5, currency: "USD", source: "counted", resets_at: Time.make("2027-01-01T00:00:00.000Z") })
      yield* (yield* MachineStore).transaction((tx) => tx.put("account_state", { account: plan1, state: "spent", places: 1, resets_at: null, next_try_at: null, seen_at: null, ask_at: null }))

      const all = yield* act(status, "only", {}, { caller: writer })
      assert.deepStrictEqual(all.map((one) => [one["account"], one["state"] ?? one["window"]]), [
        ["plan-1", "5 h"], ["plan-1", "week"], ["plan-1", "spent"], ["key-1", "month"], ["key-1", "balance"], ["key-1", "unknown"]
      ])
      assert.deepStrictEqual(all[2], {
        account: "plan-1", state: "spent", window: "5 h", left_percent: 0, resets_at: "2026-12-23T14:00:00.000Z",
        used_by: ["general-cto", "infrastructure-cto", "line-cto", "writer"].map((role) => ({ project: "facturas", role })),
        roles: [{ role: "writer", sessions: 2 }], waiting: 2
      })
      assert.deepInclude(all[3], { used_percent: 25, left_percent: 75, amount: 5, cap: 20, source: "counted" })
      assert.deepInclude(all[4], { used_percent: null, left_percent: null, amount: null, source: null, error: "Nothing can be read" })
      assert.deepInclude(all[5], { window: "month", left_percent: 75, resets_at: "2027-01-01T00:00:00.000Z", used_by: [{ project: "facturas", role: "reviewer" }] })
      assert.notInclude(JSON.stringify(all) + (yield* read(status, "only", {}, { caller: writer })), "plan-2")

      const key = yield* act(status, "only", { provider: "keys" }, { caller: writer })
      assert.deepStrictEqual([...new Set(key.map(({ account }) => account))], ["key-1"])
      // Whoever names one that nobody uses, sees it
      assert.deepInclude((yield* act(status, "only", { provider: "plan", account: "plan-2" }, { caller: writer }))[0], { account: "plan-2", window: "week", error: "nobody read it yet" })
      assert.include(yield* read(status, "only", { provider: "small" }, { caller: writer }), "No role uses an account of it here.")
      for (const given of [{ provider: "nobody" }, { provider: "plan", account: "plan-9" }, { provider: "plan", account: "key-1" }]) {
        const error = yield* Effect.flip(act(status, "only", given, { caller: writer }))
        assert.strictEqual((error as { readonly _tag: string })._tag, "Misused")
      }
    }).pipe(Effect.provide(layerTeam(teamFiles(null)))))

  it.effect("--fresh asks for a reading, and waits for it no more than 15 seconds", () =>
    Effect.gen(function*() {
      yield* setClock()
      const machine = yield* MachineStore
      const asked = machine.waitFor(machine.row("account_state", { account: plan1, ask_at: { not: null } }))
      const first = yield* Effect.forkChild(act(status, "only", { fresh: true }, { caller: writer }))
      assert.strictEqual((yield* asked).ask_at, someDay)
      yield* week(7)
      yield* machine.transaction((tx) => tx.update("account_state", { account: plan1 }, { ask_at: null }))
      assert.deepInclude((yield* Fiber.join(first))[0], { used_percent: 7 })

      const second = yield* Effect.forkChild(act(status, "only", { fresh: true }, { caller: writer }))
      yield* asked
      yield* pass("14 seconds")
      assert.isUndefined(second.pollUnsafe())
      yield* pass("1 second")
      // What there is, with its hour
      assert.deepInclude((yield* Fiber.join(second))[0], { used_percent: 7, read_at: someDay })
    }).pipe(Effect.provide(layerTeam(teamFiles(null)))))

  it.effect("a failed reading keeps the last percentage with its hour and the reason", () =>
    Effect.gen(function*() {
      yield* week(3, { error: "the reader did not answer" })
      const [window, now] = yield* act(status, "only", { provider: "plan" }, { caller: writer })
      assert.deepInclude(window, { used_percent: 3, left_percent: 97, read_at: someDay, error: "the reader did not answer" })
      assert.deepInclude(now, { window: "week", left_percent: 97 })
      const text = yield* read(status, "only", { provider: "plan" }, { caller: writer })
      assert.match(text, /week \* +97% +.* ago/)
      assert.include(text, "not read: plan-1, the reader did not answer")
    }).pipe(Effect.provide(layerTeam(teamFiles(null)))))

  it.effect("--all includes unused accounts with the reason for a missing reading and skips remote projects", () =>
    Effect.gen(function*() {
      const rows = yield* act(status, "only", { all: true }, { caller: writer })
      assert.deepStrictEqual(rows.filter((one) => "state" in one).map(({ account }) => account), saved)
      const [window, now] = rows.filter(({ account }) => account === "plan-2")
      assert.deepInclude(window, { left_percent: null, read_at: null, error: "nobody read it yet" })
      assert.deepInclude(now, { window: null, left_percent: null, resets_at: null, used_by: [], roles: [] })
    }).pipe(Effect.provide(layerTeam(teamFiles(null), { projects: [
      { name: "facturas", path: "/facturas", host: null, controller: null },
      { name: "otro", path: "/otro", host: "server", controller: null }
    ] }))))

  it.effect("outside a project it shows every saved account even before the first project", () =>
    Effect.gen(function*() {
      const { mstackHome } = yield* Home
      const rows = yield* act(status, "only", {}).pipe(Effect.provideServiceEffect(Place, outside(mstackHome)))
      assert.deepStrictEqual(rows.filter((one) => "state" in one).map(({ account }) => account), saved)
    }).pipe(Effect.provide(layerMachine({ projects: [] }))))

  it.live("--all: of all the projects of the computer, each account once", () =>
    Effect.gen(function*() {
      const { layer, mstackHome, projects } = yield* makeProjects()
      yield* Effect.gen(function*() {
        for (const project of projects) {
          yield* Effect.scoped(Effect.flatMap(storeOf(project), (store) => store.transaction((tx) => tx.insert("session", session("general-cto")))))
        }
        const roles = (rows: ReadonlyArray<Record<string, unknown>>) => rows.flatMap(({ account, roles }) => (roles === undefined ? [] : [[account, roles]]))
        const all = yield* act(status, "only", { all: true }, { caller: writer })
        assert.deepStrictEqual(roles(all), saved.map((id) => [id, id === "plan-1" ? [{ role: "general-cto", sessions: 2 }] : []]))
        assert.deepStrictEqual(all.find((one) => one["account"] === "plan-1" && "state" in one)?.["used_by"],
          projects.flatMap(({ name }) => Object.keys(defaultProject.roles).map((role) => ({ project: name, role }))))
        assert.deepStrictEqual(roles(yield* act(status, "only", {}, { caller: writer })), [["plan-1", [{ role: "general-cto", sessions: 1 }]]])
        assert.deepStrictEqual(yield* act(status, "only", {}).pipe(Effect.provideServiceEffect(Place, outside(mstackHome))), all)
      }).pipe(Effect.provide(layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
})

describe("with the two sources, that are stand-ins", () => {
  const mail = "bruno@example.com"
  const secret = "a-made-up-key"
  const left = (source: string, gives: string) => ({ source, gives: [gives] as const, needs: "it", version: "1" })
  const machine = (quota_from: string): Machine => ({
    providers: [{ ...thatIsRead[0]!, left: left("codex-app-server", "percent") }, { ...thatIsRead[1]!, left: left("deepseek-balance", "balance") }],
    accounts: {
      accounts: [{ id: "plan-1", provider: "plan", ...identityOf(mail), quota_from }, { id: "key-1", provider: "keys", key: "file:key-1", monthly_usd: 20 }],
      pools: { main: { account: "plan-1", projects: "all" }, spare: { account: "key-1", projects: "all" } }
    }
  })
  const reset = { short: "2099-12-23T14:00:00.000Z", week: "2099-12-27T10:00:00.000Z" }
  const both = { primary: { used: 100, resets: reset.short }, secondary: { used: 62, resets: reset.week } }
  const readBoth = Effect.gen(function*() {
    const accounts = yield* Accounts
    yield* accounts.readLeft(plan1)
    yield* accounts.readLeft(AccountId.make("key-1"))
  })
  /** In the two formats, and with nothing in any of them that says who it is. */
  const said = Effect.gen(function*() {
    const rows = yield* act(status, "only", {}, { caller: writer })
    const text = yield* read(status, "only", {}, { caller: writer })
    assert.notMatch(JSON.stringify(rows) + text, /@|tok-|sha256|secret|made-up/)
    return { rows, text }
  })
  const layerOf = (folder: string) =>
    layerAccounts.pipe(Layer.provideMerge(layerCredentials), Layer.provideMerge(layerTeam(teamFiles(null), machine(folder))))
  const keep = Effect.flatMap(Credentials, (all) => all.keep({ id: "key-1", provider: "keys", key: "file:key-1" } as never, { secret: Redacted.make(secret), renew_at: null }))

  it.live("percent, reset and balance are the ones that they gave, and what fails later keeps its figure with the reason", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex(signedInAs(mail, both))
      yield* Effect.gen(function*() {
        yield* keep
        yield* Effect.scoped(Effect.andThen(balanceIs(200, { is_available: true, balance_infos: [{ currency: "USD", total_balance: "18.40" }] }), readBoth))
        const { rows, text } = yield* said
        const figures = rows.flatMap(({ amount, currency, error, resets_at, state, used_percent, window }) => (state === undefined ? [[window, used_percent, amount, currency, resets_at, error]] : []))
        assert.deepStrictEqual(figures, [
          ["5 h", 100, null, null, reset.short, null],
          ["week", 62, null, null, reset.week, null],
          ["saved resets", null, 1, null, null, null],
          ["balance", null, 18.4, "USD", null, null]
        ])
        assert.match(text, /plan +plan-1 +5 h \* +0%/)
        assert.include(text, "18.40 USD left")
        assert.match(text, /^ +saved resets +- +1 left /m)
        assert.notInclude(text, "not read")

        yield* codex.says(signedInAs("berta@example.com", both))
        yield* Effect.scoped(Effect.andThen(balanceIs(500, `down, and the key is ${secret}`), readBoth))
        const later = yield* said
        assert.match(later.text, /plan +plan-1 +5 h \* +0%/)
        assert.match(later.text, /^not read: plan-1, .*an account that is not plan-1/m)
        assert.match(later.text, /^not read: key-1, .*answered with 500/m)
      }).pipe(Effect.provide(layerOf(codex.folder)))
    }).pipe(Effect.scoped, Effect.provide(layerTeam({}))), 30_000)

  it.live("one that never could be read has a line with the reason, and code 0", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex(signedInAs("berta@example.com", both))
      yield* Effect.gen(function*() {
        yield* readBoth
        const { text } = yield* said
        assert.match(text, /plan +plan-1 +\S+ +\? +- +-/)
        assert.match(text, /^not read: plan-1, .*an account that is not plan-1/m)
        assert.match(text, /^not read: key-1, .*has no key/m)
      }).pipe(Effect.provide(layerOf(codex.folder)))
    }).pipe(Effect.scoped, Effect.provide(layerTeam({}))), 30_000)
})

it("the table shows balances, limits, quota waits and unread accounts", () => {
  const now = Date.parse("2026-12-23T12:00:00.000Z")
  const row = (more: object) => ({
    minutes: null, used_percent: null, left_percent: null, amount: null, cap: null, currency: null, resets_at: null, read_at: null, source: "a-reader", error: null, ...more
  })
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
  const month = { window: "month", source: "counted", currency: "USD", resets_at: "2027-01-01T00:00:00.000Z" }
  const lines = [
    row({ provider: "chatgpt-plan", account: "plan-1", window: "5 h", used_percent: 100, left_percent: 0, resets_at: "2026-12-23T14:00:00.000Z", read_at: ago(2) }),
    row({ provider: "chatgpt-plan", account: "plan-1", window: "week", used_percent: 62, left_percent: 38, resets_at: "2026-12-27T10:00:00.000Z", read_at: ago(2) }),
    { account: "plan-1", state: "spent", window: "5 h", roles: [{ role: "writer", sessions: 3 }, { role: "reviewer", sessions: 2 }], waiting: 5,
      used_by: [{ project: "facturas", role: "writer" }, { project: "facturas", role: "reviewer" }, { project: "otro", role: "writer" }] },
    row({ provider: "deepseek-key", account: "key-1", window: "balance", amount: 18.4, currency: "USD", read_at: ago(9) }),
    row({ provider: "deepseek-key", account: "key-1", ...month, used_percent: 31, left_percent: 69, amount: 12.4, cap: 40 }),
    { account: "key-1", state: "open", window: "month", used_by: [{ project: "otro", role: "researcher" }], roles: [{ role: "researcher", sessions: 1 }], waiting: 0 },
    row({ provider: "google-key", account: "key-2", ...month, used_percent: 8, left_percent: 92, amount: 1.6, cap: 20 }),
    row({ provider: "google-key", account: "key-2", window: "balance", source: null, error: "what is left: only in the page of AI Studio" }),
    { account: "key-2", state: "open", window: "month", used_by: [{ project: "facturas", role: "architect" }], roles: [{ role: "architect", sessions: 1 }], waiting: 0 }
  ] as unknown as ReadonlyArray<Line>
  assert.strictEqual(statusTable(lines, now, "UTC"), [
    "provider      account  window   left  resets          read       used by",
    "chatgpt-plan  plan-1   5 h *    0%    today 14:00     2 min ago  facturas (writer, reviewer), otro (writer) (waiting for quota: 5)",
    "                       week     38%   Sun 27 10:00    2 min ago",
    "deepseek-key  key-1    balance  -     18.40 USD left  9 min ago  otro (researcher)",
    "                       month *  69%   Fri 1 Jan       counted    12.40 of 40 USD",
    "google-key    key-2    month *  92%   Fri 1 Jan       counted    1.60 of 20 USD, facturas (architect)",
    "                       balance  ?     -               -",
    "not read: key-2, what is left: only in the page of AI Studio"
  ].join("\n"))
})
