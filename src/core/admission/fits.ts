import type { WaitsFor } from "../schema/duties.ts"
import type { AccountStateRow } from "../schema/tables/index.ts"
import type { LoadNow, MemoryNow } from "../services/platform.ts"
import type { Asker } from "./ask.ts"
import { before, isOf } from "./line.ts"
import type { Line, Stands } from "./line.ts"
import { defaults } from "../settings.ts"
import type { Limits } from "./rules.ts"
import { budgetOf, classAfter, isLoaded, mostRuns } from "./rules.ts"

// Whether one that asks may start now, with all that there is in the computer.

export interface Want extends Asker {
  /** The memory that it reserves, in MiB. */
  readonly weight: number
  /** Of a run of the checks: how much of the CPU it takes, and for the others 0. */
  readonly runs: number
  readonly quick?: true
  /** Of a product: the ports of the one that it is compared with. */
  readonly beside?: number
}

export interface Held {
  readonly waits_for: WaitsFor
  readonly says: string
}

/** What each place takes, all that the memory asks of them. */
interface Slots {
  readonly slots: ReadonlyArray<Pick<Line["slots"][number], "purpose" | "weight"> & { readonly port_base?: number | null }>
}

const held = (waits_for: WaitsFor, says: string): Held => ({ waits_for, says })
const minutes = (millis: number) => `${Math.max(1, Math.ceil(millis / 60_000))} min`

const reserved = ({ slots }: Slots) => slots.reduce((sum, { weight }) => sum + weight, 0)

/** The CPU: one run always may start, and each other one only when the computer has something left for it. */
const forCpu = ({ got, now, slots }: Line, { quick, runs }: Want, load: LoadNow, rules: Limits): Held | undefined => {
  const running = slots.filter(({ purpose }) => purpose === "check")
  if (running.length === 0) return undefined
  const names = [...new Set(running.map(({ project }) => project))].sort().join(" and ")
  const most = mostRuns(load, rules)
  const betweenStarts = rules.start_seconds * 1000
  if (running.length + runs > most) return held("check slot", `the checks of ${names} are running, and this computer takes ${most} at once`)
  const last = Math.max(...got.filter(({ purpose }) => purpose === "check").map(({ at }) => at), ...running.map(({ at }) => Date.parse(at)))
  if (now - last < betweenStarts) return held("check slot", `the checks of ${names} are running, and another run starts ${minutes(betweenStarts - (now - last))} after the last one`)
  if (!quick && isLoaded(load, rules)) return held("check slot", `the checks of ${names} are running, and the load of the computer is over ${Math.floor(load.cores * rules.load_per_core)}`)
  return undefined
}

// What waits for room waits for something that ends by itself: a turn, or a run of the checks. A product does not. It ends
// with its change, and a change ends with its turns and its checks, so neither of those waits for the room of a product: they
// would wait for each other. When the computer is really short of memory, the products are the first that stop.

const isRun = ({ purpose }: { readonly purpose: string }) => purpose === "check"
const isTurn = ({ purpose }: { readonly purpose: string }) => purpose === "session"
/** The products, and a simulator: they last as long as what they are of. */
const staysOn = (one: { readonly purpose: string }) => !isRun(one) && !isTurn(one)

const withoutRuns = (line: Line): Line => ({ ...line, slots: line.slots.filter((one) => !isRun(one)) })

/** The memory. What no wait would make room for starts, however much it takes: the first run, and the first product. */
const forMemory = ({ slots }: Slots, { beside, purpose, weight }: Pick<Want, "purpose" | "weight" | "beside">, memory: MemoryNow, budget = budgetOf(memory)): Held | undefined => {
  if (memory.pressure === "high") return held("memory", "the computer is short of memory")
  const runs = slots.some(isRun)
  if (purpose === "check" && !runs) return undefined
  // A Mac in normal use says it
  if (memory.pressure === "some" && (purpose === "check" || purpose === "serve" && (runs || slots.some((one) => one.purpose === "serve" && (beside === undefined || one.port_base !== beside))))) {
    return held("memory", "the computer has little memory left, and another one is running")
  }
  if (purpose === "serve" && slots.every(isTurn)) return undefined
  const sum = reserved({ slots: purpose === "session" ? slots.filter(isTurn) : slots })
  return sum + weight <= budget ? undefined : held("memory", `${sum} MiB of ${budget} are reserved, and it needs ${weight}`)
}

