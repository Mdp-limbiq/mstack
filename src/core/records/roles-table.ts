import { Result } from "effect"
import { Refused, Unavailable } from "../schema/errors.ts"
import { teamRoles } from "../schema/ids.ts"
import { reviewerHasOtherModel, roleRow } from "../schema/records/index.ts"
import type { Account } from "../schema/machine/index.ts"
import type { Project, RoleRow } from "../schema/records/index.ts"
import type { Opened } from "./machine-files.ts"
import { accountOf, poolsOf, providerOf, sameIdentity, saidPools, tooMany } from "./opened.ts"

// What the table of models of a project is held to, beside the accounts that the owner opened.

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export const modelsOfRow = (row: RoleRow): ReadonlyArray<string> => [
  ...new Set([row, ...Object.values(row.by_kind ?? {}), row.by_danger].flatMap((one) => one?.model ?? []))
]

export interface RowChange {
  /** As the key of the table: `writer`, or `writer/web`. */
  readonly role: string
  readonly before: RoleRow | undefined
  readonly after: RoleRow | undefined
}

/**
 * What each role works with in each line, before and after. A row of a line that is new takes the place of the one of its
 * role, so it is a change of that one.
 */
export const rowChanges = (before: Project | undefined, after: Project): ReadonlyArray<RowChange> =>
  teamRoles.flatMap((role) => {
    const at = (line?: Project["lines"][number]): RowChange => ({
      role: line === undefined ? role : `${role}/${line}`,
      before: before === undefined ? undefined : roleRow(before, role, line),
      after: roleRow(after, role, line)
    })
    const whole = at()
    // The lines that go with the row of their role would say the same once more
    const lines = after.lines.map(at).filter((one) => !same([one.before, one.after], [whole.before, whole.after]))
    return [whole, ...lines].filter((one) => !same(one.before, one.after))
  })

/** The only model of the project's pools, when each of them says which ones it has. */
const onlyModel = (opened: Opened, project: string): boolean => {
  const models = poolsOf(opened, project).map((pool) => {
    const account = accountOf(opened, project, pool)
    const prices = opened.providers.find(({ id }) => id === account?.provider)?.prices
    return prices === null || prices === undefined ? undefined : Object.keys(prices)
  })
  return models.every((one) => one !== undefined) && new Set(models.flat()).size === 1
}

const outside = (opened: Opened, project: string, { after, role }: RowChange): ReadonlyArray<Refused> =>
  after === undefined || poolsOf(opened, project).includes(after.pool) ? [] : [
    new Refused({
      rule: "outside-table",
      says: `the row \`${role}\` names the pool ${after.pool}, that the owner did not open for this project`,
      satisfy: `Choose among the pools of \`mstack account list\`. ${saidPools(poolsOf(opened, project))}`
    })
  ]

const otherAccount = (opened: Opened, project: string, { after, before, role }: RowChange): ReadonlyArray<Refused> => {
  if (before === undefined || after === undefined) return []
  const [from, to] = [before, after].map(({ pool }) => accountOf(opened, project, pool))
  return from === undefined || to === undefined || from.provider !== to.provider || from.id === to.id ? [] : [
    new Refused({
      rule: "change-of-account",
      says: `the row \`${role}\` goes from ${before.pool} to ${after.pool}, which is another account of ${to.provider}`,
      satisfy: "Leave its pool as it is. Only the owner changes the account, by hand"
    })
  ]
}

/** What these accounts break by being in use beside the others of the computer. */
export const accountFaults = (opened: Opened, project: string, accounts: ReadonlyArray<Account>) =>
  Result.gen(function*() {
    const known = [project, ...opened.projects.projects.filter(({ host }) => host === null).map(({ name }) => name)]
    const faults = accounts.flatMap((one) => sameIdentity(opened, one))
    for (const id of new Set(accounts.map(({ provider }) => provider))) faults.push(...tooMany(opened, yield* providerOf(opened, id), known))
    // Two accounts with one identity say it once each
    return [...new Map(faults.map((one) => [one.message, one])).values()] as ReadonlyArray<Refused>
  })

/** Every fault of the rows that changed. The ones that were there already are not of who writes now. */
export const tableFaults = (
  opened: Opened,
  project: string,
  before: Project | undefined,
  after: Project
): Result.Result<ReadonlyArray<Refused>, Unavailable> => {
  const changes = rowChanges(before, after)
  if (changes.length === 0) return Result.succeed([])
  const alone = changes.flatMap((one) => [...outside(opened, project, one), ...otherAccount(opened, project, one)])
  const accounts = changes.flatMap(({ after: row, role }) => {
    const account = row === undefined ? undefined : accountOf(opened, project, row.pool)
    return row === undefined || account === undefined ? [] : [{ account, role, row }]
  })
  return Result.gen(function*() {
    const faults: Array<Refused> = [...alone]
    for (const { account, role, row } of accounts) {
      const provider = yield* providerOf(opened, account.provider)
      const without = account.key === undefined ? [] : modelsOfRow(row).filter((model) => !Object.hasOwn(provider.prices ?? {}, model))
      if (without.length > 0) {
        faults.push(
          new Refused({
            rule: "model-without-price",
            says: `the row \`${role}\` uses ${without.join(", ")} with the key ${account.id}, and there is no price for it, so its monthly limit could not be held`,
            satisfy: "Choose a model that has a price in `mstack account providers`"
          })
        )
      }
    }
    faults.push(...(yield* accountFaults(opened, project, accounts.map(({ account }) => account))))
    if (!onlyModel(opened, project)) {
      faults.push(...reviewerHasOtherModel.broken(after, "" as never).map((says) =>
        new Refused({ rule: reviewerHasOtherModel.id, says, satisfy: reviewerHasOtherModel.satisfy })))
    }
    return faults
  })
}
