import { Effect } from "effect"
import { findSecrets } from "../schema/secrets.ts"
import { Git } from "../services/platform.ts"

export interface KeyAdded {
  readonly path: string
  /** Where it was in the commit that added it. */
  readonly line: number
  readonly looksLike: string
}

/** With no prefix before the names, whatever the settings of a person say. */
const asPatches = ["log", "-p", "--cc", "-U0", "--format=", "--dst-prefix=", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"]

/**
 * What looks like a key in the lines that the commits up to `commit` add, less the ones that `without` reaches. Also when a
 * later commit took it out: who gets the commits gets it. It is never told by its value.
 */
export const keysAdded = Effect.fnUntraced(function*(project: string, commit: string, without: ReadonlyArray<string>) {
  const patch = yield* (yield* Git).run(project, [...asPatches, commit, "--not", ...without, "--"], { timeout: "5 minutes" })
  const found = new Map<string, KeyAdded>()
  let path = ""
  // Each line of a hunk begins with a sign for each side, two in a merge. So no text of a file looks like a header
  let sides = 0
  let line = 0
  for (const one of patch.split("\n")) {
    const hunk = /^@(@+) .*?\+(\d+)/.exec(one)
    if (one.startsWith("diff ")) sides = 0
    else if (hunk !== null) [sides, line] = [hunk[1]!.length, Number(hunk[2])]
    else if (sides === 0) path = one.startsWith("+++ ") ? one.slice(4).replace(/\t$/, "") : path
    else if (/^[ +]*\+/.test(one.slice(0, sides)) && !one.slice(0, sides).includes("-")) {
      for (const { looksLike } of findSecrets(one.slice(sides))) found.set(`${path}\0${line}`, { path, line, looksLike })
      line++
    }
  }
  return [...found.values()]
})
