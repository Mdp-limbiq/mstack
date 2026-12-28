import { Effect } from "effect"
import { Place } from "../program/place.ts"
import type { Project } from "../program/place.ts"
import { readOpened } from "../records/machine-files.ts"
import type { Opened } from "../records/machine-files.ts"
import { parseDutyId } from "../schema/duties.ts"
import { Misused } from "../schema/errors.ts"
import type { AccountId, ProviderId } from "../schema/ids.ts"
import type { Account, Provider } from "../schema/machine/index.ts"
import type { AccountStateRow, AccountWindowRow } from "../schema/tables/index.ts"
import { MachineStore } from "../services/store.ts"
import { providerNamed } from "./open.ts"
import { recordsOf, storeOf } from "./project-parts.ts"
import { newState } from "./state.ts"
import { accountAt, accountsOfTable } from "./who-uses.ts"
import type { Its } from "./who-uses.ts"

// What is left in each account that the project uses. It prints what is kept, and asks no provider: a role that runs it
// needs no key.

export interface Asked {
  readonly provider: ProviderId | undefined
  readonly account: AccountId | undefined
  readonly all: boolean
  readonly fresh: boolean
}

export interface WindowNow extends Omit<AccountWindowRow, "source"> {
  readonly provider: ProviderId
  /** Of a key: the most that the owner lets it spend in the month. */
  readonly cap: number | null
  readonly source: string | null
}

export interface UsedNow {
  readonly account: AccountId
  readonly state: AccountStateRow["state"]
  readonly roles: ReadonlyArray<{ readonly role: string; readonly sessions: number }>
  readonly waiting: number
}

interface InProject {
  readonly accounts: ReadonlyArray<Its>
  readonly sessions: ReadonlyArray<{ readonly account: AccountId; readonly role: string }>
  readonly waiting: ReadonlyArray<{ readonly account: AccountId; readonly address: string }>
}

const inProject = (opened: Opened, project: Project) =>
  Effect.scoped(Effect.gen(function*() {
    const store = yield* storeOf(project)
    const { value } = yield* (yield* recordsOf(project)).get("project")
    const sessions = yield* store.rows("session", { state: { not: "ended" } })
    const waits = yield* store.rows("duty_state", { waits_for: "account" })
    const its = waits.length === 0
      ? () => undefined
      : accountAt(opened, project.name, value, new Map((yield* store.rows("change")).map((one) => [one.name as string, one])))
    const addresses = [...new Set(waits.map(({ duty }) => parseDutyId(duty).address))]
    return {
      accounts: accountsOfTable(opened, project.name, value.header),
      sessions,
      waiting: addresses.flatMap((address) => {
        const account = its(address)?.account.id
        return account === undefined ? [] : [{ account, address: `${project.name} ${address}` }]
      })
    } satisfies InProject
  }))

const once = (all: ReadonlyArray<Its>) => all.filter(({ account }, at) => all.findIndex((one) => one.account.id === account.id) === at)

/** The ones that the projects use. The one that is asked for by its name is shown also when no role uses it. */
const chosen = Effect.fnUntraced(function*(opened: Opened, { account, provider }: Asked, used: ReadonlyArray<Its>) {
  if (provider === undefined) return used
  const its = yield* providerNamed(opened, provider)
  if (account === undefined) return used.filter((one) => one.account.provider === provider)
  const found = opened.accounts.accounts.find(({ id, provider: of }) => id === account && of === its.id)
  return found === undefined ? yield* new Misused({ says: `${provider} has no account ${account} here` }) : [{ account: found, provider: its }]
})

const nothing = { minutes: null, used_percent: null, amount: null, cap: null, currency: null, resets_at: null, read_at: null, source: null }

/** What nobody could read has its line too, that says why. */
const windowsOf = ({ id, monthly_usd, provider }: Account, its: Provider | undefined, rows: ReadonlyArray<AccountWindowRow>): ReadonlyArray<WindowNow> => {
  const read = rows.map((row): WindowNow => {
    const cap = row.source === "counted" ? monthly_usd ?? null : null
    const percent = row.used_percent ?? (cap !== null && cap > 0 && row.amount !== null ? (100 * row.amount) / cap : null)
    return { ...row, provider, cap, used_percent: percent }
  })
  if (rows.some(({ source }) => source !== "counted")) return read
  const why = its?.left == null ? its?.left_why ?? "nothing can read it" : "nobody read it yet"
  return [...read, { ...nothing, provider, account: id, window: its?.paid === "use" ? "balance" : "week", error: why }]
}

const waitsForAReading = "15 seconds"

/** Asks for a reading and waits for it. Whoever has the credentials reads, at most once a minute for each account. */
const askNow = Effect.fnUntraced(function*(accounts: ReadonlyArray<Its>) {
  const machine = yield* MachineStore
  const ids = accounts.filter(({ provider }) => provider?.left != null).map(({ account }) => account.id)
  if (ids.length === 0) return
  yield* machine.transaction((tx) =>
    Effect.forEach(ids, (account) =>
      Effect.flatMap(tx.row("account_state", { account }), (row) => tx.put("account_state", { ...(row ?? newState(account)), ask_at: tx.at })), { discard: true }))
  const isRead = Effect.map(machine.rows("account_state", { account: { in: ids }, ask_at: { not: null } }), (left) => (left.length === 0 ? true : undefined))
  yield* machine.waitFor(isRead).pipe(Effect.timeoutOrElse({ duration: waitsForAReading, orElse: () => Effect.void }))
})

export const accountStatus = Effect.fnUntraced(function*(asked: Asked) {
  const place = yield* Place
  const machine = yield* MachineStore
  const opened = yield* readOpened
  const projects = asked.all ? (yield* place.projects).filter(({ host }) => host === null) : [yield* place.project]
  const all = yield* Effect.forEach(projects, (project) => inProject(opened, project))
  const accounts = yield* chosen(opened, asked, once(all.flatMap((one) => one.accounts)))
  if (asked.fresh) yield* askNow(accounts)

  const sessions = all.flatMap((one) => one.sessions)
  const waiting = all.flatMap((one) => one.waiting)
  return (yield* Effect.forEach(accounts, ({ account, provider }) =>
    Effect.gen(function*() {
      const { id } = account
      const roles = Map.groupBy(sessions.filter((one) => one.account === id), ({ role }) => role)
      const now: UsedNow = {
        account: id,
        state: (yield* machine.row("account_state", { account: id }))?.state ?? "unknown",
        roles: [...roles].map(([role, its]) => ({ role, sessions: its.length })).sort((a, b) => b.sessions - a.sessions || (a.role < b.role ? -1 : 1)),
        waiting: waiting.filter((one) => one.account === id).length
      }
      // The short windows first, and what has no length after them
      const rows = [...yield* machine.rows("account_window", { account: id }, { order: ["window"] })].sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || 0)
      return [...windowsOf(account, provider, rows), now]
    }))).flat()
})
