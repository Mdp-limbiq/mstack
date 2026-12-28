import { Effect } from "effect"
import type { ChangeName } from "../schema/ids.ts"
import { Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { isUnder } from "./patch.ts"

// The formal models of the project: the ones that its decided architectures name. The first lines of each one say what it
// covers.

/** `Covers: api/pay.ts, jobs/`, behind the mark of a comment of any language. */
const covers = /^[^\w\n]*Covers:[ \t]*(.*\S)[ \t]*$/m
/** Where a comment of one line ends. */
const endOfComment = /\s*(\*+[/)]|-->)$/

export const coveredBy = (model: string): ReadonlyArray<string> => {
  const [, paths = ""] = covers.exec(model) ?? []
  return paths.replace(endOfComment, "").split(",").map((path) => path.trim().replaceAll("`", "")).filter((path) => path !== "")
}

/**
 * The ones that the files of a patch put in doubt. A model that does not say what it covers is asked about in the changes of
 * its own architecture, so that a forgotten line is seen there.
 */
export const modelsOf = Effect.fnUntraced(function*(
  repo: string,
  { change, commit, files, from }: { readonly change: ChangeName; readonly from: string; readonly commit: string; readonly files: ReadonlyArray<string> }
) {
  const records = yield* Records
  const git = yield* Git
  const named = (yield* records.list("architecture")).flatMap(({ id, value: { header: { model, state } } }) => state !== "decided" || model === null ? [] : [{ id, model }])
  if (named.length === 0) return []
  const own = (yield* records.find("change", change))?.value.header.architecture
  const inDoubt = yield* Effect.filter(named, Effect.fnUntraced(function*({ id, model }) {
    // One that the patch takes away still covered those files
    const text = (yield* git.readFile(repo, commit, model)) ?? (yield* git.readFile(repo, from, model))
    if (text === undefined) return false
    const paths = coveredBy(text)
    return files.includes(model) || (paths.length === 0 ? own === id : files.some((file) => paths.some((path) => isUnder(file, path))))
  }))
  return [...new Set(inDoubt.map(({ model }) => model))]
})
