import { Clock, Effect } from "effect"
import { joined, lengthOf } from "../figures/spans.ts"
import { readOpened } from "../records/machine-files.ts"
import type { Opened } from "../records/machine-files.ts"
import { roleOf } from "../schema/address.ts"
import { parseDutyId } from "../schema/duties.ts"
import type { EventData } from "../schema/events.ts"
import { Positive } from "../schema/ids.ts"
import type { ModelPrice, Provider } from "../schema/machine/index.ts"
import type { UsageRow } from "../schema/tables/index.ts"
import { Store } from "../services/store.ts"
import { byArchitecture } from "./by-architecture.ts"
import { costOfRequest } from "./monthly.ts"

// What was used, by role, by model or by architecture, with its cost at public prices. For a plan the cost is only a way to compare.

const figures = ["tokens_in", "tokens_cached", "tokens_written", "tokens_out", "searches"] as const
type Used = Readonly<Record<(typeof figures)[number], number>>

export interface ReportRow extends Used {
  readonly role: string | null
  readonly model: string | null
  readonly usd: number | null
  readonly changes?: number
  readonly first_reviews_passed?: number
  readonly first_reviews?: number
  readonly hours_waited?: number
  readonly architecture?: string
  /** Null, as the level, when its record cannot be read. */
  readonly architecture_kind?: string | null
  readonly level?: number | null
  readonly sessions?: number
}

const round = (value: number, digits: number) => Number(value.toFixed(digits))

const sumOf = (rows: ReadonlyArray<Used>): Used =>
  Object.fromEntries(figures.map((figure) => [figure, rows.reduce((sum, one) => sum + one[figure], 0)])) as Used

/** What a model costs with a provider. */
interface Priced {
  readonly price: ModelPrice
  /** Of each search. */
  readonly search: number
}

/**
 * As the month of a key counts it, of each row by itself. A row has all the requests of a turn and not how long each one was,
 * so when one of them may have passed a tier, it takes the price of that tier. Null when the model has no price.
 */
const costOf = (rows: ReadonlyArray<Used>, priced: Priced | undefined): number | null =>
  priced === undefined ? null : rows.reduce((sum, { searches, tokens_cached, tokens_in, tokens_out, tokens_written }) => {
    const used = { in: tokens_in, cached: tokens_cached, written: tokens_written, out: tokens_out }
    const longest = Math.min(tokens_in + tokens_cached + tokens_written, priced.price.window ?? Infinity)
    return sum + costOfRequest(used, priced.price, longest) + searches * priced.search
  }, 0)

/** By model: the first provider that has a price for it. */
type Prices = ReadonlyMap<string, Priced>

const pricesOf = (providers: ReadonlyArray<Provider>): Prices => {
  const all = providers.flatMap(({ prices, search }) =>
    Object.entries(prices ?? {}).map(([model, price]) => [model, { price, search: search === false ? 0 : search.usd }] as const))
  return new Map(all.filter(([model], at) => all.findIndex(([other]) => other === model) === at))
}

/** The ones whose models some account of this computer has, with a plan or with a key. The catalogue has too many others to compare with. */
const reachedHere = ({ accounts, providers }: Opened) => {
  const open = providers.filter(({ id }) => accounts.accounts.some(({ provider }) => provider === id))
  return providers.filter(({ reached_by }) => open.some((one) => one.reached_by.provider === reached_by.provider))
}

/** What it cost with the account that it used. A plan has no prices, and the ones of the same model with a key say what it would have cost. */
const costsWith = ({ accounts, providers }: Pick<Opened, "accounts" | "providers">, prices: Prices) => {
  const own = new Map(accounts.accounts.map(({ id, provider }) => [id as string, pricesOf(providers.filter((one) => one.id === provider))]))
  return (rows: ReadonlyArray<UsageRow>): number | null => {
    const costs = [...Map.groupBy(rows, ({ account, model }) => `${account} ${model}`).values()].map((its) => {
      const { account, model } = its[0]!
      return costOf(its, own.get(account)?.get(model) ?? prices.get(model))
    })
    return costs.every((one) => one !== null) ? round(costs.reduce((sum, one) => sum + one, 0), 4) : null
  }
}
type CostOf = ReturnType<typeof costsWith>

