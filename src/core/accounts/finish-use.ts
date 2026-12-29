import { Effect, Schema } from "effect"
import { Place } from "../program/place.ts"
import type { Project } from "../program/place.ts"
import type { Opened } from "../records/machine-files.ts"
import { Unavailable } from "../schema/errors.ts"
import { AccountId, PoolId, ProjectName, ProviderId, Text } from "../schema/ids.ts"
import type { Time, Uuid } from "../schema/ids.ts"
import { Lift } from "../schema/machine/index.ts"
import type { Accounts } from "../schema/machine/index.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import type { KeptCall } from "../services/call-log.ts"
import type { ProjectStore } from "../services/store.ts"
import { holdAccounts } from "./file.ts"
import type { AccountsFile } from "./file.ts"
import { finishLimit, isLimit } from "./finish-limit.ts"
import { recordsOf, storeOf } from "./project-parts.ts"

// How a change of account ends. The file, the record and the store are
// three places, so an intent in each project says all of it before the first one is written. What decides nothing is here,
// because the recovery of the supervisor needs it, and the supervisor never changes an account.

export const UsePlan = Schema.Struct({
  provider: ProviderId,
  to: AccountId,
  pool: Schema.optionalKey(PoolId),
  several: Schema.optionalKey(Lift),
  /** All the projects that change with this order, with what each one used. The file has all of them or none. */
  projects: Schema.NonEmptyArray(Schema.Struct({ name: ProjectName, from: Schema.Array(AccountId) })),
  /** What the owner wrote in the chat. Null: they were at their keyboard. */
  words: Schema.NullOr(Text)
})
export type UsePlan = typeof UsePlan.Type

/** A provider-wide choice clears even a pool that already uses the chosen account. */
export const choicesOf = (file: Accounts, project: ProjectName, provider: ProviderId) =>
  Object.entries(file.by_pool?.[project] ?? {}).flatMap(([pool, id]) =>
    file.accounts.some((one) => one.id === id && one.provider === provider) ? [PoolId.make(pool)] : [])

/** The lift and all the choices are one write, including when recovery finishes the order. */
export const withUse = (accounts: Accounts, { projects, provider, to, pool, several }: UsePlan): Accounts => {
  const { by_pool, ...rest } = accounts
  const choices = { ...by_pool }
  const used = { ...accounts.used }
  for (const { name } of projects) {
    const own = { ...choices[name] }
    if (pool === undefined) {
      used[name] = { ...used[name], [provider]: to }
      for (const key of choicesOf(accounts, name, provider)) delete own[key]
    } else own[pool] = to
    if (Object.keys(own).length === 0) delete choices[name]
    else choices[name] = own
  }
  return {
    ...rest,
    ...(pool === undefined && { used }),
    ...(Object.keys(choices).length > 0 && { by_pool: choices }),
    ...(several !== undefined && { several: { ...accounts.several, [provider]: several } })
  }
}

/** The row of the log and the event, that close the intent. Once each, also when it was cut between them. */
export const recordUse = Effect.fnUntraced(function*(
  project: Project,
  store: ProjectStore,
  { at, id }: { readonly id: Uuid; readonly at: Time },
  { projects, provider, to, pool, several, words }: UsePlan,
  kept?: KeptCall
) {
  const from = projects.find(({ name }) => name === project.name)?.from ?? []
  const subject = `account/${provider}`
  const records = yield* recordsOf(project)
  const scope = pool === undefined ? "" : `pool ${pool}: `
  const lift = several === undefined ? "" : `, limit on active accounts lifted on ${several.day}`
  const decision = `${scope}${from.join(", ") || "none"} -> ${to}${lift}`
  if (!(yield* records.decisionLog).some((row) => row.at === at && row.subject === subject && row.decision === decision)) {
    yield* records.write({
      message: `The owner changes the account of ${provider}: ${decision}`,
      by: "owner",
      log: [{ at, actor: "owner" as never, subject, decision, why: words ?? "The owner changed it at their terminal", evidence: "mstack account use" }]
    })
  }
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      if ((yield* tx.row("intent", { id, done_at: null })) === undefined) return
      const data = { provider, account: to, before: from[0] ?? null, words, ...(pool !== undefined && { pool }) }
      yield* tx.event({ actor: "owner", kind: "account.used", subject: provider, data })
      yield* tx.settle(id)
      if (kept !== undefined) yield* tx.keepCall(kept)
    }))
})

