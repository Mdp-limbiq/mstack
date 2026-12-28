import { Effect } from "effect"
import { freeId } from "../owner/ask.ts"
import { forAsker } from "../pending/reason.ts"
import type { Call } from "../program/contract.ts"
import type { architecture } from "../program/contracts/architecture.ts"
import type { InputOf } from "../program/fields.ts"
import type { Architecture } from "../schema/records/architecture.ts"
import { proposedHeading } from "../schema/records/architecture.ts"
import { Records } from "../services/records.ts"
import type { NewRecord } from "../services/records.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { tell } from "./ask.ts"
import { handedOf } from "./handed.ts"
import { architectOf, assignment, finish, handoff } from "./messages.ts"
import { architectureNow } from "./now.ts"
import { inBlock } from "./proposed.ts"
import { writeHeld } from "./write.ts"

type Given = InputOf<(typeof architecture)["forms"]["submit"]["input"]>

/** Append the new text without allowing its headings to overwrite the history or the proposed file. */
export const submitArchitecture = Effect.fnUntraced(function*(given: Given, { address }: RoleCaller, call: Call) {
  const { slug: id, text } = given
  if (address !== architectOf(id)) return yield* refuse("not-your-architecture", `Only architect/${id} can hand over this architecture`, "Hand over your own")
  yield* holdNoKey([text, given.target, given.stage, JSON.stringify(given)].join("\n"))
  const records = yield* Records
  yield* writeHeld(Effect.gen(function*() {
    const { record: { value } } = yield* architectureNow(id)
    const before = value.header
    if (before.submitted === call.requestId) return undefined
    const header: Architecture = {
      ...before, state: "proposed", rev: before.rev + 1, submitted: call.requestId,
      level: (given.points ?? before.points).length === 0 ? 1 : 2, model: given.model ?? before.model,
      points: [...new Set(given.points ?? before.points)], conditions: given.conditions ?? before.conditions,
      credentials: given.credentials ?? before.credentials ?? []
    }
    const decision = yield* handoff(id, header)
    const work = [decision]
    const decider = decision.value.header.holder
    if (header.asked_by !== decider) {
      const name = yield* freeId("pending", `${id}-asked-${header.rev}`)
      work.push(yield* assignment(id, name, header.asked_by, forAsker(id, decider)))
    }
    const file = header.kind === "target" ? given.target : header.kind === "stage" ? given.stage : undefined
    const sections = value.sections.map((one) => file !== undefined && one.heading === proposedHeading ? { ...one, heading: "Previous proposal" } : one)
    sections.push({ heading: "Text", text: inBlock(text) })
    if (file !== undefined) sections.push({ heading: proposedHeading, text: inBlock(file) })
    const next = { header: { ...header, pending: work.map(({ id }) => id) }, before: value.before, sections }
    yield* handedOf(id, next)
    const writes: NewRecord[] = [{ kind: "architecture", id, rev: before.rev, value: next }, ...work]
    for (const name of before.pending ?? []) {
      const prior = yield* records.get("pending", name)
      if (prior.value.header.state === "open") {
        if (before.state === "drafting") writes.push(yield* finish(prior, "Submitted"))
        else writes.push({ kind: "pending", id: prior.id, rev: prior.value.header.rev, value: {
          ...prior.value, header: { ...prior.value.header, state: "dropped", closed: { by: "supervisor", at: decision.value.header.given_at, line: "Replaced by a new proposal" } }
        } })
      }
    }
    return { records: writes, message: `Submit architecture ${id}`, by: address }
  }), ["pending"])
  return yield* tell(id, call)
})
