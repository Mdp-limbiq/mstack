import { DateTime, Effect } from "effect"
import { ctoOfFlag } from "../guidance/index.ts"
import type { Call } from "../program/contract.ts"
import { answersFor } from "../infrastructure/events.ts"
import { roleOf } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import { Time } from "../schema/ids.ts"
import type { Uuid } from "../schema/ids.ts"
import type { DecisionLogRow } from "../schema/records/logs.ts"
import type { InfraEventRow } from "../schema/tables/index.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { keepAnswer } from "../stages/work/caller.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdText, refuse } from "../stages/work/refuse.ts"
import { stillTrue } from "./still-true.ts"

const noSuchFlag = (says: string) => refuse("no-such-flag", says, "Its message has the id. One that is settled asks for nothing more")

/** The first line is what it is about. The rest is in its file. */
const titleOf = (text: string) => {
  const line = text.trim().split("\n")[0]!
  return line.length <= 200 ? line : `${line.slice(0, 200)}…`
}

/** What was found stays in the records: the row of the store is removed one day. Not twice, after a cut. */
const keepFound = Effect.fnUntraced(function*(row: Pick<DecisionLogRow, "actor" | "subject" | "decision" | "why" | "evidence">, message: string) {
  const records = yield* Records
  if ((yield* records.decisionLog).some(({ evidence }) => evidence === row.evidence)) return
  yield* records.write({ log: [{ at: Time.make(DateTime.formatIso(yield* DateTime.now)), ...row }], message, by: row.actor })
})

/** An event of production that asks for nothing: a trigger that is near, when the next stage is not needed yet. */
const closeEvent = Effect.fnUntraced(function*({ answered_at, did, id, kind, subject }: InfraEventRow, found: string, address: Address, call: Call) {
  if (answered_at !== null) return yield* noSuchFlag(`the event \`${id}\` was answered already: ${did}`)
  if (address !== answersFor) return yield* refuse("not-your-line", `the event \`${id}\` is of ${answersFor}`, `Tell ${answersFor} what you know of it, with \`send\``)
  yield* keepFound({ actor: address, subject, decision: `Closed the event \`${kind}\``, why: found.trim(), evidence: `event ${id}` }, `Close an event about ${subject}`)
  const output = { id, state: "settled" as const }
  return yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      const count = yield* tx.update("infra_event", { id, answered_at: null }, { answered_at: tx.at, did: found.trim() })
      if (count === 0) return yield* noSuchFlag(`somebody answered the event \`${id}\` meanwhile`)
      yield* keepAnswer(tx, call, output)
      return output
    })
  )
})

export const settleFlag = Effect.fnUntraced(function*({ found, id }: { readonly id: Uuid; readonly found: string }, { address }: RoleCaller, call: Call) {
  yield* holdText(found, "Say what you found, and what you did about it")
  const store = yield* Store
  const flag = yield* store.row("flag", { id })
  if (flag === undefined) {
    const event = yield* store.row("infra_event", { id })
    return event === undefined ? yield* noSuchFlag(`there is no flag \`${id}\``) : yield* closeEvent(event, found, address, call)
  }
  if (flag.state === "settled") return yield* noSuchFlag(`${flag.settled_by} settled the flag \`${id}\` already`)
  const its = yield* ctoOfFlag(flag.subject)
  // The general CTO decides over all of them
  if (roleOf(address) !== "general-cto" && address !== its) {
    return yield* refuse("not-your-line", `the flag \`${id}\` is of ${its}`, `Tell ${its} what you know of it, with \`send\``)
  }
  const still = yield* stillTrue(flag)
  if (still !== undefined) {
    return yield* refuse("still-true", `it is still so: ${still}`, "Do what it asks for first. A flag that is settled is not raised again for the same thing")
  }
  const says = titleOf(yield* store.readText({ path: flag.text_path, sha256: flag.text_sha256 }))
  yield* keepFound({ actor: address, subject: flag.subject, decision: `Settled the flag: ${says}`, why: found.trim(), evidence: `flag ${id}` }, `Settle a flag about ${flag.subject}`)
  const output = { id, state: "settled" as const }
  return yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const count = yield* tx.update("flag", { id, state: "open" }, { state: "settled", settled_by: address })
      if (count === 0) return yield* noSuchFlag(`somebody settled the flag \`${id}\` meanwhile`)
      yield* keepAnswer(tx, call, output)
      return output
    })
  )
})
