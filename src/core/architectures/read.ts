import { Effect } from "effect"
import { isOver } from "../addresses.ts"
import { deciderOf } from "../infrastructure/route.ts"
import { carryOut, toDo } from "../owner/intents.ts"
import { reading } from "../pending/reason.ts"
import type { Call } from "../program/contract.ts"
import type { architecture } from "../program/contracts/architecture.ts"
import type { InputOf } from "../program/fields.ts"
import { parseAddress, printAddress } from "../schema/address.ts"
import type { Address, Reader } from "../schema/address.ts"
import { printYaml } from "../schema/codec.ts"
import { DatedId } from "../schema/ids.ts"
import { longestBody } from "../schema/messages.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { isSession, keepAnswer } from "../stages/work/caller.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { announce, architectOf, assignment, finish, readingPrefix, reportHeading } from "./messages.ts"
import { architectureNow } from "./now.ts"
import { inBlock } from "./proposed.ts"
import { readingFor } from "./reading.ts"
import { writeHeld } from "./write.ts"

type Given = InputOf<(typeof architecture)["forms"]["read"]["input"]>

/** Even simultaneous requests about the same point have separate conversations. */
export const readArchitecture = Effect.fnUntraced(function*({ slug: id, point, whole }: Given, { address }: RoleCaller, call: Call) {
  const pending = DatedId.make(`${readingPrefix(id)}${call.requestId}`)
  const scope: Reader = point === undefined ? { mode: whole ? "whole" : "fresh", point: null } : { mode: "point", point }
  const reader = printAddress({ role: "architecture-reviewer", architecture: id, reading: pending, ...scope })
  const records = yield* Records
  yield* writeHeld(Effect.gen(function*() {
    const { record: { value: { header } } } = yield* architectureNow(id)
    if (header.state !== "proposed" || (address !== architectOf(id) && address !== deciderOf(header) && !(yield* isOver(address, architectOf(id))))) {
      return yield* refuse("not-your-architecture", `${address} cannot request a reading of ${id}`, "Only its Architect or CTO can ask about a proposal")
    }
    if (point !== undefined && (!header.points.includes(point) || (yield* records.get("architecture-point", point)).value.header.from !== id)) {
      return yield* refuse("not-your-record", `${point} is not a point of ${id}`, "Name a point of this proposal")
    }
    if ((yield* records.find("pending", pending))?.value.header.holder === reader) return undefined
    const work = yield* assignment(id, pending, reader, reading(id, scope))
    return { records: [work], message: `Request reading of ${id}`, by: address }
  }), ["pending"])
  const output = { reader, pending }
  yield* announce(pending)
  yield* (yield* Store).transaction((tx) => keepAnswer(tx, call, output))
  return output
})

/** Commit the report with completion of its pending. The intent recovers both notices after a cut. */
export const report = Effect.fnUntraced(function*(id: DatedId, text: string, { address, session }: RoleCaller, call: Call) {
  yield* holdNoKey(text)
  const parts = parseAddress(address)
  const store = yield* Store
  const row = isSession(session) ? yield* store.row("session", { id: session, state: { not: "ended" } }) : undefined
  if (row !== undefined && row.address !== address) return yield* refuse("other-eyes", "This session belongs to another address", "Use the reader's own session")
  if (parts.role !== "architecture-reviewer" || parts.architecture !== id || row?.role !== "reviewer") {
    return yield* refuse("not-your-review", "This reading belongs to another session", "Use its reader")
  }
  const plan = Effect.gen(function*() {
    const pending = yield* readingFor(address)
    if (pending === undefined) return yield* refuse("not-your-review", "No reading is pending here", "Report once from the assigned session")
    const { record: { value, path } } = yield* architectureNow(id)
    const { header } = value
    const section = { heading: reportHeading(address), text: inBlock(text) }
    const body = { what: "architecture.read", about: `architecture/${id}`, facts: { reader: address, text }, line: `Reading by ${address} in ${path}` }
    if (printYaml(body).length > longestBody) body.facts.text = `Read the report in ${path}`
    const tell = (to: Address) => ({
      kind: "happened" as const, from: "supervisor" as const, to, subject: id, body
    })
    return toDo({
      by: address, says: `Read architecture ${id}`,
      records: [yield* finish(pending, "Reported"), { kind: "architecture", id, rev: header.rev, value: { ...value, sections: [...value.sections, section] } }],
      message: [...new Set([architectOf(id), header.asked_by, deciderOf(header)])].map(tell)
    })
  })
  return yield* carryOut(call, { kind: "answer", subject: address }, plan, Effect.succeed({ subject: id as string, next: architectOf(id) }))
})
