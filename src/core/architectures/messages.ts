import { Effect } from "effect"
import { deciderOf } from "../infrastructure/route.ts"
import { freeId } from "../owner/ask.ts"
import { nowTime } from "../owner/check-text.ts"
import { announcement } from "../pending/now.ts"
import { draft, proposal, readerOf, reasonFor } from "../pending/reason.ts"
import { Address } from "../schema/address.ts"
import { DatedId } from "../schema/ids.ts"
import type { Architecture } from "../schema/records/architecture.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { isOpen } from "./now.ts"
import { writeHeld } from "./write.ts"

export const readingPrefix = (id: string) => `${id.slice(0, 10)}-read-`
export const reportHeading = (address: Address) => `Reading by ${address}`
export const architectOf = (id: DatedId) => Address.make(`architect/${id}`)

/** The record and the work it leaves are committed together. */
export const assignment = Effect.fnUntraced(function*(id: DatedId, name: DatedId, holder: Address, text: string) {
  return {
    kind: "pending", id: name, rev: 0,
    value: {
      header: {
        format: "2.0", rev: 1, given_by: "supervisor", given_at: yield* nowTime, holder, about: `architecture/${id}`,
        by: null, state: "open", closed: null
      },
      before: text + "\n", sections: []
    }
  } satisfies NewRecord
})

export const handoff = Effect.fnUntraced(function*(id: DatedId, header: Architecture) {
  const drafting = header.state === "drafting"
  const name = yield* freeId("pending", `${id}-${header.state}-${header.rev}`)
  return yield* assignment(id, name, drafting ? architectOf(id) : deciderOf(header),
    drafting ? draft(id) : proposal(id))
})

/** Finish only the program's own assignment. Other pendings about the architecture stay open. */
export const finish = Effect.fnUntraced(function*({ id, value }: KeptRecord<"pending">, line: string) {
  const { header } = value
  const closed = { at: yield* nowTime, by: header.holder, line }
  return { kind: "pending", id, rev: header.rev, value: { ...value, header: { ...header, state: "done", closed } } } satisfies NewRecord
})

/** Give 2.0.3 handoffs once. Repair premature completions without changing the proposal the owner saw. */
export const restoreArchitectures = writeHeld(Effect.gen(function*() {
  const records = yield* Records
  const open = (yield* records.list("architecture")).filter(isOpen)
  if (open.length === 0) return
  const done = Map.groupBy((yield* records.list("pending")).filter(({ value: { header } }) =>
    header.given_by === "supervisor" && header.state === "done" && header.about?.startsWith("architecture/")), (one) => one.value.header.about)
  const writes: NewRecord[] = []
  for (const { id, value } of open) {
    const { header } = value
    if (header.pending === undefined) {
      const pending = yield* handoff(DatedId.make(id), header)
      writes.push(pending, { kind: "architecture", id, rev: header.rev, value: { ...value, header: { ...header, pending: [pending.id] } } })
    }
    for (const work of done.get(`architecture/${id}`) ?? []) {
      const prior = work.value.header
      // Only an explicit reading can be missing a report. A legacy reader is never requested again.
      if (readerOf(work) !== undefined) {
        if (header.state !== "proposed" || !work.id.startsWith(readingPrefix(id))) continue
        if (value.sections.some(({ heading }) => heading === reportHeading(prior.holder))) continue
      } else if (!header.pending?.includes(work.id as DatedId)) continue
      const reason = yield* reasonFor(work)
      if (reason === undefined) continue
      const next = yield* assignment(DatedId.make(id), DatedId.make(work.id), prior.holder, reason.text)
      writes.push({ ...next, rev: prior.rev })
    }
  }
  if (writes.length > 0) return { records: writes, by: "supervisor", message: "Restore the pending work of architectures" }
}), ["pending"])

export const announce = Effect.fnUntraced(function*(name: DatedId) {
  const { value } = yield* (yield* Records).get("pending", name)
  if (value.header.state === "open") yield* (yield* Store).transaction((tx) => tx.send(announcement(name, value)))
})
