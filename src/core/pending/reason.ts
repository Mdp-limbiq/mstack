import { Effect } from "effect"
import { deciderOf } from "../infrastructure/route.ts"
import { parseAddress } from "../schema/address.ts"
import type { Reader } from "../schema/address.ts"
import type { DatedId } from "../schema/ids.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"
import { factKey, textOf } from "./now.ts"

export const openItems = "Open each one with `open`, or mark it blocked with `record put backlog` and give the reason in `blocked_by`."
export const draft = (id: string) => `Write architecture ${id}. Submit the draft with \`architecture submit\`.`
export const proposal = (id: string) =>
  `Read architecture ${id}. Decide the proposal with \`architecture decide\`, ask for a reader with \`architecture read\`, ` +
  "or use `ask-owner` with `architecture` if only the owner can close it. Whoever asked for it can use `architecture drop`."
export const forAsker = (id: string, decider: string) =>
  `Read architecture ${id}. ${decider} decides it with \`architecture decide\`. You can drop it with \`architecture drop\`.`
export const reading = (id: string, { point, mode }: Reader) =>
  `Read ${point ?? mode} of ${id}. Report with \`review --architecture\`.`

/** Leave long lists in the record and keep the command even after a long quotation from the owner. */
export const reminder = (text: string) => {
  const brief = text.replace(/ with «[^]*»\. Close it with those words/, ". Close it with the owner's words")
  return brief.split("\n\n- ", 1)[0]!
}

/** A requested reading names its pending in the address. Other work given to that reader does not. */
export const readerOf = ({ id, value: { header } }: KeptRecord<"pending">) => {
  if (header.given_by !== "supervisor" || !header.about?.startsWith("architecture/")) return
  const parts = parseAddress(header.holder)
  if (parts.role === "architecture-reviewer" && parts.reading === id && header.about === `architecture/${parts.architecture}`) return parts
}

/** Only the supervisor's own assignments depend on the fact. The subject alone is not an assignment. */
export const reasonFor = Effect.fnUntraced(function*(work: KeptRecord<"pending">) {
  const { id, value } = work
  const { about, given_by, holder } = value.header
  if (given_by !== "supervisor") return
  if (factKey(id, value.header) !== undefined) {
    // An earlier opening named only the first way out. Keep the list and the owner's words intact.
    const text = textOf(value).replace(/^(There is room on .*?\. )Open each one with `open`\./, `$1${openItems}`)
    return { text }
  }
  if (!about?.startsWith("architecture/")) return
  const reader = readerOf(work)
  if (reader !== undefined) return { text: reading(reader.architecture, reader) }
  const name = about.slice("architecture/".length)
  const header = (yield* (yield* Records).find("architecture", name))?.value.header
  if (!header?.pending?.includes(id as DatedId)) return
  if (header.state === "drafting") return { text: draft(name) }
  if (header.state === "proposed") {
    const decider = deciderOf(header)
    if (holder === decider) return { text: proposal(name), deciding: name }
    return { text: forAsker(name, decider) }
  }
})
