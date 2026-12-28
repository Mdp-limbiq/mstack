import { Effect } from "effect"
import type { Commit } from "../../schema/ids.ts"
import type { ChangeFacts } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import { Tree } from "../../services/tree.ts"

/**
 * The change that this one meets: of the ones that merged since it was opened, the last one that changes one of these files
 * in the same lines. Null when who wrote there was not a change.
 */
export const metBy = Effect.fnUntraced(function*({ change }: ChangeFacts, commit: Commit, files: ReadonlyArray<string>) {
  const store = yield* Store
  const tree = yield* Tree
  const merged = (yield* store.rows("change", { state: "merged", ended_at: { after: change.opened_at } })).map(({ name }) => name)
  const members = yield* store.rows("batch_member", { change: { in: merged }, result: "merged" }, { order: ["-batch", "-position"] })
  for (const { change: other, submission } of members) {
    const its = yield* store.row("submission", { change: other, number: submission })
    if (its === undefined) continue
    // Git forgets in time a commit that entered as another one. Then nobody can say, and the files are enough
    const met = yield* tree.meet(its.commit, commit).pipe(Effect.orElseSucceed(() => []))
    if (met.some((file) => files.includes(file))) return other
  }
  return null
})
