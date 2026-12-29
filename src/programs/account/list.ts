import { Effect, Stream } from "effect"
import { nameOf } from "../../core/program/caller.ts"
import { program } from "../../core/program/contract.ts"
import { accountList } from "../../core/program/contracts/account/list.ts"
import { projectIfHere } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { PoolId, ProjectName } from "../../core/schema/ids.ts"
import type { Account } from "../../core/schema/machine/index.ts"
import { Accounts } from "../../core/services/accounts.ts"
import { layerOfAccounts } from "../../dsh/accounts/layer.ts"
import { modelsOf } from "../../dsh/accounts/pi.ts"

const list = Effect.fnUntraced(function*(isRole: boolean) {
  const accounts = yield* Accounts
  const project = yield* (isRole ? (yield* Place).project : projectIfHere)
  const file = yield* accounts.file
  const row = Effect.fnUntraced(function*(pool: PoolId | null, { id, monthly_usd, provider }: Account) {
    const models = yield* modelsOf(yield* accounts.provider(provider))
    return { pool, account: id, provider, models: models.map((one) => one.id), monthly_usd: monthly_usd ?? null }
  })
  const pools = Object.entries(file.pools)
    .filter(([, { projects }]) => projects === "all" || projects.some((one) => one === project?.name))
  const open = yield* Effect.forEach(pools, ([key, { account }]) => Effect.gen(function*() {
    const pool = PoolId.make(key)
    const chosen = project === undefined
      ? file.accounts.find(({ id }) => id === account)
      : yield* accounts.ofPool(ProjectName.make(project.name), pool)
    if (chosen === undefined) return yield* new Unavailable({ needs: "accounts.yaml", says: `the pool ${pool} names an unknown account ${account}` })
    return yield* row(pool, chosen)
  }))
  if (project === undefined) return open
  // The owner sees too the ones that are saved and that no pool uses. A role cannot name them
  const inPools = new Set(Object.values(file.pools).map(({ account }) => account))
  for (const { account } of open) inPools.add(account)
  const saved = isRole ? [] : yield* Effect.forEach(file.accounts.filter(({ id }) => !inPools.has(id)), (account) => row(null, account))
  return [...open, ...saved]
})

export default program(accountList, {
  only: {
    run: (_given, { caller }) => Stream.unwrap(Effect.map(list(nameOf(caller) === "general-cto"), Stream.fromIterable)),
    print: ({ account, models, monthly_usd, pool, provider }) =>
      `${pool ?? "(no pool)"}: ${account} of ${provider}${monthly_usd === null ? "" : `, up to USD ${monthly_usd} a month`}\n  ${models.join(", ")}`
  }
}, layerOfAccounts)