/** Cut before the file, it may be before some of the intents too: each project writes its own part of it, so each one needs its own. */
const intendInAll = Effect.fnUntraced(function*(row: IntentRow, plan: UsePlan) {
  const all = yield* (yield* Place).projects
  for (const project of all.filter(({ host, name }) => host === null && plan.projects.some((one) => one.name === name))) {
    const store = yield* storeOf(project)
    if ((yield* store.row("intent", { id: row.id })) !== undefined) continue
    yield* store.transaction((tx) => tx.intend({ id: row.id, kind: "account", subject: row.subject, data: row.data }))
  }
})

/** One that was cut. The file says how far it got: it has the change of all its projects, or of none. */
const finishOne = Effect.fnUntraced(function*(project: Project, store: ProjectStore, row: IntentRow, file: AccountsFile) {
  if (isLimit(row)) return yield* finishLimit(project, store, row, file)
  const { opened, write } = file
  const plan = yield* Schema.decodeUnknownEffect(UsePlan)(row.data).pipe(
    Effect.mapError((error) => new Unavailable({ needs: `the intent ${row.id}`, says: error.message }))
  )
  const { accounts } = opened
  const name = ProjectName.make(project.name)
  const lift = accounts.several?.[plan.provider]
  const chosen = plan.pool === undefined
    ? accounts.used?.[name]?.[plan.provider] === plan.to && choicesOf(accounts, name, plan.provider).length === 0
    : accounts.by_pool?.[name]?.[plan.pool] === plan.to
  const isWritten = chosen && (plan.several === undefined || (lift?.day === plan.several.day && lift.words === plan.several.words))
  if (!isWritten && !accounts.accounts.some(({ id, provider }) => id === plan.to && provider === plan.provider)) {
    // The owner took that account out of the file meanwhile, so there is nothing to change to
    yield* store.transaction((tx) => tx.settle(row.id))
    return accounts
  }
  const next = isWritten ? accounts : withUse(accounts, plan)
  if (!isWritten) yield* intendInAll(row, plan)
  yield* write(next)
  yield* recordUse(project, store, row, plan)
  return next
})

/** With the file held: every change of account, and of the limit of one, of this project that was cut, the oldest first. Gives the file as it is after them. */
export const finishUses = Effect.fnUntraced(function*(project: Project, store: ProjectStore, file: AccountsFile) {
  let opened: Opened = file.opened
  for (const row of yield* store.rows("intent", { kind: "account", done_at: null }, { order: ["at"] })) {
    opened = { ...opened, accounts: yield* finishOne(project, store, row, { ...file, opened }) }
  }
  return opened
})

/**
 * Before another order, with the file held. One that was cut may have left its intent only in a project that this order does
 * not move, and it would win over this one when that project finishes it. One that cannot be opened holds nobody.
 */
export const finishAllUses = Effect.fnUntraced(function*(file: AccountsFile, moved: ReadonlyArray<Project>) {
  const others = (yield* (yield* Place).projects).filter(({ host, path }) => host === null && !moved.some((one) => one.path === path))
  const stores = (yield* Effect.forEach([...moved, ...others], (project) =>
    Effect.map(Effect.option(storeOf(project)), (store) => store._tag === "None" ? [] : [{ project, store: store.value }]))).flat()
  let opened: Opened = file.opened
  // One that is finished writes its intent in the others too, and they may be behind it: the second time finds those
  for (const { project, store } of [...stores, ...stores]) opened = yield* finishUses(project, store, { ...file, opened })
  return opened
})

/** At the start of the supervisor. Gives how many there were. */
export const finishCutUses = (project: Project) =>
  Effect.scoped(Effect.gen(function*() {
    const store = yield* storeOf(project)
    const cut = yield* store.rows("intent", { kind: "account", done_at: null })
    if (cut.length > 0) yield* holdAccounts((file) => finishUses(project, store, file))
    return cut.length
  }))
