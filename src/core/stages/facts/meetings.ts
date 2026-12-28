import { Effect } from "effect"
import type { ChangeName, Commit } from "../../schema/ids.ts"
import { Store } from "../../services/store.ts"
import { Tree } from "../../services/tree.ts"

/** The other changes that were handed over and that meet this commit in the same lines. It is only told. */
export const meetings = Effect.fnUntraced(function*(name: ChangeName, commit: Commit) {
  const store = yield* Store
  const tree = yield* Tree
  const others = yield* store.rows("change", { state: "open", name: { not: name } }, { order: ["opened_at", "name"] })
  const found = yield* Effect.forEach(others, (other) =>
    Effect.gen(function*() {
      const last = yield* store.row("submission", { change: other.name }, { order: ["-number"] })
      const files = last === undefined ? [] : yield* tree.meet(commit, last.commit)
      return { change: other.name, files }
    }))
  return found.filter(({ files }) => files.length > 0)
})
