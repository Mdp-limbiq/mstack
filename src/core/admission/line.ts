import { Effect, Option, Schema } from "effect"
import { PriorityClass, WaitsFor } from "../schema/duties.ts"
import { AccountId, ProjectName, Time } from "../schema/ids.ts"
import type { Uuid } from "../schema/ids.ts"
import { SlotPurpose } from "../schema/tables/slot.ts"
import type { SlotRow } from "../schema/tables/index.ts"
import type { MachineTables, Reads, Writes } from "../services/store.ts"
import type { Asker, Kind } from "./ask.ts"
import { defaults } from "../settings.ts"
import { classAfter } from "./rules.ts"

// Who has a place and who waits for one, in the store of the computer.
//
// `slot` and `waiting` do not say of which account a session is, and a row of `waiting` stays when its process dies. So what
// they lack is in leases, that end by themselves:
//
//   admission/turn/<account>/<slot>                        a session of this account, that calls its model or rests
//   admission/wait/<purpose>/<account>/<project>/<asker>   one that waits. It says so again while it does
//                                                          <asker>: the address of a turn, and for the rest any name
//   admission/got/<purpose>/<account>/<project>            when this project got its last place
//
// Only this file knows it.

const root = "admission"
/** There is no account with this name. */
const none = "-"

/** The last grant time is reconstructed from expiry, so all projects use the same duration. */
const lease = defaults.admission.lease_hours * 3_600_000

export const timeAt = (millis: number) => Time.make(new Date(millis).toISOString())

/** `change`: it needs no place yet, but one that does not fit is said as the others are. */
export type WaitingPurpose = SlotPurpose | "change"

const Said = Schema.fromJsonString(Schema.Struct({
  class: PriorityClass,
  promote_minutes: Schema.optionalKey(Schema.Number),
  budget: Schema.optionalKey(Schema.Number),
  since: Time,
  /** The memory that it would reserve, in MiB. */
  weight: Schema.Number,
  unblocks: Schema.optionalKey(Schema.Number),
  order: Schema.optionalKey(Schema.Number),
  /** Of a product: the ports of the one that it is compared with. */
  beside: Schema.optionalKey(Schema.Number),
  waits_for: WaitsFor,
  says: Schema.String
}))
type Said = typeof Said.Type
const readSaid = Schema.decodeUnknownOption(Said)
const writeSaid = Schema.encodeSync(Said)

export interface Waiting extends Omit<Asker, "purpose">, Said {
  readonly purpose: WaitingPurpose
  readonly asker: string
  readonly name: string
  readonly until: number
}

export interface Turn {
  readonly name: string
  readonly account: AccountId
  readonly slot: string
  /** It waits inside a tool of mstack, and calls no model. */
  readonly rests: boolean
}

export interface Got extends Pick<Kind, "account"> {
  readonly purpose: SlotPurpose
  readonly project: ProjectName
  readonly at: number
}

/** All that the store of the computer says of its places, at one moment. */
export interface Line {
  readonly now: number
  readonly slots: ReadonlyArray<SlotRow>
  readonly turns: ReadonlyArray<Turn>
  readonly waiting: ReadonlyArray<Waiting>
  readonly got: ReadonlyArray<Got>
  /** The names of the ones that ended by their hour. */
  readonly over: ReadonlyArray<string>
}

const accountIn = (word: string): AccountId | null => word === none ? null : AccountId.make(word)
const pathOf = (purpose: WaitingPurpose, account: AccountId | null, project: ProjectName) => `${purpose}/${account ?? none}/${project}`

/** Fewer rows than anybody would notice: one for each session, for each one that waits and for each project. */
export const readLine = Effect.fnUntraced(function*(reads: Reads<MachineTables>, now: number) {
  const turns: Array<Turn> = []
  const waiting: Array<Waiting> = []
  const got: Array<Got> = []
  const over: Array<string> = []
  const slots = yield* reads.rows("slot")
  const known = new Set<string>(slots.map(({ id }) => id))
  for (const { expires_at, holder, name } of yield* reads.rows("lease")) {
    const [first, what, ...words] = name.split("/")
    if (first !== root) continue
    const until = Date.parse(expires_at)
    if (until <= now) {
      over.push(name)
    } else if (what === "turn") {
      const [account = "", slot = ""] = words
      if (known.has(slot)) turns.push({ name, account: AccountId.make(account), slot, rests: holder === "rests" })
      else over.push(name)
    } else {
      // The address of a turn has a bar too
      const [purpose = "", account = "", project = "", ...asker] = words
      const its = { purpose: purpose as SlotPurpose, account: accountIn(account), project: ProjectName.make(project) }
      if (what === "got") {
        got.push({ ...its, at: until - lease })
        continue
      }
      const said = Option.getOrUndefined(readSaid(holder))
      if (said !== undefined) waiting.push({ ...its, ...said, asker: asker.join("/"), name, until })
    }
  }
  return { now, slots, turns, waiting, got, over } satisfies Line
})

export const isOf = ({ account, purpose }: { readonly purpose: WaitingPurpose; readonly account: AccountId | null }) =>
  (one: { readonly purpose: WaitingPurpose; readonly account: AccountId | null }) => one.purpose === purpose && one.account === account

