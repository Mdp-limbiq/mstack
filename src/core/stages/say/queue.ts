import { Effect } from "effect"
import { Unavailable } from "../../schema/errors.ts"
import { uuidV5 } from "../../schema/hash.ts"
import { Uuid } from "../../schema/ids.ts"
import type { Suite } from "../../schema/ids.ts"
import type { ChangeFacts } from "../../services/stages.ts"
import type { NewMessage } from "../../services/store.ts"
import { Store } from "../../services/store.ts"
import { Tree } from "../../services/tree.ts"
import { gaveBack } from "../facts/last.ts"
import { gitNames, lastLines } from "./checks.ts"
import { fit } from "./fit.ts"
import { metBy } from "./met-by.ts"
import { copyTo, ctoOf } from "./who.ts"

/** The same submission can still be waiting when the supervisor starts again. */
export const architectureNoticeId = ({ change, last }: ChangeFacts) =>
  uuidV5(Uuid.make("21e4b83a-e1ce-46be-8b15-cab939c3d2a2"), `${change.name}/${last!.number}`)

/** The merge queue gave a change back: it meets the base, or it failed alone. */
export const givenBack = Effect.fnUntraced(function*(facts: ChangeFacts) {
  const { change: { name: change, writer }, last } = facts
  const store = yield* Store
  const tree = yield* Tree
  const back = gaveBack(facts)
  const batch = back === undefined ? undefined : yield* store.row("batch", { id: back.batch })
  if (back === undefined || batch === undefined || last === undefined) {
    return yield* new Unavailable({ needs: `the batch that gave ${change} back`, says: "it is not there" })
  }
  const common = { from: "supervisor", to: writer, ...copyTo(yield* ctoOf(facts.change), writer), subject: change, change } as const
  if (back.result === "conflict") {
    const { conflict } = last
    const [first, ...rest] = conflict?.base === batch.base_commit ? conflict.files : yield* tree.meet(batch.base_commit, last.commit)
    const files = [first ?? "git named no file. Bring the base in and it says them", ...rest] as const
    return fit({ ...common, kind: "merge.conflict", body: { files, meets: yield* metBy(facts, last.commit, files) } }, { all: gitNames }) satisfies NewMessage
  }
  const failedOf = Effect.fnUntraced(function*(suite: Suite) {
    if (batch.tip_tree === null || (suite === "quick" && !facts.hasQuick)) return undefined
    return yield* store.row("check_result", { tree_key: yield* tree.key(batch.tip_tree, suite), suite, state: "failed" }, { order: ["-attempt"] })
  })
  const run = (yield* failedOf("full")) ?? (yield* failedOf("quick"))
  const failed = yield* lastLines(run?.log_path ?? null)
  return fit({ ...common, kind: "merge.failed", body: { base: batch.base_commit, ...failed } }, { all: failed.log }) satisfies NewMessage
})
