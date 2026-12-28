import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import type { Call } from "../program/contract.ts"
import { Place } from "../program/place.ts"
import type { Project } from "../program/place.ts"
import { readOpened } from "../records/machine-files.ts"
import type { Opened } from "../records/machine-files.ts"
import { accountOf, inUse, poolsOf } from "../records/opened.ts"
import { parseDutyId } from "../schema/duties.ts"
import { Misused, Refused, Unavailable } from "../schema/errors.ts"
import { ProjectName, Uuid } from "../schema/ids.ts"
import type { AccountId, ProviderId, Time } from "../schema/ids.ts"
import type { Account, Provider } from "../schema/machine/index.ts"
import { Credentials } from "../services/accounts.ts"
import type { ProjectStore } from "../services/store.ts"
import { whyNotKnown } from "./can-hold.ts"
import { holdAccounts } from "./file.ts"
import { finishAllUses, recordUse, withUse } from "./finish-use.ts"
import type { UsePlan } from "./finish-use.ts"
import { notThere, providerNamed } from "./open.ts"
import { recordsOf, storeOf } from "./project-parts.ts"
import { accountAt } from "./who-uses.ts"

// The owner changes the account of a provider by hand. No code of the supervisor imports this file.

export interface ToUse {
  readonly provider: ProviderId
  readonly account: AccountId
  /** In every project of this computer, and not only in this one. */
  readonly all: boolean
  readonly words: string | undefined
}

export type Used =
  | { readonly project: string; readonly provider: ProviderId; readonly account: AccountId; readonly identity: string; readonly since: Time | null }
  | { readonly project: string; readonly provider: ProviderId; readonly from: AccountId; readonly to: AccountId }
  | { readonly project: string; readonly address: string; readonly moves: "now" | "at turn end" }
  | { readonly project: string; readonly request: string; readonly says: string }

/** The ones whose store and records are here. A server has its own accounts. */
const projectsOf = (all: boolean) =>
  Effect.gen(function*() {
    const place = yield* Place
    return all ? (yield* place.projects).filter(({ host }) => host === null) : [yield* place.project]
  })

/** The accounts of a provider that a project uses now, in the order of its pools. */
const accountsFor = (opened: Opened, project: Project, provider: ProviderId): ReadonlyArray<Account> => {
  const all = poolsOf(opened, project.name).flatMap((pool) => accountOf(opened, project.name, pool) ?? [])
  return all.filter((one, at) => one.provider === provider && all.findIndex(({ id }) => id === one.id) === at)
}

const accountNamed = ({ accounts: { accounts } }: Opened, id: AccountId) => {
  const found = accounts.find((one) => one.id === id)
  return found === undefined
    ? Effect.fail(new Misused({ says: `accounts.yaml has no ${id}. It has ${accounts.map((one) => one.id).join(", ") || "none"}` }))
    : Effect.succeed(found)
}

const refuse = (rule: string, says: string, satisfy: string) => new Refused({ rule, says, satisfy })

const tooManyAfter = (now: Opened, next: Opened, { active_accounts, id }: Provider, to: AccountId, moved: ReadonlyArray<Project>) => {
  if (active_accounts === null) return []
  const others = now.projects.projects.map(({ name }) => name).filter((name) => !moved.some((one) => one.name === name))
  if (inUse(next, id, [...others, ...moved.map(({ name }) => name)]).size <= active_accounts) return []
  const left = others.filter((name) => [...inUse(next, id, [name])].some((one) => one !== to))
  return [
    refuse(
      "too-many-accounts",
      `${id} allows ${active_accounts} at once, and ${left.join(", ")} would go on with the old one`,
      "Give `--all`, and the projects of this computer move together"
    )
  ]
}

