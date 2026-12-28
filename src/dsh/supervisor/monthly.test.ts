import type { Context as Cordis } from "@deepseek-ai/cordis"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { rm } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { makeProjects } from "../../core/accounts/fixtures/projects.ts"
import { teamFiles } from "../../core/accounts/fixtures/team.ts"
import { keepMonth } from "../../core/accounts/index.ts"
import type { Key } from "../../core/accounts/index.ts"
import { setMonthly } from "../../core/accounts/fixtures/limit.ts"
import { answerDecision } from "../../core/owner/decisions.ts"
import { decisionHash, itemOf } from "../../core/owner/marks.ts"
import type { Call } from "../../core/program/contract.ts"
import { accounts as someAccounts } from "../../core/records/fixtures/machine.ts"
import { layerRecords } from "../../core/records/index.ts"
import { titleOf } from "../../core/schema/body.ts"
import { AccountId, Time } from "../../core/schema/ids.ts"
import { under } from "../../core/schema/records/record.ts"
import { Records } from "../../core/services/records.ts"
import { MachineStore, Store } from "../../core/services/store.ts"
import { layerStore } from "../../core/state/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import { Dsh } from "../roles/dsh.ts"
import { lookAtMonths } from "./fibers/monthly.ts"

const id = AccountId.make("key-1")
const key = { id, provider: "keys", monthly_usd: 40 } as unknown as Key
const pools = { ...someAccounts.pools, spare: { account: "key-1", projects: "all" as const } }
const accounts = someAccounts.accounts.map((one) => one.id === "key-1" ? { ...one, monthly_usd: 40 } : one)
const month = new Intl.DateTimeFormat("es", { month: "long", year: "numeric" }).format(new Date())

const warned: Array<string> = []

/** Two projects of a computer, whose reviewers work with the same key. `other` is the folder of the second one. */
const inTwo = <A, E, R>(
  body: (inOther: <B, F, S>(work: Effect.Effect<B, F, S>) => Effect.Effect<B, unknown, Exclude<S, Records | Store>>, other: string) => Effect.Effect<A, E, R>,
  opened: object = pools
) =>
  Effect.gen(function*() {
    const { layer, layerOfOther, two } = yield* makeProjects({ accounts: { accounts, pools: opened as typeof pools } }, { records: teamFiles(null) })
    warned.length = 0
    const dsh = Layer.succeed(Dsh, { logger: { error: () => {}, warn: (text: string) => void warned.push(text) } } as unknown as Cordis)
    const withOwn = (all: typeof layer) => Layer.mergeAll(layerRecords, layerStore, dsh).pipe(Layer.provideMerge(all))
    return yield* body((work) => Effect.provide(work, withOwn(layerOfOther), { local: true }) as never, two.project).pipe(Effect.provide(withOwn(layer)))
  }).pipe(Effect.scoped, Effect.provide(layerSystem))

const look = () => lookAtMonths({ mark: undefined })
/** The owner reads the question that waits and answers it. */
const answer = Effect.fnUntraced(function*(option: string, words: string) {
  const one = (yield* decisions).find(({ value }) => value.header.state === "asked")!
  const call: Call = { caller: { _tag: "Controller", tool: "claude", chat: "a" }, requestId: randomUUID() as never }
  yield* (yield* Store).transaction((tx) => tx.put("shown", { item: itemOf("decision", one.id), text_hash: decisionHash(one.value), at: tx.at }))
  yield* answerDecision({ decision: one.id as never, option, words }, call, Effect.void)
})
const decisions = Effect.flatMap(Records, (records) => records.list("decision"))
const notices = Effect.flatMap(Records, (records) => records.list("notice"))
const events = Effect.map(Effect.flatMap(Store, (store) => store.rows("event", { subject: id }, { order: ["seq"] })), (rows) => rows.map(({ data, kind }) => [kind, (data as { code?: string }).code]))

