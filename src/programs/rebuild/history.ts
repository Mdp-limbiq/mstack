import { Effect, Schema } from "effect"
import { Unavailable } from "../../core/schema/errors.ts"
import { BatchId, ChangeName, Commit, Time } from "../../core/schema/ids.ts"
import type { BatchRow } from "../../core/schema/tables/index.ts"
import { Git } from "../../core/services/platform.ts"

// What the merge commits of the base say of the changes that entered: `src/core/tree/chain.ts` writes it.

const Entered = Schema.Struct({
  link: Commit,
  before: Commit,
  tree: Commit,
  at: Time,
  change: ChangeName,
  reviewed: Commit,
  batch: BatchId
})
export type Entered = typeof Entered.Type
const readEntered = Schema.decodeUnknownOption(Entered)

const trailer = (name: string) => `%(trailers:key=${name},valueonly,separator=%x2C)`
const format = ["%H", "%P", "%T", "%cI", trailer("Mstack-Change"), trailer("Mstack-Reviewed-Commit"), trailer("Mstack-Batch")].join("%x1f")

/** From the oldest to the newest. A commit that somebody else made has none of these lines, and is not one. */
export const enteredIn = Effect.fnUntraced(function*(project: string, base: Commit) {
  const git = yield* Git
  const text = yield* git.run(project, ["log", "--first-parent", "--reverse", `--format=${format}`, base]).pipe(
    Effect.catchTag("GitRefused", (error) => Effect.fail(new Unavailable({ needs: "the base", says: error.message })))
  )
  return text.split("\n").flatMap((line): ReadonlyArray<Entered> => {
    const [link, parents, tree, at, change, reviewed, batch] = line.split("\x1f")
    if (change === undefined || change === "") return []
    const one = readEntered({ link, before: parents!.split(" ")[0], tree, at: new Date(at!).toISOString(), change, reviewed, batch })
    return one._tag === "Some" ? [one.value] : []
  })
})

/** The next batch takes the number after the highest one, and a name that is in the records is of one batch only. */
export const batchesOf = (entered: ReadonlyArray<Entered>): ReadonlyArray<BatchRow> =>
  [...Map.groupBy(entered, ({ batch }) => batch)].map(([id, members]) => {
    const [first, last] = [members[0]!, members.at(-1)!]
    return { id, base_commit: first.before, tip_commit: last.link, tip_tree: last.tree, state: "merged", at: last.at }
  })
