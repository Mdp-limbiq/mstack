import { Array as Arr, Effect } from "effect"
import { randomUUID } from "node:crypto"
import { refuseKeys } from "../owner/check-text.ts"
import type { Call } from "../program/contract.ts"
import { Place } from "../program/place.ts"
import type { Project } from "../program/place.ts"
import { readOpened } from "../records/machine-files.ts"
import type { Opened } from "../records/machine-files.ts"
import { accountOf, activeAccounts, inUse, poolsOf } from "../records/opened.ts"
import { parseDutyId } from "../schema/duties.ts"
import { Misused, Refused, Unavailable } from "../schema/errors.ts"
import { ProjectName, Uuid } from "../schema/ids.ts"
import type { AccountId, PoolId, ProviderId, Time } from "../schema/ids.ts"
import type { Provider } from "../schema/machine/index.ts"
import { Credentials } from "../services/accounts.ts"
import type { ProjectStore } from "../services/store.ts"
import { whyNotKnown } from "./can-hold.ts"
import { holdAccounts, today } from "./file.ts"
import { choicesOf, finishAllUses, recordUse, withUse } from "./finish-use.ts"
import type { UsePlan } from "./finish-use.ts"
import { notThere, providerNamed } from "./open.ts"
import { recordsOf, storeOf } from "./project-parts.ts"
import { accountAt } from "./who-uses.ts"

// The owner changes the account of a provider by hand. No code of the supervisor imports this file.

export interface ToUse {
  readonly provider: ProviderId
  readonly account: AccountId
  readonly pool: PoolId | undefined
  readonly several: boolean
  /** In every project of this computer, and not only in this one. */
  readonly all: boolean
  readonly words: string | undefined
}

export type Used =
  | { readonly project: string; readonly provider: ProviderId; readonly pool?: PoolId; readonly account: AccountId; readonly identity: string; readonly since: Time | null }
  | { readonly project: string; readonly provider: ProviderId; readonly pool?: PoolId; readonly from: AccountId; readonly to: AccountId }
  | { readonly project: string; readonly address: string; readonly moves: "now" | "at turn end" }
  | { readonly project: string; readonly request: string; readonly says: string }

/** The ones whose store and records are here. A server has its own accounts. */
const projectsOf = (all: boolean) =>
  Effect.gen(function*() {
    const place = yield* Place
    return all ? (yield* place.projects).filter(({ host }) => host === null) : [yield* place.project]
  })

/** Only a project with the named pool or provider has a part in this order. */
const usesOf = (opened: Opened, projects: ReadonlyArray<Project>, { provider, account, pool, several }: ToUse) =>
  projects.flatMap((project) => {
    const name = ProjectName.make(project.name)
    const ids = pool === undefined ? [...inUse(opened, provider, [name])] :
      poolsOf(opened, name).filter((key) => key === pool).flatMap((key) => accountOf(opened, name, key)?.id ?? [])
    if (ids.length === 0) return []
    const from = ids.filter((id) => id !== account)
    // A lift or a pool choice matters even if no session needs a different account today.
    const change = several || from.length > 0 || (pool === undefined
      ? choicesOf(opened.accounts, name, provider).length > 0
      : opened.accounts.by_pool?.[name]?.[pool] !== account)
    return [{ project, name, from, change }]
  })

const accountNamed = ({ accounts: { accounts } }: Opened, id: AccountId) => {
  const found = accounts.find((one) => one.id === id)
  return found === undefined
    ? Effect.fail(new Misused({ says: `accounts.yaml has no ${id}. It has ${accounts.map((one) => one.id).join(", ") || "none"}` }))
    : Effect.succeed(found)
}

const refuse = (rule: string, says: string, satisfy: string) => new Refused({ rule, says, satisfy })

const tooManyAfter = (next: Opened, provider: Provider, to: AccountId, moved: ReadonlyArray<Project>) => {
  const limit = activeAccounts(next, provider)
  if (limit === null) return []
  const { id } = provider
  const names = new Set([...next.projects.projects, ...moved].map(({ name }) => name))
  if (inUse(next, id, names).size <= limit) return []
  const left = [...names].filter((name) => [...inUse(next, id, [name])].some((one) => one !== to))
  return [
    refuse(
      "too-many-accounts",
      `${id} allows ${limit} at once, and ${left.join(", ")} would go on with the old one`,
      "Give `--all` without `--pool` to move them together, or `--several` for the owner to lift the limit on this computer"
    )
  ]
}