describe("what a key spends in its month", () => {
  it.live("at 80 % the owner has one notice, of one of the projects, and nothing before", () =>
    inTwo((inOther) =>
      Effect.gen(function*() {
        yield* keepMonth(key, { usd: 31 })
        yield* look()
        expect(yield* notices).toEqual([])
        yield* keepMonth(key, { usd: 1.5 })
        yield* look()
        yield* look()
        const [one, ...more] = yield* notices
        expect(more).toEqual([])
        expect(one!.value.header.kind).toBe("spending")
        expect(titleOf(one!.value)).toBe(`La clave «key-1» ya gastó el 81 % de su límite de ${month}`)
        expect(one!.value.before).toContain("Van USD 32,50 de los USD 40 que le pusiste por mes")
        yield* inOther(Effect.andThen(look(), Effect.map(notices, (all) => expect(all).toEqual([]))))
        expect(yield* decisions).toEqual([])
        expect(yield* events).toEqual([])
      })), 60_000)

  it.live("at the limit the owner has one question, with the amounts, and the project knows that the account ended", () =>
    inTwo((inOther) =>
      Effect.gen(function*() {
        yield* keepMonth(key, { usd: 40.12 })
        const seen = { mark: undefined }
        expect(yield* lookAtMonths(seen)).toBe(true)
        yield* lookAtMonths(seen)
        yield* look()
        yield* inOther(Effect.andThen(look(), Effect.map(decisions, (all) => expect(all).toEqual([]))))
        const [one, ...more] = yield* decisions
        expect(more).toEqual([])
        const { header } = one!.value
        // The way to another amount: nothing else sets it
        expect(under(one!.value, "Caso")).toContain("`mstack account limit key-1 <dólares>`")
        expect(header).toMatchObject({ kind: "money", state: "asked", asked_by: "supervisor" })
        expect(titleOf(one!.value)).toBe(`¿Se sube el límite de la clave «key-1», que ya gastó sus USD 40 de ${month}?`)
        expect(under(one!.value, "Caso")).toMatch(/ya van USD 40,12, sumando todos los proyectos.*Esperan estos roles: revisor\./s)
        // What it recommends spends nothing more
        expect(header.options).toEqual([
          { key: "A", text: expect.stringMatching(/^Dejarlo en USD 40: ese trabajo espera hasta el \d{4}-\d\d-01 00:00$/), cost: "nada", recommended: true },
          { key: "B", text: "Subirlo a USD 60 por mes", cost: "hasta USD 20 más cada mes", sets: { account: "key-1", monthly_usd: 60 } },
          { key: "C", text: "Subirlo a USD 80 por mes", cost: "hasta USD 40 más cada mes", sets: { account: "key-1", monthly_usd: 80 } }
        ])
        expect(yield* events).toEqual([["account.spent", "monthly_usd"]])
        expect(yield* (yield* Store).rows("outbox", { kind: "decision.asked" })).toHaveLength(1)
      })), 60_000)

  it.live("with the yes the limit goes up and the account opens at once, and when it ends again the owner is asked again", () =>
    inTwo(() =>
      Effect.gen(function*() {
        const machine = yield* MachineStore
        yield* keepMonth(key, { usd: 41 })
        yield* look()
        yield* answer("B", "sí, sube a 60")
        expect(yield* machine.row("account_state", { account: id })).toMatchObject({ state: "unknown", resets_at: null })
        yield* look()
        expect(yield* events).toEqual([["account.spent", "monthly_usd"], ["account.open", undefined]])

        yield* keepMonth({ ...key, monthly_usd: 60 }, { usd: 20 })
        yield* look()
        const [, second, ...more] = yield* decisions
        expect(more).toEqual([])
        expect(second!.value.header).toMatchObject({ state: "asked", options: [{}, { sets: { monthly_usd: 90 } }, { sets: { monthly_usd: 120 } }] })
      })), 60_000)

  it.live("a question whose limit or month is not the one of now is withdrawn, and leaves the inbox", () =>
    inTwo(() =>
      Effect.gen(function*() {
        yield* keepMonth(key, { usd: 41 })
        yield* look()
        // In a terminal, with no answer
        yield* setMonthly(id, 200)
        yield* look()
        expect((yield* decisions).map(({ value }) => value.header.state)).toEqual(["withdrawn"])

        yield* setMonthly(id, 40)
        yield* look()
        expect((yield* decisions).map(({ value }) => value.header.state).sort()).toEqual(["asked", "withdrawn"])
        // The month is over
        const machine = yield* MachineStore
        const over = Time.make(new Date(Date.now() - 1000).toISOString())
        yield* machine.transaction((tx) => Effect.andThen(tx.update("account_window", { account: id }, { resets_at: over }), tx.update("account_state", { account: id }, { resets_at: over })))
        yield* look()
        expect((yield* decisions).map(({ value }) => value.header.state)).toEqual(["withdrawn", "withdrawn"])
        expect(yield* machine.row("account_state", { account: id })).toMatchObject({ state: "unknown" })
      })), 60_000)

  it.live.each([
    ["its folder is not there", "."],
    ["it has no branch of records", ".git/refs/heads/mstack"],
    ["it is not a project of git", ".git"]
  ])("another project of the computer that cannot be read holds nobody, and it is said: %s", ([, gone]) =>
    inTwo((_, other) =>
      Effect.gen(function*() {
        yield* Effect.promise(() => rm(join(other, gone!), { recursive: true }))
        yield* keepMonth(key, { usd: 33 })
        expect(yield* look()).toBe(true)
        expect(yield* notices).toHaveLength(1)
        yield* keepMonth(key, { usd: 8 })
        expect(yield* look()).toBe(true)
        yield* look()
        expect((yield* decisions).map(({ value }) => value.header.state)).toEqual(["asked"])
        expect(warned[0]).toContain("the project otro cannot be read")
      })), 60_000)

  it.live("a role whose pool is not open any more holds no question", () =>
    inTwo(() =>
      Effect.gen(function*() {
        yield* keepMonth(key, { usd: 41 })
        yield* look()
        expect(yield* decisions).toHaveLength(1)
      }), { spare: pools.spare }), 60_000)

  it.live("the owner put it back where it was after the yes: they are asked again, and after a no they are not", () =>
    inTwo((inOther) =>
      Effect.gen(function*() {
        const states = Effect.map(decisions, (all) => all.map(({ value: { header } }) => [header.state, header.answer?.key, header.replaces !== undefined]).sort())
        yield* keepMonth(key, { usd: 41 })
        yield* look()
        yield* answer("B", "sí")
        yield* look()
        yield* setMonthly(id, 40)
        yield* look()
        yield* look()
        expect(yield* states).toEqual([["answered", "B", false], ["asked", undefined, true]])
        yield* answer("B", "sí, otra vez")
        yield* setMonthly(id, 40)
        // Whoever looks first asks, and the other one sees it
        yield* inOther(Effect.andThen(look(), Effect.map(decisions, (all) => expect(all).toHaveLength(1))))
        yield* look()
        expect(yield* states).toHaveLength(2)
        yield* inOther(answer("A", "no, déjalo"))
        yield* look()
        yield* inOther(Effect.andThen(look(), Effect.map(decisions, (all) => expect(all).toHaveLength(1))))
        expect(yield* states).toHaveLength(2)
      })), 60_000)

  it.live("an answer that is halfway is not asked again: its limit is still not in the file", () =>
    inTwo(() =>
      Effect.gen(function*() {
        yield* keepMonth(key, { usd: 41 })
        yield* look()
        const [one] = yield* decisions
        yield* answer("B", "sí")
        yield* setMonthly(id, 40)
        yield* (yield* Store).transaction((tx) => tx.intend({ kind: "answer", subject: one!.id, data: {} }))
        yield* look()
        expect(yield* decisions).toHaveLength(1)
      })), 60_000)

  it.live("the first amount is over what is spent already", () =>
    inTwo(() =>
      Effect.gen(function*() {
        yield* keepMonth(key, { usd: 75 })
        yield* look()
        const [one] = yield* decisions
        expect(one!.value.header.options).toMatchObject([{}, { sets: { monthly_usd: 80 } }, { sets: { monthly_usd: 100 } }])
      })), 60_000)
})
