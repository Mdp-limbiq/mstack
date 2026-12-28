import { Effect } from "effect"
import type { Call } from "../program/contract.ts"
import type { research } from "../program/contracts/research.ts"
import type { InputOf } from "../program/fields.ts"
import { parseAddress } from "../schema/address.ts"
import { parseBody } from "../schema/body.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { keepAnswer } from "../stages/work/caller.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { writeFresh } from "../stages/work/write.ts"
import { answeredMessage, answerId, answerOf, oldDelivery } from "./messages.ts"

type AnswerGiven = InputOf<(typeof research)["forms"]["answer"]["input"]>

/** A retry can deliver the same answer, but cannot replace it. */
export const answerResearch = Effect.fnUntraced(function*({ answer, id }: AnswerGiven, { address }: RoleCaller, call: Call) {
  const parts = parseAddress(address)
  const records = yield* Records
  const notYours = refuse("not-your-question", `${address} was not asked \`${id}\``, "Answer the question of your prompt, with its id")
  if (parts.role !== "researcher" || parts.research !== id) return yield* notYours
  yield* holdNoKey(answer)

  yield* writeFresh(Effect.gen(function*() {
    const asked = yield* records.find("research", id)
    if (asked === undefined) return yield* notYours
    const { value: current } = asked
    const { header } = current
    if (header.state !== "asked") {
      if (header.state === "answered" && answerOf(current) === answer) return undefined
      return yield* refuse("already-answered", `\`${id}\` is \`${header.state}\``, "End your turn: nobody waits for this answer")
    }
    // An answer runs to the end of the file so its own Markdown headings stay as written.
    const sections = current.sections.filter((one) => one.heading !== "Answer")
    const value = {
      ...current,
      header: { ...header, state: "answered" as const },
      sections: [...sections, ...parseBody(`## Answer\n${answer}\n`).sections]
    }
    return {
      records: [{ kind: "research" as const, id, rev: header.rev, value }],
      message: `Answer ${id}`,
      by: address
    }
  }))

  const saved = yield* records.get("research", id)
  const output = { id, to: saved.value.header.asked_by as string }
  const old = oldDelivery(saved)
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      if (old === undefined || !(yield* tx.row("outbox", { message: old }))) yield* tx.send(answeredMessage(saved))
      yield* keepAnswer(tx, call, output)
    })
  )
  return output
})

/** Repair a cut between record and message only for questions this store saw being asked. */
export const tellAnswered = Effect.gen(function*() {
  const store = yield* Store
  const sent = yield* store.rows("outbox", { kind: { in: ["research.asked", "research.answered"] } })
  const asked = new Set(sent.filter(({ kind }) => kind === "research.asked").map(({ subject }) => subject))
  if (asked.size === 0) return 0
  const told = new Set(sent.map(({ message }) => message))
  const missing = (yield* (yield* Records).list("research")).filter((one) => {
    if (one.value.header.state !== "answered" || !asked.has(one.id) || told.has(answerId(one.id))) return false
    const old = oldDelivery(one)
    return old === undefined || !told.has(old)
  })
  if (missing.length > 0) yield* store.transaction((tx) => Effect.forEach(missing, (one) => tx.send(answeredMessage(one)), { discard: true }))
  return missing.length
})