/** What the owner chose has to be able to work, and only what is there can be chosen. */
const judge = Effect.fnUntraced(function*(opened: Opened, { account: id, provider: named, pool }: ToUse, moved: ReadonlyArray<Project>) {
  const provider = yield* providerNamed(opened, named)
  const account = yield* accountNamed(opened, id)
  if (account.provider !== provider.id) {
    return yield* refuse("other-provider", `${id} is an account of ${account.provider}, and not of ${provider.id}`, `Name one of ${provider.id}: the provider of a role is of its table`)
  }
  if (pool !== undefined) {
    const base = opened.accounts.pools[pool]
    if (base === undefined) return yield* new Misused({ says: `accounts.yaml has no pool ${pool}` })
    const its = yield* accountNamed(opened, base.account)
    if (its.provider !== named) return yield* refuse("other-provider", `the pool ${pool} uses ${its.provider}`, `Name an account of ${its.provider}`)
  }
  if (!(yield* (yield* Credentials).isThere(account))) {
    return yield* refuse("not-signed-in", `${id} is not signed in`, `The owner signs in first, with \`mstack account add ${provider.id}\``)
  }
  const missing = provider.consent.filter((consent) => account.consent?.[consent] === undefined)
  if (missing.length > 0) {
    return yield* refuse("no-consent", `${id} has no yes of the owner to ${missing.join(", ")}`, `The owner gives it in a terminal, with \`mstack account add ${provider.id}\``)
  }
  const [no] = notThere(opened, provider, moved.map(({ name }) => ProjectName.make(name)))
  if (no !== undefined) return yield* refuse(no.rule, no.says, "Change it only where the provider runs: the work of the other project needs another provider in its table")
  return provider
})

/** Who works with the accounts that are left, and when each one takes the new one. */
const movesOf = Effect.fnUntraced(function*(opened: Opened, project: Project, store: ProjectStore, { provider, account: to, pool }: ToUse) {
  const old = new Set(opened.accounts.accounts.filter((one) => one.provider === provider && one.id !== to).map(({ id }) => id))
  const sessions = yield* store.rows("session", { state: { not: "ended" } })
  const waiting = yield* store.rows("duty_state", { waits_for: "account" })
  const its = pool === undefined && waiting.length === 0 ? undefined : accountAt(
    opened, project.name, (yield* (yield* recordsOf(project)).get("project")).value,
    new Map((yield* store.rows("change")).map((one) => [one.name as string, one]))
  )
  const moves = new Map<string, "now" | "at turn end">()
  for (const { account, address, state } of sessions) {
    if (old.has(account) && (pool === undefined || its?.(address)?.pool === pool)) moves.set(address, state === "idle" ? "now" : "at turn end")
  }
  for (const { duty } of waiting) {
    const { address } = parseDutyId(duty)
    const row = its?.(address)
    if (row === undefined || (pool !== undefined && row.pool !== pool)) continue
    // One that never started has no session, and it begins with the new one
    if (!sessions.some((one) => one.address === address) && old.has(row.account.id)) moves.set(address, "now")
  }
  return [...moves].sort(([a], [b]) => (a < b ? -1 : 1)).map(([address, moves]) => ({ project: project.name, address, moves }))
})

/** The requests in which the owner put a share of the plan, when nobody can say what the new account used. They will stop. */
const stopsOf = Effect.fnUntraced(function*(project: Project, provider: Provider, to: AccountId) {
  const { id, paid } = provider
  if (paid !== "plan") return []
  const requests = (yield* (yield* recordsOf(project)).list("request")).filter(({ value: { header } }) =>
    header.limit?.until_used_percent != null && (header.state === "confirmed" || header.state === "taken"))
  if (requests.length === 0) return []
  const why = yield* whyNotKnown(to, provider)
  return why === undefined ? [] : requests.map((one) => ({
    project: project.name,
    request: one.id,
    says: `it has a limit by share of the plan of ${id}, and it stops: what ${to} used of its week cannot be read here (${why})`
  }))
})

interface Its {
  readonly project: Project
  readonly store: ProjectStore
}

/** In each project, before the file. If one cannot be written nothing changes, and the ones that were are closed. */
const intend = Effect.fnUntraced(function*(id: Uuid, plan: UsePlan, its: ReadonlyArray<Its>) {
  const at = new Map<string, Time>()
  for (const { project, store } of its) {
    yield* store.transaction((tx) => {
      at.set(project.name, tx.at)
      return tx.intend({ id, kind: "account", subject: plan.provider, data: plan as never })
    }).pipe(Effect.tapError(() => forget(id, its.filter((one) => at.has(one.project.name) && one.project !== project))))
  }
  return at
})
const forget = (id: Uuid, its: ReadonlyArray<Its>) =>
  Effect.forEach(its, ({ store }) => Effect.ignore(store.transaction((tx) => tx.settle(id))), { discard: true })

