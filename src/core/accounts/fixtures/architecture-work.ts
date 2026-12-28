import { Effect } from "effect"
import { architectureFile, researchFile } from "../../guidance/fixtures/facturas.ts"
import { AccountId, DatedId, Time, Uuid } from "../../schema/ids.ts"
import type { UsageRow } from "../../schema/tables/index.ts"
import { Store } from "../../services/store.ts"
import { session, works } from "./team.ts"

// An architecture of level 2 with an architect, two readings and three researchers, one of level 1 with a name that begins
// as the other one, and work of the same roles that is of none.

export const dates = DatedId.make("2026-12-20-dates")
export const datesAgain = DatedId.make("2026-12-20-dates-2")

export const architectureFiles: Readonly<Record<string, string>> = {
  ...architectureFile(dates, { kind: "target", level: 2, points: ["customer-key"] }),
  ...architectureFile(datesAgain),
  ...["zones", "clocks", "pdf"].reduce((all, name) => ({ ...all, ...researchFile(`2026-12-20-${name}`, `What of ${name}?`, { asked_by: `architect/${dates}` }) }), {}),
  ...researchFile("2026-12-20-prices", "What does it cost?", { asked_by: "line-cto/web" })
}

const uuid = (number: number) => Uuid.make(`00000000-0000-4000-8000-${String(number).padStart(12, "0")}`)

type Tokens = readonly [tokens_in: number, tokens_cached: number, tokens_written: number, tokens_out: number]
interface Work {
  readonly address: string
  /** One row for each. */
  readonly turns: ReadonlyArray<{ readonly day: string; readonly tokens: Tokens } & Partial<UsageRow>>
}

/** Each figure has its own digit, so a row that is counted twice, or not at all, shows. */
const work: ReadonlyArray<Work> = [
  {
    address: `architect/${dates}`,
    turns: [
      { day: "2026-12-21", tokens: [1, 1_000, 10, 2] },
      { day: "2026-12-22", tokens: [10, 10_000, 100, 20], turn: 2 as never },
      // Its scout, in the same turn
      { day: "2026-12-22", tokens: [100, 0, 0, 200], turn: 2 as never, purpose: "scout" }
    ]
  },
  // Two readings, each one in a session of its own at the same address
  { address: `reviewer/architecture/${dates}`, turns: [{ day: "2026-12-22", tokens: [1_000, 0, 0, 2_000], model: "model-b" }] },
  { address: `reviewer/architecture/${dates}`, turns: [{ day: "2026-12-22", tokens: [10_000, 0, 0, 20_000], model: "model-b" }] },
  { address: "researcher/2026-12-20-zones", turns: [{ day: "2026-12-22", tokens: [100_000, 0, 0, 200_000] }] },
  { address: "researcher/2026-12-20-clocks", turns: [{ day: "2026-12-22", tokens: [1_000_000, 0, 0, 2_000_000] }] },
  { address: "researcher/2026-12-20-pdf", turns: [{ day: "2026-12-22", tokens: [10_000_000, 0, 0, 20_000_000], searches: 3 }] },
  { address: `architect/${datesAgain}`, turns: [{ day: "2026-12-22", tokens: [7, 70, 700, 7_000] }] },
  // Of no architecture
  { address: "researcher/2026-12-20-prices", turns: [{ day: "2026-12-22", tokens: [5, 5, 5, 5] }] },
  { address: "reviewer/dates", turns: [{ day: "2026-12-22", tokens: [5, 5, 5, 5] }] },
  { address: "line-cto/web", turns: [{ day: "2026-12-22", tokens: [5, 5, 5, 5] }] }
]

/** Every session ended: what was used stays. */
export const worked = Effect.gen(function*() {
  const all = work.map(({ address, turns }, at) => ({ row: session(address, { id: uuid(700 + at), state: "ended" }), turns }))
  yield* works(...all.map(({ row }) => row))
  yield* (yield* Store).transaction((tx) =>
    Effect.forEach(all.flatMap(({ row, turns }) => turns.map((one) => ({ row, one }))), ({ one: { day, tokens, ...more }, row }) =>
      tx.insert("usage", {
        session: row.id,
        turn: 1 as never,
        purpose: "turn",
        account: AccountId.make("plan-1"),
        model: "model-a",
        role: row.role,
        change: row.change,
        tokens_in: tokens[0],
        tokens_cached: tokens[1],
        tokens_written: tokens[2],
        tokens_out: tokens[3],
        searches: 0,
        at: Time.make(`${day}T10:00:00.000Z`),
        ...more
      }), { discard: true }))
})
