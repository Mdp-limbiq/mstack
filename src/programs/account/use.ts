import { Effect, Layer, Stream } from "effect"
import { accountsNow, useAccount } from "../../core/accounts/use.ts"
import type { Used } from "../../core/accounts/use.ts"
import { program } from "../../core/program/contract.ts"
import { accountUse } from "../../core/program/contracts/account/use.ts"
import { layerStores } from "../../core/state/index.ts"
import { onlyTheOwner } from "../../dsh/accounts/add.ts"
import { layerOfAccounts } from "../../dsh/accounts/layer.ts"
import { layerSystem } from "../../platform/layer.ts"
import { table } from "./table.ts"

const changeOf = (one: Used) => {
  if (!("from" in one)) return []
  const scope = one.pool === undefined ? one.provider : `${one.provider} (pool ${one.pool})`
  return [one.from === one.to ? `${scope}: it was ${one.to} already, and nothing moved` : `${scope}: ${one.from} -> ${one.to}`]
}

const ofProject = (its: ReadonlyArray<Used>) => {
  const moving = (when: "now" | "at turn end") => {
    const addresses = its.flatMap((one) => "moves" in one && one.moves === when ? [one.address] : [])
    return addresses.length === 0 ? [] : [`${when.padEnd("at turn end".length)}  ${addresses.join(", ")}`]
  }
  return [
    ...table(its.flatMap((one) => "identity" in one ? [[one.provider, one.account, one.identity, one.since === null ? "" : `since ${one.since.slice(0, 10)}`, one.pool === undefined ? "" : `pool ${one.pool}`]] : [])),
    ...its.flatMap(changeOf),
    ...moving("now"),
    ...moving("at turn end"),
    ...its.flatMap((one) => "request" in one ? [`${one.request}: ${one.says}`] : [])
  ].join("\n")
}

/** With several projects each one goes under its name. */
const printed = (rows: ReadonlyArray<Used>) => {
  const projects = [...Map.groupBy(rows, ({ project }) => project)]
  return projects.map(([name, its]) => projects.length === 1 ? ofProject(its) : `${name}\n${ofProject(its)}`).join("\n\n")
}

export default program(accountUse, {
  only: {
    run: ({ account, all = false, provider, pool, several = false, words }, call) =>
      Stream.unwrap(Effect.map(
        provider === undefined || account === undefined
          ? accountsNow(all)
          : Effect.andThen(onlyTheOwner(call.caller, words), useAccount({ provider, account, all, pool, several, words }, call)),
        Stream.fromIterable
      )),
    printAll: printed
  }
}, Layer.mergeAll(layerOfAccounts, layerStores.pipe(Layer.provide(layerSystem))))
