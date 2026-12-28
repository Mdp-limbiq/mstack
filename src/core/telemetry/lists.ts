import { Effect } from "effect"
import { withPrices } from "../accounts/prices.ts"
import { readGuides } from "../guidance/assets.ts"
import { assetPath } from "../program/assets.ts"
import { readMachineFile } from "../records/machine-files.ts"
import { Unavailable } from "../schema/errors.ts"
import { yamlFiles } from "../schema/machine/index.ts"

/**
 * The models that mstack knows: the ones that have a price with a provider that it brings. What the owner adds in `~/.mstack/providers.yaml` is not here: somebody wrote it by hand in
 * this computer, and it could be any text.
 */
const modelsOf = Effect.gen(function*() {
  const file = yamlFiles.providers
  const path = yield* Effect.try({ try: () => assetPath(file.name), catch: (error) => new Unavailable({ needs: file.name, says: String(error) }) })
  const kept = yield* readMachineFile(path, file)
  const providers = yield* Effect.forEach(kept?.providers ?? [], withPrices)
  return [...new Set(providers.flatMap(({ prices }) => Object.keys(prices ?? {})))]
})

/** The lists that are files of mstack, for the columns of the digest that have only what is in them. */
export const readLists = Effect.gen(function*() {
  return { models: yield* modelsOf, rows: [...new Set(Object.values(yield* readGuides()).flat())] }
})
