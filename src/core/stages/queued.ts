import { Effect } from "effect"
import { Store } from "../services/store.ts"
import type { NewMessage } from "../services/store.ts"
import { stage } from "../services/stages.ts"
import { approvalOf, gaveBack, verdictOf } from "./facts/last.ts"
import { ctoOf } from "./say/who.ts"

export default stage({
  name: "queued",
  holds: (facts) => !facts.architectureDue?.length && facts.reviewResolution?.state !== "held" && approvalOf(facts) !== undefined && gaveBack(facts) === undefined,
  since: (facts) => approvalOf(facts)?.at ?? facts.change.opened_at,
  announces: Effect.fnUntraced(function*(now, before) {
    const row = approvalOf(now)
    if (row?.by !== "supervisor" || approvalOf(before.facts) !== undefined) return []
    const store = yield* Store
    const { name: change, writer } = now.change
    const reviewer = yield* store.row("session", { id: verdictOf(now)!.session })
    const wrote = yield* store.row("session", { address: writer }, { order: ["-last_seen_at"] })
    const note = reviewer !== undefined && reviewer.model === wrote?.model ? { note: `The reviewer had the model of the writer, ${reviewer.model}` } : {}
    return [{
      kind: "happened", from: "supervisor", to: yield* ctoOf(now.change), subject: change, change,
      body: {
        what: "change.queued", about: `change/${change}`, facts: { commit: row.commit, ...note },
        line: `${change} entered the merge queue at ${row.commit}.`, quiet: true
      }
    }] satisfies ReadonlyArray<NewMessage>
  })
})