export interface OneMore {
  /** Of its checks. */
  readonly weight: number
  readonly ofSession: number
  /** How many its project has now. */
  readonly open: number
}

/**
 * Whether another change fits: a writer and a reviewer at once, and its checks when it is their turn. A project with none
 * open may have one, and where no product runs there is nothing to wait for: its checks will run, as `forMemory` says.
 */
export const forChange = (line: Line, memory: MemoryNow, { ofSession, open, weight }: OneMore, rules = defaults.admission): Held | undefined => {
  if (memory.pressure === "high") return held("memory", "the computer is short of memory")
  const { slots } = withoutRuns(line)
  if (open === 0 || !slots.some(staysOn)) return undefined
  const sum = reserved({ slots })
  const budget = budgetOf(memory, rules)
  const needs = weight + 2 * ofSession
  return sum + needs <= budget ? undefined : held("memory", `${sum} MiB of ${budget} are reserved, and with its checks it needs ${needs}`)
}

/** The ones that call their model now. One that waits inside a tool of mstack for its checks is not among them. */
export const busyOf = ({ turns }: Pick<Line, "turns">, account: string) => turns.filter((one) => one.account === account && !one.rests).length

const forAccount = (line: Line, { account }: Want, state: AccountStateRow | undefined): Held | undefined => {
  if (account === null) return undefined
  const places = Math.max(1, state?.places ?? 1)
  const busy = busyOf(line, account)
  return busy < places ? undefined : held("account", `${account} has ${busy} at work, and it takes ${places} at once`)
}

const ofLine: Readonly<Record<Asker["purpose"], WaitsFor>> = { session: "account", check: "check slot", serve: "memory", device: "memory" }

export interface Now {
  readonly memory: MemoryNow
  readonly load: LoadNow
  readonly account: AccountStateRow | undefined
}

/**
 * Whether one that waits holds this one, if it goes before. One that waits for the end of a product holds nobody: that
 * product may need the one that would be held.
 */
const mayHold = (line: Line, want: Want, memory: MemoryNow) => (one: Stands): boolean => {
  const rest = withoutRuns(line)
  if (forMemory(rest, one, memory, one.budget) !== undefined) return false
  // The turns of one project are given in the order of its duties, that knows more than their class. One that went up for
  // its wait goes before the ones that come each time, though
  if (isOf(want)(one)) return !isTurn(want) || one.project !== want.project || classAfter(one.class, line.now - Date.parse(one.since), one.promote_minutes) < one.class
  // The next run would take the memory that the last one left for a product, and the one after it too
  return isRun(want) && one.purpose === "serve" && forMemory({ slots: [...rest.slots, want] }, one, memory, one.budget) !== undefined
}

/** What holds it, or undefined when it may start. `name`: its own place in the line, if it has one. */
export const holds = (line: Line, want: Want, name: string | undefined, { account, load, memory }: Now, rules = defaults.admission): Held | undefined => {
  const its = forMemory(line, want, memory, budgetOf(memory, rules)) ?? (isRun(want) ? forCpu(line, want, load, rules) : forAccount(line, want, account))
  if (its !== undefined) return its
  const other = before(line, want, name, mayHold(line, want, memory))
  if (other === undefined) return undefined
  if (other.purpose !== want.purpose) return held("memory", `a product of ${other.project} goes first`)
  return held(ofLine[want.purpose], other.project === want.project ? "another one of this project goes first" : `it is the turn of ${other.project}`)
}
