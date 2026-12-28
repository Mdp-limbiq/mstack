import { Effect } from "effect"
import { printAddress } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import { Slug } from "../schema/ids.ts"
import type { Body } from "../schema/body.ts"
import type { Runbook } from "../schema/records/index.ts"
import { Records } from "../services/records.ts"

/** A runbook of the records, with who runs it. */
export interface KnownRunbook extends Pick<Runbook, "cto" | "schedule"> {
  readonly name: Slug
  readonly address: Address
  readonly path: string
  /** What it says, whole. */
  readonly text: string
}

const textOf = ({ before, sections }: Body) =>
  [before, ...sections.map(({ heading, text }) => `## ${heading}\n${text}`)].join("").trim()

/** All of them, by their name. */
export const runbooksNow = Effect.gen(function*() {
  const all = yield* (yield* Records).list("runbook")
  return all.map(({ id, path, value }): KnownRunbook => ({
    name: Slug.make(id),
    address: printAddress({ role: "operator", area: value.header.area }),
    cto: value.header.cto,
    schedule: value.header.schedule,
    path,
    text: textOf(value)
  })).sort((a, b) => (a.name < b.name ? -1 : 1))
})