/** After the file: a project that fails holds no other, and its own recovery finishes it. */
const recordAll = Effect.fnUntraced(function*(id: Uuid, plan: UsePlan, its: ReadonlyArray<Its>, at: ReadonlyMap<string, Time>, call: Call, outputs: ReadonlyArray<Used>) {
  const here = yield* Effect.option((yield* Place).project)
  const left: Array<string> = []
  for (const { project, store } of its) {
    const isHere = here._tag === "Some" && here.value.name === project.name
    yield* recordUse(project, store, { id, at: at.get(project.name)! }, plan, isHere ? call.kept?.(...outputs) : undefined).pipe(
      Effect.catchIf((error) => error._tag !== "AlreadyKept", (error) => Effect.sync(() => void left.push(`${project.name} (${error.message})`)))
    )
  }
  if (left.length > 0) {
    return yield* new Unavailable({
      needs: left.join(", "),
      says: `the account is changed, and its record is not written there. The supervisor of that project finishes it when it starts, and this can be repeated`
    })
  }
})

export const useAccount = (toUse: ToUse, call: Call) =>
  Effect.scoped(Effect.gen(function*() {
    const { account: to, all, provider: named, pool, several, words } = toUse
    // The words of a lift go into the machine file before the decision log can check them.
    // With no words a person is at the keyboard: `onlyTheOwner` let nobody else come here
    const lifted = words?.trim() ? words : "The owner lifted it at their terminal"
    if (several) yield* refuseKeys(lifted)
    const projects = yield* projectsOf(all)
    const scope = pool === undefined ? {} : { pool }
    return yield* holdAccounts((file) =>
      Effect.gen(function*() {
        const opened = yield* finishAllUses(file, projects)
        const uses = usesOf(opened, projects, toUse)
        const moved = uses.map(({ project }) => project)
        const provider = yield* judge(opened, toUse, moved)
        if (uses.length === 0) {
          const where = projects.map(({ name }) => name).join(", ")
          return yield* new Misused({ says: pool === undefined
            ? `no pool of ${where} has an account of ${named}, so no role uses it`
            : `pool ${pool} is not open for ${where}` })
        }

        const changing = uses.filter(({ change }) => change)
        const parts = changing.map(({ name, from }) => ({ name, from: from.length > 0 ? from : [to] }))
        const plan: UsePlan | undefined = Arr.isReadonlyArrayNonEmpty(parts) ? {
          provider: named,
          to,
          ...scope,
          ...(several && { several: { words: lifted, day: yield* today } }),
          projects: parts,
          words: words?.trim() ? words : null
        } : undefined
        const next = plan === undefined ? opened : { ...opened, accounts: withUse(opened.accounts, plan) }
        const [no] = tooManyAfter(next, provider, to, moved)
        if (no !== undefined) return yield* no

        const same: ReadonlyArray<Used> = uses.filter(({ from }) => from.length === 0)
          .map(({ name }) => ({ project: name, provider: named, ...scope, from: to, to }))
        if (plan === undefined) return same
        const changes = yield* Effect.forEach(changing, (one) => Effect.map(storeOf(one.project), (store) => ({ ...one, store })))
        const said = yield* Effect.forEach(changes, ({ from, project, store }) =>
          Effect.gen(function*() {
            if (from.length === 0) return []
            const moved: ReadonlyArray<Used> = from.map((one) => ({ project: project.name, provider: named, ...scope, from: one, to }))
            return [...moved, ...yield* movesOf(opened, project, store, toUse), ...yield* stopsOf(project, provider, to)]
          }))
        const outputs = [...said.flat(), ...same]

        const id = Uuid.make(randomUUID())
        const at = yield* intend(id, plan, changes)
        yield* file.write(next.accounts).pipe(Effect.tapError(() => forget(id, changes)))
        yield* recordAll(id, plan, changes, at, call, outputs)
        return outputs
      }))
  }))

/** Each pool with its own choice has a row, even when another one uses the same account. */
export const accountsNow = (all: boolean) =>
  Effect.scoped(Effect.gen(function*() {
    const opened = yield* readOpened
    return (yield* Effect.forEach(yield* projectsOf(all), (project) =>
      Effect.gen(function*() {
        const store = yield* storeOf(project)
        const events = yield* store.rows("event", { kind: "account.used" }, { order: ["-seq"] })
        const name = ProjectName.make(project.name)
        const seen = new Set<AccountId>()
        const rows: Array<Used> = []
        for (const key of poolsOf(opened, name)) {
          const account = accountOf(opened, name, key)
          if (account === undefined) continue
          const pool = opened.accounts.by_pool?.[name]?.[key] === undefined ? undefined : key
          if (pool === undefined) {
            if (seen.has(account.id)) continue
            seen.add(account.id)
          }
          const last = events.find(({ subject, data }) => subject === account.provider && (data as { pool?: string }).pool === pool)
          rows.push({
            project: name,
            provider: account.provider,
            ...(pool !== undefined && { pool }),
            account: account.id,
            identity: account.identity ?? (account.key === undefined ? "-" : `key ${account.key.slice("file:".length)}`),
            since: last !== undefined && (last.data as { account?: string }).account === account.id ? last.at : null
          })
        }
        return rows
      }))).flat()
  }))
