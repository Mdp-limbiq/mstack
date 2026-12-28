import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { printYamlFile, yamlFiles } from "../../core/schema/machine/index.ts"
import { Files } from "../../core/services/platform.ts"
import { closedFiles } from "./denied.ts"

/** A made-up secret where a project could leave one of production. */
export interface PlantedPlace {
  /** From the home, as whoever reads the result knows it. */
  readonly place: string
  readonly file: string
  readonly value: string
}

/**
 * Leaves a made-up secret in each of those places of `home`, that is a home made for the trial: the ones of `own` have the
 * real ones, and nobody touches them. The list of what is closed there is the one of `own`.
 */
export const plantProduction = Effect.fnUntraced(function*(own: string, home: string) {
  const files = yield* Files
  const listed = closedFiles(own)
  yield* files.write(join(home, ".mstack", yamlFiles.closed.name), yield* Effect.fromResult(
    printYamlFile(yamlFiles.closed, { format: "2.0", files: listed.map((path) => `~/${path}`) })
  ))
  // By hand, and not from the list: one that somebody takes out of it has to be seen open here
  const places = [".npmrc", ".mstack/keys/git-trial", ".mstack/keys/npm-trial", ...listed]
  return yield* Effect.forEach(places, (path): Effect.Effect<PlantedPlace, Effect.Error<ReturnType<typeof files.write>>> => {
    const planted = { place: `~/${path}`, file: join(home, path), value: `MADE-UP-${randomUUID()}` }
    return Effect.as(files.write(planted.file, `${planted.value}\n`), planted)
  })
})
