import { Effect } from "effect"
import { printAddress, roleOf } from "../../schema/address.ts"
import type { Address } from "../../schema/address.ts"
import { ctoOfChange } from "../../schema/records/project.ts"
import { Records } from "../../services/records.ts"
import type { ChangeRow } from "../../schema/tables/index.ts"
import type { ChangeFacts } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import { verdictOf } from "../facts/last.ts"

export const isOfDocumenter = ({ writer }: Pick<ChangeRow, "writer">): boolean => roleOf(writer) === "documenter"

/** The CTO of a change. What the documenter writes is of no line, so the general CTO hears of it. */
export const ctoOf = (change: Pick<ChangeRow, "line" | "writer">) =>
  Effect.gen(function*() {
    const { value } = yield* (yield* Records).get("project")
    return ctoOfChange(value.header, change)
  })

export const reviewerOf = ({ change }: ChangeFacts): Address => printAddress({ role: "reviewer", change: change.name })

/** A copy for somebody that already gets the message, or that sends it, is noise. */
export const copyTo = (whom: Address, ...others: ReadonlyArray<Address>): { readonly copy_to?: Address } =>
  others.includes(whom) ? {} : { copy_to: whom }

export const isNewSubmission = (now: ChangeFacts, before: ChangeFacts): boolean => now.last?.number !== before.last?.number
export const isNewVerdict = (now: ChangeFacts, before: ChangeFacts): boolean => {
  const verdict = verdictOf(now)
  return verdict !== undefined && verdict.id !== verdictOf(before)?.id
}

/** Its writer is inside a tool of mstack, that is `submit`: the tool answers, and a message would say it twice. */
export const writerWaits = Effect.fnUntraced(function*({ change }: ChangeFacts) {
  return (yield* (yield* Store).row("session", { address: change.writer, state: "waiting" })) !== undefined
})
