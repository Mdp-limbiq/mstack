import { Effect, Stream } from "effect"
import { compactAt, compactBetweenTurnsAt, stretchOf } from "../../core/accounts/compaction.ts"
import { nameOf } from "../../core/program/caller.ts"
import { program } from "../../core/program/contract.ts"
import { accountProviders } from "../../core/program/contracts/account/providers.ts"
import { projectIfHere } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import { printYaml } from "../../core/schema/codec.ts"
import type { Provider } from "../../core/schema/machine/index.ts"
import { Accounts } from "../../core/services/accounts.ts"
import { layerOfAccounts } from "../../dsh/accounts/layer.ts"
import { routesOf, windowsOf } from "../../dsh/accounts/routes.ts"
import { limitIn, presetName, readPresetFiles } from "../../dsh/profile/presets.ts"

/** The tokens at which each conversation is made short, and the ones of a window where they do not fit. */
const limitsOf = Effect.fnUntraced(function*(provider: Provider) {
  const stretch = stretchOf(provider.cache)
  const windows = yield* windowsOf(yield* routesOf([provider]))
  const limits: Array<readonly [string, number]> = []
  for (const { compact_at, id } of yield* readPresetFiles) {
    if (compact_at === undefined) continue
    const whole = compactAt(compact_at, stretch)
    limits.push([id, whole])
    if (id.endsWith("-cto")) limits.push([`${id}, between turns`, compactBetweenTurnsAt(stretch)])
    for (const window of windows) {
      const limit = limitIn(compact_at, window, stretch)
      if (limit < whole) limits.push([presetName(id, window, 100), limit])
    }
  }
  return Object.fromEntries(limits)
})

/** One line for each model, that is YAML too: with one for each figure they would be hundreds. */
const pricesIn = (prices: Provider["prices"]) =>
  prices === null ? "  prices: null" : ["  prices:", ...Object.entries(prices).map(([model, price]) => `    ${JSON.stringify(model)}: ${JSON.stringify(price)}`)].join("\n")

/** For a role, the ones that its project can use. The owner sees all: an account is opened for one of them. */
const allOf = Effect.fnUntraced(function*(isRole: boolean) {
  const accounts = yield* Accounts
  if (!isRole) {
    yield* projectIfHere
    return yield* accounts.providers
  }
  const { name } = yield* (yield* Place).project
  const { accounts: saved, pools } = yield* accounts.file
  const open = new Set(Object.values(pools).filter(({ projects }) => projects === "all" || projects.some((one) => one === name)).map(({ account }) => account))
  const used = new Set(saved.filter(({ id }) => open.has(id)).map(({ provider }) => provider))
  return (yield* accounts.providers).filter(({ id }) => used.has(id))
})

export default program(accountProviders, {
  only: {
    run: (_given, { caller }) =>
      Stream.unwrap(Effect.map(allOf(nameOf(caller) === "general-cto"), Stream.fromIterable)).pipe(
        Stream.mapEffect((row) => Effect.map(limitsOf(row), (compact_at) => ({ provider: row.id, row: { ...row }, compact_at })))
      ),
    print: ({ compact_at, row: { prices, ...row } }) => `${printYaml([{ ...row, compact_at }])}${pricesIn(prices as Provider["prices"])}`
  }
}, layerOfAccounts)
