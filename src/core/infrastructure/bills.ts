import { Effect, Schema } from "effect"
import { Amount } from "../schema/ids.ts"
import { billRows, Month } from "../schema/records/bill.ts"
import type { Bill } from "../schema/records/bill.ts"
import type { ArchitectureStage } from "../schema/records/architecture-stage.ts"
import { Records } from "../services/records.ts"
import { eventId } from "./events.ts"
import type { InfraEvent } from "./events.ts"
import { Moment } from "./evidence.ts"
import type { EvidenceFile } from "./evidence.ts"
import { nameFromOutside, ProviderName } from "./outside.ts"
import { infrastructureCto } from "./route.ts"

// What each provider asks for a month, against what the stage of today says that it costs.

const Line = Schema.Struct({
  at: Moment,
  provider: ProviderName,
  month: Month,
  amount: Amount,
  currency: Schema.String.pipe(Schema.check(Schema.isPattern(/^[A-Z]{3}$/, { expected: "a currency, such as USD" })))
})

export const billsFile: EvidenceFile<typeof Line.Type, Bill> = {
  name: "bills.ndjson",
  one: "a bill",
  form: `{"at": "<time with its zone>", "provider": "<as the cost of the stage names it>", "month": "2027-01", "amount": <number>, "currency": "USD"}`,
  line: Line,
  keep: (one) => one,
  written: billRows.print
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

interface AgainstStage {
  readonly bill: Bill
  /** What the stage says for a month. Nothing for a provider that it does not name, and undefined when it is in another currency. */
  readonly expected: number | undefined
}

/** The month that goes on, and the one before: its last amount may come when the next one started. */
const mostMonths = 2

/** The last months of each provider, as the last bill of each one has it. */
const lastBills = (all: ReadonlyArray<Bill>): ReadonlyArray<Bill> =>
  [...Map.groupBy(all, ({ currency, provider }) => `${provider.toLowerCase()}\t${currency}`).values()].flatMap((its) => {
    const months = Map.groupBy(its.toSorted((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)), ({ month }) => month)
    return [...months.keys()].toSorted().slice(-mostMonths).map((month) => months.get(month)!.at(-1)!)
  })

const against = (cost: ArchitectureStage["cost"], bill: Bill): AgainstStage => {
  const its = cost.filter(({ provider }) => same(provider, bill.provider))
  const inIts = its.filter(({ currency }) => same(currency, bill.currency))
  return { bill, expected: its.length > 0 && inIts.length === 0 ? undefined : inIts.reduce((sum, { monthly }) => sum + monthly, 0) }
}

/** None while the project is in no stage: nothing says what it should cost. */
const billsNow = Effect.gen(function*() {
  const records = yield* Records
  const stage = (yield* records.find("architecture-target"))?.value.header.stage ?? null
  const its = stage === null ? undefined : yield* records.find("architecture-stage", stage)
  if (its === undefined) return undefined
  return { stage: its.id, bills: lastBills(yield* records.bills).map((bill) => against(its.value.header.cost, bill)) }
})

/** Once for each month, and again when the bill is two, four and eight times the cost: a month that goes on can cost much more. */
const timesOver = (amount: number, expected: number) => Math.max(0, Math.floor(Math.log2(amount / Math.max(expected, 1))))

export const eventsOfBills = Effect.map(billsNow, (now) =>
  (now?.bills ?? []).flatMap(({ bill: { amount, currency, month, provider }, expected }): ReadonlyArray<InfraEvent> =>
    expected === undefined || amount <= expected ? [] : [{
      kind: "spend.over",
      id: eventId("spend.over", provider.toLowerCase(), { month, currency, over: timesOver(amount, expected) }),
      subject: nameFromOutside(provider),
      facts: { month, bill: amount, expected, currency }
    }]))

/** The ones that nobody can compare. Once for each provider and currency in a stage. */
export const flagsOfBills = Effect.map(billsNow, (now) =>
  (now?.bills ?? []).flatMap(({ bill: { amount, currency, month, provider }, expected }) =>
    expected !== undefined ? [] : [{
      facts: ["infrastructure", "bill", now!.stage, provider.toLowerCase(), currency],
      subject: now!.stage,
      to: infrastructureCto,
      text: `The bill of ${nameFromOutside(provider)} for ${month} is of ${amount} ${currency}, and the cost of the stage \`${now!.stage}\` for that provider is in another currency. ` +
        `They are not compared, so nobody would be told that it passed. Ask for the stage again with its cost in ${currency}, or correct the job that writes \`bills.ndjson\`.`
    }]))
