import { Clock, Effect } from "effect"
import { Address } from "../schema/address.ts"
import { DatedId } from "../schema/ids.ts"
import type { ChangeName } from "../schema/ids.ts"
import type { BatchRow } from "../schema/tables/index.ts"
import { OwnerText } from "../services/owner-text.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { factsOf, raiseFlag } from "./flag.ts"
import type { Where } from "./folder.ts"
import type { InTheWay } from "./in-the-way.ts"

const shown = 20

/**
 * What a person has in the project's folder that holds back what is ready. Said once each day while it is the same: what is
 * there again after the queue went on is told again, and what they write in the same file meanwhile is not.
 */
export const tellInTheWay = Effect.fnUntraced(function*(changes: ReadonlyArray<ChangeName>, { files, unfinished }: InTheWay) {
  const records = yield* Records
  const store = yield* Store
  const day = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 10)
  const last = yield* store.row("batch", { state: "merged" }, { order: ["-at", "-id"] })
  const facts = [unfinished, last?.id].filter((one) => one !== undefined)
  const id = DatedId.make(`${day}-files-in-the-way-${factsOf(...facts, ...[...files].sort()).slice(0, 8)}`)
  if ((yield* records.find("notice", id)) === undefined) {
    const titles = yield* Effect.forEach(changes, (change) => Effect.map(records.get("change", change), ({ value }) => value.header.goal))
    const text = (yield* (yield* OwnerText).group("merge")).inTheWay({
      files: files.slice(0, shown),
      more: Math.max(0, files.length - shown),
      titles,
      unfinished
    })
    yield* records.write({
      records: [{ kind: "notice", id, rev: 0, value: { header: { format: "2.0", rev: 1, kind: "stopped" }, before: text, sections: [] } }],
      message: `Tell the owner what is in the way of ${changes.join(", ")}`,
      by: "merge"
    })
  }
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      if ((yield* tx.row("outbox", { kind: "notice", subject: id })) !== undefined) return
      yield* tx.send({ kind: "notice", from: "supervisor", to: Address.make("controller"), subject: id, body: { notice: id, kind: "stopped" } })
    })
  )
})

/** The last commit of the base that the queue knows: where it left it, or where it found it. */
const known = (batch: BatchRow) => batch.state === "merged" && batch.tip_commit !== null ? batch.tip_commit : batch.base_commit

/** Undefined before the first batch: then nobody can say what came in another way. */
const knownBase = Effect.gen(function*() {
  const last = yield* (yield* Store).row("batch", {}, { order: ["-at", "-id"] })
  return last === undefined ? undefined : known(last)
})

/** A commit that reached the base and not through the queue. The queue goes on over it. */
export const noteOutside = Effect.fnUntraced(function*({ git, project }: Where, base: string) {
  const store = yield* Store
  const from = yield* knownBase
  if (from === undefined || from === base) return
  const commits = yield* git.log(project, `${from}..${base}`, { firstParent: true, limit: shown })
  const back = !(yield* git.isAncestor(project, from, base))
  const what = [
    ...(back ? [`The base went from ${from} to ${base}, and what was there is no longer in it.`] : []),
    ...(commits.length > 0 ? [`These commits reached the base without the merge queue:\n${commits.map((one) => `- ${one.commit} ${one.subject}`).join("\n")}`] : [])
  ]
  if (what.length === 0) return
  yield* raiseFlag(store, {
    facts: factsOf("outside", from, base),
    subject: "outside-the-queue",
    text: `${what.join("\n\n")}\n\nNobody reviewed them here and no check of mstack ran on them. The queue goes on over them. Say whether they stay.`
  })
})