// ---------------------------------------------------------------- the order

/**
 * First the class, that goes up with the wait. In the same one, the project that got a place longest ago, so they take
 * turns. Then what unblocks most items, then the order of the backlog, and then who asked before.
 */
const compare = ({ got, now }: Line) => (a: Asker, b: Asker): number => {
  const classOf = (one: Asker) => classAfter(one.class, now - Date.parse(one.since), one.promote_minutes)
  const lastOf = (one: Asker) => got.find((its) => isOf(one)(its) && its.project === one.project)?.at ?? 0
  // Two with none: `Infinity - Infinity` is no number, and counts as equal
  const orderOf = ({ order = Infinity }: Asker) => order
  return classOf(a) - classOf(b) || lastOf(a) - lastOf(b) || (b.unblocks ?? 0) - (a.unblocks ?? 0) || orderOf(a) - orderOf(b) ||
    Date.parse(a.since) - Date.parse(b.since) || (a.project < b.project ? -1 : a.project > b.project ? 1 : 0)
}

/** One that waits for a place. A new change waits for none. */
export type Stands = Waiting & Asker

/** Who goes before this one, among the ones that `holds` says. */
export const before = (line: Line, asker: Asker, name: string | undefined, holds: (one: Stands) => boolean): Stands | undefined => {
  const order = compare(line)
  return line.waiting
    .filter((one): one is Stands => one.purpose !== "change" && one.name !== name)
    .filter((one) => order(one, asker) < 0 && holds(one))
    .sort(order)[0]
}

// ---------------------------------------------------------------- what is written

/** What `waiting` says of a project: one row for each purpose, with the first of the ones that wait. */
const keepRow = Effect.fnUntraced(function*(tx: Writes<MachineTables>, project: ProjectName, purpose: WaitingPurpose, now: ReadonlyArray<Pick<Waiting, "purpose" | "project" | "class" | "since">>) {
  if (purpose === "change") return
  const its = now.filter((one) => one.project === project && one.purpose === purpose)
  if (its.length === 0) return void (yield* tx.remove("waiting", { project, purpose }))
  const first = Math.min(...its.map((one) => one.class)) as PriorityClass
  const [since] = its.map((one) => one.since).sort()
  yield* tx.put("waiting", { project, purpose, class: first, since: since! })
})

/** Whoever died while it waited holds nobody, and its row goes too. */
export const removeOver = Effect.fnUntraced(function*(tx: Writes<MachineTables>, line: Line) {
  if (line.over.length === 0) return
  yield* tx.remove("lease", { name: { in: line.over } })
  for (const name of line.over) {
    const [, what, purpose, , project] = name.split("/")
    if (what === "wait") yield* keepRow(tx, project as ProjectName, purpose as WaitingPurpose, line.waiting)
  }
})

export const waitName = ({ account, project, purpose }: { readonly purpose: WaitingPurpose; readonly account: AccountId | null; readonly project: ProjectName }, asker: string) =>
  `${root}/wait/${pathOf(purpose, account, project)}/${asker}`

/** Says that it waits, and why. The same reason is not written each time. */
export const enter = Effect.fnUntraced(function*(tx: Writes<MachineTables>, line: Line, name: string, said: Said, rules = defaults.admission) {
  const { now, waiting } = line
  const known = waiting.find((one) => one.name === name)
  const holder = writeSaid(said)
  if (known !== undefined && writeSaid(known) === holder && known.until - now > rules.renew_seconds * 1000) return
  const [, , purpose, account, project] = name.split("/")
  const one = { purpose: purpose as WaitingPurpose, account: accountIn(account!), project: project as ProjectName, ...said }
  yield* tx.put("lease", { name, holder, expires_at: timeAt(now + rules.wait_seconds * 1000) })
  yield* keepRow(tx, one.project, one.purpose, [...waiting.filter((other) => other.name !== name), one])
})

export const leave = Effect.fnUntraced(function*(tx: Writes<MachineTables>, line: Line, name: string) {
  if ((yield* tx.remove("lease", { name })) === 0) return
  const [, , purpose, , project] = name.split("/")
  yield* keepRow(tx, project as ProjectName, purpose as WaitingPurpose, line.waiting.filter((other) => other.name !== name))
})

/** So that the next place is of another project. */
export const noteGot = (tx: Writes<MachineTables>, { now }: Line, { account, project, purpose }: Kind & Pick<Asker, "project">) =>
  tx.put("lease", { name: `${root}/got/${pathOf(purpose, account, project)}`, holder: project, expires_at: timeAt(now + lease) })

export const turnName = (account: AccountId, slot: Uuid) => `${root}/turn/${account}/${slot}`
/** Even the longest time before a turn is flagged is shorter than this lease. */
export const keepTurn = (tx: Writes<MachineTables>, now: number, name: string, rests: boolean) =>
  tx.put("lease", { name, holder: rests ? "rests" : "calls its model", expires_at: timeAt(now + lease) })
export const removeTurnsOf = (tx: Writes<MachineTables>, { turns }: Pick<Line, "turns">, slots: ReadonlySet<string>) =>
  tx.remove("lease", { name: { in: turns.filter(({ slot }) => slots.has(slot)).map(({ name }) => name) } })
