import { Effect } from "effect"
import { basename, dirname, join } from "node:path"
import { Place } from "../../program/place.ts"
import { parseYaml, printYaml } from "../../schema/codec.ts"
import { Files } from "../../services/platform.ts"

// The folder of the owner's chat, outside of the product.

const line = "At the start, and after each compaction, run `mstack brief controller` and follow what it prints.\n"

const projectIn = Effect.fnUntraced(function*(folder: string) {
  const text = yield* (yield* Files).readIfThere(join(folder, "controller.yaml"))
  if (text === undefined) return undefined
  const value = yield* Effect.orElseSucceed(Effect.fromResult(parseYaml(text)), () => null)
  return (value as { readonly project?: unknown } | null)?.project ?? null
})

/**
 * The one that `projects.yaml` has: only there a chat can be registered. Then the one where the chat is, when it is of this
 * project already. If not, one beside the project that nobody uses.
 */
export const findControllerFolder = Effect.fnUntraced(function*(project: string, known: string | null) {
  if (known !== null) return known
  const here = yield* (yield* Place).controller
  if (here !== undefined && !here.isPortfolio && here.projects.some(({ path }) => path === project)) return here.folder
  const files = yield* Files
  for (let at = 1;; at++) {
    const folder = join(dirname(project), `${basename(project)}-controller${at === 1 ? "" : `-${at}`}`)
    const its = yield* projectIn(folder)
    if (its === project || (its === undefined && ((yield* files.info(folder)) === undefined || (yield* files.list(folder)).length === 0))) return folder
  }
})

/** Writes what is not there, and takes nothing out of what is. Gives what it wrote. */
export const makeControllerFolder = Effect.fnUntraced(function*(folder: string, project: string) {
  const files = yield* Files
  yield* files.makeFolder(folder)
  for (const name of ["CLAUDE.md", "AGENTS.md"]) {
    const path = join(folder, name)
    const text = yield* files.readIfThere(path)
    if (text?.includes("mstack brief controller")) continue
    yield* files.write(path, text === undefined || text === "" ? line : `${text.trimEnd()}\n\n${line}`, 0o644)
  }
  const file = join(folder, "controller.yaml")
  if ((yield* files.info(file)) !== undefined) return
  yield* files.write(file, printYaml({ format: "2.0", project, host: null }), 0o644)
})
