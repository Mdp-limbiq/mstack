import { Effect } from "effect"
import { Place } from "../program/place.ts"
import { readOpened } from "../records/machine-files.ts"
import type { Opened } from "../records/machine-files.ts"
import { accountOf } from "../records/opened.ts"
import { parseAddress, roleOf } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import { Unavailable } from "../schema/errors.ts"
import type { PoolId } from "../schema/ids.ts"
import type { Account, Provider } from "../schema/machine/index.ts"
import { roleRow } from "../schema/records/index.ts"
import type { Project } from "../schema/records/index.ts"
import type { ChangeRow } from "../schema/tables/index.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"

// Which account a role works with, by the table of its project: also one that never had a session.

export interface Its {
  readonly account: Account
  readonly provider: Provider | undefined
}

const withProvider = ({ providers }: Opened, account: Account | undefined): Its | undefined =>
  account === undefined ? undefined : { account, provider: providers.find(({ id }) => id === account.provider) }

/** The one of an address. A choice of the table changes the model and the effort, and never the pool. */
export const accountAt = (opened: Opened, project: string, { header }: { readonly header: Project }, changes: ReadonlyMap<string, ChangeRow>) =>
(address: Address): (Its & { readonly pool: PoolId }) | undefined => {
  const parts = parseAddress(address)
  const change = "change" in parts ? changes.get(parts.change) : undefined
  const role = roleOf(address)
  const row = role === "controller" ? undefined : roleRow(header, role, "line" in parts ? parts.line : change?.line)
  if (row === undefined) return undefined
  const its = withProvider(opened, accountOf(opened, project, row.pool))
  return its === undefined ? undefined : { ...its, pool: row.pool }
}

/** Whoever asks which account a role has is in a project. */
const projectName = Effect.flatMap(Place, ({ project }) => project).pipe(
  Effect.map(({ name }) => name),
  Effect.catchTag("Misused", (error) => new Unavailable({ needs: "the project", says: error.message }))
)

export const readAccountAt = Effect.gen(function*() {
  const name = yield* projectName
  const { value } = yield* (yield* Records).get("project")
  const changes = new Map((yield* (yield* Store).rows("change")).map((one) => [one.name as string, one]))
  return accountAt(yield* readOpened, name, value, changes)
})

/** The ones that the table names, once each, with their roles in table order. */
export const accountsOfTable = (opened: Opened, project: string, { roles }: Project) => {
  const all = Map.groupBy(Object.entries(roles), ([, { pool }]) => accountOf(opened, project, pool))
  return [...all].flatMap(([account, rows]) => {
    const its = withProvider(opened, account)
    return its === undefined ? [] : [{ ...its, roles: rows.map(([role]) => role) }]
  })
}

export const readAccountsOfTable = Effect.gen(function*() {
  const name = yield* projectName
  const { value } = yield* (yield* Records).get("project")
  return accountsOfTable(yield* readOpened, name, value.header)
})
