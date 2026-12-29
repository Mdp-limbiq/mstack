import { Effect } from "effect"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { readMachineFile } from "../records/machine-files.ts"
import { yamlFiles } from "../schema/machine/index.ts"
import { fact } from "./known.ts"
import type { Known } from "./known.ts"
import { styleOf } from "./of-controller.ts"

const languages = new Intl.DisplayNames(["en"], { type: "language" })

/** The supervisor knows the project folder but leaves the controller in this computer's registry. */
const controllerFolder = Effect.fnUntraced(function*({ place }: Known) {
  const here = yield* Place
  const folder = place.controller ?? (yield* here.controller)?.folder
  if (folder !== undefined || place.host !== null) return folder
  const file = yamlFiles.projects
  const registry = yield* readMachineFile(join(here.mstackHome, file.name), file).pipe(Effect.orElseSucceed(() => undefined))
  return registry?.projects.find(({ path, host, controller }) => host === null && path === place.path && controller !== null)?.controller ?? undefined
})

/** The general CTO also needs the language when the package has no style for it. */
export const ownerSlots = Effect.fnUntraced(function*(known: Known) {
  const language = known.project.owner_language
  return {
    "owner.language": fact(languages.of(language) ?? language, known.projectPath),
    "owner.style": yield* styleOf(yield* controllerFolder(known)).pipe(Effect.catchTag("Unavailable", () => Effect.undefined))
  }
})
