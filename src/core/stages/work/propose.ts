import { Effect } from "effect"
import type { Address } from "../../schema/address.ts"
import { ItemId } from "../../schema/ids.ts"
import type { Uuid } from "../../schema/ids.ts"
import type { Proposal } from "../../schema/records/review.ts"
import { titleOf } from "../../schema/body.ts"
import type { ChangeRow } from "../../schema/tables/index.ts"
import { Records } from "../../services/records.ts"
import type { NewRecord } from "../../services/records.ts"
import { writeFresh } from "./write.ts"

/** `WEB-014` has the letters `WEB`, and an item of a line with none yet takes its name. */
const lettersOf = (id: string) => id.slice(0, id.lastIndexOf("-"))

const nextNumber = (ids: ReadonlyArray<string>, letters: string) =>
  Math.max(0, ...ids.filter((id) => lettersOf(id) === letters).map((id) => Number(id.slice(letters.length + 1))).filter(Number.isInteger)) + 1

const oneLine = (text: string) => text.trim().replace(/\s+/g, " ")

/**
 * What a review found that does not block becomes items in the state `proposed`. Each one says of which review it is, so
 * giving the verdict again after a cut writes none twice.
 */
export const propose = Effect.fnUntraced(function*(proposals: ReadonlyArray<Proposal>, about: { readonly change: ChangeRow; readonly review: Uuid; readonly by: Address }) {
  const { by, change, review } = about
  if (proposals.length === 0) return
  yield* writeFresh(Effect.gen(function*() {
    const known = yield* (yield* Records).list("backlog")
    const mark = `Found by the review ${review} of \`${change.name}\`.`
    const mine = known.filter(({ value }) => value.before.includes(mark)).map(({ value }) => titleOf(value))
    const missing = proposals.filter(({ title }) => !mine.includes(oneLine(title)))
    if (missing.length === 0) return undefined
    const letters = change.item === null ? change.line.toUpperCase().replace(/^(?=\d)/, "L") : lettersOf(change.item)
    const first = nextNumber(known.map(({ id }) => id), letters)
    const records = missing.map(({ text, title }, at): NewRecord => {
      const id = ItemId.make(`${letters}-${String(first + at).padStart(3, "0")}`)
      return {
        kind: "backlog",
        id,
        rev: 0,
        value: {
          header: {
            format: "2.0",
            rev: 1,
            id,
            line: change.line,
            milestone: null,
            priority: lastPriority,
            state: "proposed",
            request: null,
            after: [],
            blocked_by: null,
            serves: `What the review of ${change.name} found`,
            opens: "cto"
          },
          before: `# ${oneLine(title)}\n\n${mark}\n\n${text.trim().split("\n").map((line) => `> ${line}`.trimEnd()).join("\n")}\n`,
          sections: []
        }
      }
    })
    return { records, message: `Propose what the review of ${change.name} found`, by }
  }))
})

/** After all the ones that somebody ordered. */
const lastPriority = 1000