/** What the owner chose has to be able to work, and only what is there can be chosen. */
const judge = Effect.fnUntraced(function*(opened: Opened, { account: id, provider: named }: ToUse, moved: ReadonlyArray<Project>) {
  const provider = yield* providerNamed(opened, named)
  const account = yield* accountNamed(opened, id)
  if (account.provider !== provider.id) {
    return yield* refuse("other-provider", `${id} is an account of ${account.provider}, and not of ${provider.id}`, `Name one of ${provider.id}: the provider of a role is of its table`)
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
const movesOf = Effect.fnUntraced(function*(opened: Opened, project: Project, store: ProjectStore, provider: ProviderId, to: AccountId) {
  const old = new Set(opened.accounts.accounts.filter((one) => one.provider === provider && one.id !== to).map(({ id }) => id))
  const sessions = yield* store.rows("session", { state: { not: "ended" } })
  const moves = new Map<string, "now" | "at turn end">()
  for (const { account, address, state } of sessions) {
    if (old.has(account)) moves.set(address, state === "idle" ? "now" : "at turn end")
  }
  const waiting = yield* store.rows("duty_state", { waits_for: "account" })
  if (waiting.length > 0) {
    const changes = new Map((yield* store.rows("change")).map((one) => [one.name as string, one]))
    const its = accountAt(opened, project.name, (yield* (yield* recordsOf(project)).get("project")).value, changes)
    for (const { duty } of waiting) {
      const { address } = parseDutyId(duty)
      const account = its(address)?.account.id
      // One that never started has no session, and it begins with the new one
      if (!sessions.some((one) => one.address === address) && account !== undefined && old.has(account)) moves.set(address, "now")
    }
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
  readonly from: ReadonlyArray<AccountId>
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
    const { account: to, all, provider: named, words } = toUse
    const projects = yield* projectsOf(all)
    const stores = yield* Effect.forEach(projects, (project) => Effect.map(storeOf(project), (store) => ({ project, store })))
    return yield* holdAccounts((file) =>
      Effect.gen(function*() {
        const opened = yield* finishAllUses(file, projects)
        const uses = stores.map((one) => ({ ...one, from: accountsFor(opened, one.project, named).map(({ id }) => id) }))
        const its = uses.filter(({ from }) => from.length > 0)
        const provider = yield* judge(opened, toUse, its.map(({ project }) => project))
        if (its.length === 0) {
          return yield* new Misused({ says: `no pool of ${projects.map(({ name }) => name).join(", ")} has an account of ${named}, so no role uses it` })
        }
        const plan: UsePlan = {
          provider: named,
          to,
          projects: its.map(({ from, project }) => ({ name: ProjectName.make(project.name), from })) as never,
          words: words === undefined || words.trim() === "" ? null : words.trim()
        }
        const next = { ...opened, accounts: withUse(opened.accounts, plan) }
        const [no] = tooManyAfter(opened, next, provider, to, its.map(({ project }) => project))
        if (no !== undefined) return yield* no

        const changes = its.filter(({ from }) => from.some((one) => one !== to))
        const same: ReadonlyArray<Used> = its.filter((one) => !changes.includes(one)).map(({ project }) => ({ project: project.name, provider: named, from: to, to }))
        if (changes.length === 0) return same
        const planned: UsePlan = {
          ...plan,
          projects: changes.map(({ from, project }) => ({ name: ProjectName.make(project.name), from: from.filter((one) => one !== to) })) as never
        }
        const said = yield* Effect.forEach(changes, ({ from, project, store }) =>
          Effect.gen(function*() {
            const old = from.filter((one) => one !== to)
            const moved: ReadonlyArray<Used> = old.map((one) => ({ project: project.name, provider: named, from: one, to }))
            return [...moved, ...yield* movesOf(opened, project, store, named, to), ...yield* stopsOf(project, provider, to)]
          }))
        const outputs = [...said.flat(), ...same]

        const id = Uuid.make(randomUUID())
        const at = yield* intend(id, planned, changes)
        yield* file.write(withUse(opened.accounts, planned)).pipe(Effect.tapError(() => forget(id, changes)))
        yield* recordAll(id, planned, changes, at, call, outputs)
        return outputs
      }))
  }))

/** Which account each provider uses, and since when the owner has it so. It changes nothing. */
export const accountsNow = (all: boolean) =>
  Effect.scoped(Effect.gen(function*() {
    const opened = yield* readOpened
    return (yield* Effect.forEach(yield* projectsOf(all), (project) =>
      Effect.gen(function*() {
        const store = yield* storeOf(project)
        const providers = opened.providers.map(({ id }) => ({ id, accounts: accountsFor(opened, project, id) }))
        return yield* Effect.forEach(providers.flatMap(({ id, accounts }) => accounts.map((account) => ({ id, account }))), ({ account, id }) =>
          Effect.gen(function*() {
            const events = yield* store.rows("event", { kind: "account.used", subject: id }, { order: ["-seq"], limit: 1 })
            const last = events.find(({ data }) => (data as { readonly account?: string }).account === account.id)
            return {
              project: project.name,
              provider: id,
              account: account.id,
              identity: account.identity ?? (account.key === undefined ? "-" : `key ${account.key.slice("file:".length)}`),
              since: last?.at ?? null
            } satisfies Used
          }))
      }))).flat()
  }))