/** The hours in which something of each role waited for quota. Two things of one address that wait together are one wait. */
const hoursWaited = Effect.gen(function*() {
  const store = yield* Store
  const now = yield* Clock.currentTimeMillis
  const over = (yield* store.rows("event", { kind: "duty.waited" })).flatMap(({ at, data }) => {
    const { duty, seconds, waits_for } = data as EventData["duty.waited"]
    const to = Date.parse(at)
    return waits_for === "account" ? [{ address: parseDutyId(duty).address, from: to - seconds * 1000, to }] : []
  })
  const still = (yield* store.rows("duty_state", { waits_for: "account" })).flatMap(({ duty, waits_since }) =>
    waits_since === null ? [] : [{ address: parseDutyId(duty).address, from: Date.parse(waits_since), to: now }])
  const hours = new Map<string, number>()
  for (const [address, spans] of Map.groupBy([...over, ...still], (one) => one.address)) {
    const role = roleOf(address)
    hours.set(role, (hours.get(role) ?? 0) + lengthOf(joined(spans)) / 3_600_000)
  }
  return hours
})

const byRole = Effect.fnUntraced(function*(usage: ReadonlyArray<UsageRow>, prices: Prices, cost: CostOf, waits: boolean) {
  const waited = waits ? yield* hoursWaited : new Map<string, number>()
  const ofRole = Map.groupBy(usage, ({ role }) => role as string)
  return [...new Set([...ofRole.keys(), ...waited.keys()])].sort().flatMap((role): ReadonlyArray<ReportRow> => {
    const its = ofRole.get(role) ?? []
    const used = sumOf(its)
    return [
      { role, model: null, ...used, usd: cost(its), ...(waits ? { hours_waited: round(waited.get(role) ?? 0, 2) } : {}) },
      ...(its.length === 0 ? [] : [...prices].map(([model, price]) => {
        const usd = costOf(its, price)
        return { role, model, ...used, usd: usd === null ? null : round(usd, 4) }
      }))
    ]
  })
})

/** The changes and the first reviews are of the model that wrote them. */
const byModel = Effect.fnUntraced(function*(usage: ReadonlyArray<UsageRow>, cost: CostOf) {
  const store = yield* Store
  const passed = new Map<string, boolean>()
  const reviews = yield* store.rows("review", { subject_kind: "change", round: Positive.make(1), state: { in: ["passed", "failed"] } }, { order: ["at"] })
  for (const { state, subject } of reviews) if (!passed.has(subject)) passed.set(subject, state === "passed")

  return [...Map.groupBy(usage, ({ model }) => model as string)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([model, its]): ReportRow => {
    const changes = new Set(its.flatMap(({ change, role }) => change !== null && role === "writer" ? [change] : []))
    const reviewed = [...changes].filter((name) => passed.has(name))
    return {
      role: null,
      model,
      ...sumOf(its),
      usd: cost(its),
      changes: changes.size,
      first_reviews_passed: reviewed.filter((name) => passed.get(name)).length,
      first_reviews: reviewed.length
    }
  })
})

export const accountReport = Effect.fnUntraced(function*({ by, waits }: { readonly by: "role" | "model"; readonly waits: boolean }) {
  const usage = yield* (yield* Store).rows("usage")
  const opened = yield* readOpened
  const cost = costsWith(opened, pricesOf(opened.providers))
  return by === "role" ? yield* byRole(usage, pricesOf(reachedHere(opened)), cost, waits) : yield* byModel(usage, cost)
})

/** Apart, because only this one reads the records. */
export const architectureReport = Effect.gen(function*() {
  const usage = yield* (yield* Store).rows("usage")
  const opened = yield* readOpened
  const rows: ReadonlyArray<ReportRow> = yield* byArchitecture(usage, costsWith(opened, pricesOf(opened.providers)))
  return rows
})
