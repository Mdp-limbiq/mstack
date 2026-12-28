import { Effect } from "effect"
import { sheetHash, trialHash } from "../owner/marks.ts"
import { printAddress } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import { lowerHeadings } from "../schema/body.ts"
import { Refused } from "../schema/errors.ts"
import type { DatedId } from "../schema/ids.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord } from "../services/records.ts"

// What was asked of the product role, and what it did not read yet. All of it is in the records.

export type Ask = KeptRecord<"product-ask">

/** A role's text stays inside its section of the ask. */
export const inSection = (text: string) => `\n${lowerHeadings(text.trim(), 3)}\n`

/** Use the same revision for the wake and the record that recovery will read. */
export const askWith = (ask: Ask, header: Partial<Ask["value"]["header"]>): Ask => ({
  ...ask,
  value: { ...ask.value, header: { ...ask.value.header, ...header, rev: ask.value.header.rev + 1 } }
})

export const askRecord = ({ id, value }: Ask): NewRecord => ({ kind: "product-ask", id, rev: value.header.rev - 1, value })

export const productOf = (id: string): Address => printAddress({ role: "product", ask: id as DatedId })

/** Whether nobody can say anything of it any more. A sheet or a trial that is answered waits for the owner. */
export const isAskOver = ({ value: { header } }: Ask): boolean =>
  header.state === "closed" || header.state === "dropped" || (header.for === "question" && header.state === "answered")

/** The hash of what the owner has to read of it now: the sheet, or what the role says of its trial. */
export const toRead = Effect.fnUntraced(function*({ value }: Ask) {
  if (value.header.state !== "answered" || value.header.for === "question") return undefined
  if (value.header.for === "trial") return trialHash(value)
  const sheet = yield* (yield* Records).find("product")
  return sheet === undefined ? undefined : sheetHash(sheet.value)
})

/** Only a project that `init` made has a product sheet. */
export const hasProduct = Effect.map(Effect.flatMap(Records, (records) => records.get("project")), ({ value }) => value.header.started_on !== undefined)

export const noProduct = (satisfy: string) =>
  new Refused({
    rule: "not-for-this-project",
    says: "This project did not start with this mstack, so it has no product sheet and no product role",
    satisfy
  })
export const notForThisProject = noProduct("What only the owner can say is a decision: `ask-owner`")

/** Of an answer that came too late. */
export const askOver = ({ id, value }: Ask) =>
  new Refused({ rule: "ask-over", says: `\`${id}\` is \`${value.header.state}\``, satisfy: "End your turn: nobody waits for this answer" })
