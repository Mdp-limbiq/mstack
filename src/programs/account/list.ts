import { Effect, Stream } from "effect"
import { nameOf } from "../../core/program/caller.ts"
import { program } from "../../core/program/contract.ts"
import { accountList } from "../../core/program/contracts/account/list.ts"
import { Place } from "../../core/program/place.ts"
import { PoolId, ProjectName } from "../../core/schema/ids.ts"
import type { Account } from "../../core/schema/machine/index.ts"
import { Accounts } from "../../core/services/accounts.ts"
import { layerOfAccounts } from "../../dsh/accounts/layer.ts"
import { modelsOf } from "../../dsh/accounts/pi.ts"

const list = Effect.fnUntraced(function*(isRole: boolean) {
  const accounts = yield* Accounts
  const { name } = yield* (yield* Place).project
  const file = yield* accounts.file
  const row = Effect.fnUntraced(function*(pool: PoolId | null, { id, monthly_usd, provider }: Account) {
    const models = yield* modelsOf(yield* accounts.provider(provider))
    return { pool, account: id, provider, models: models.map((one) => one.id), monthly_usd: monthly_usd ?? null }
  })
  const pools = Object.entries(file.pools)
    .filter(([, { projects }]) => projects === "all" || projects.some((one) => one === name))
    .map(([pool]) => PoolId.make(pool))
  const open = yield* Effect.forEach(pools, (pool) => Effect.flatMap(accounts.ofPool(ProjectName.make(name), pool), (account) => row(pool, account)))
  // The owner sees too the ones that are saved and that no pool uses. A role cannot name them
  const inPools = new Set(Object.values(file.pools).map(({ account }) => account))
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
