import { Effect } from "effect"
import { titleOf } from "../schema/body.ts"
import type { Body } from "../schema/body.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"

// How a piece of work is named to the owner: by the title of its record, and never by an internal name.

const longest = 48

/** The first words, whole, with no mark at the ends. */
export const shorten = (text: string, most: number = longest): string => {
  const line = text.replace(/\s+/g, " ").trim().replace(/^[¿¡]+/, "").replace(/[\s.,;:?!]+$/, "")
  if (line.length <= most) return line
  const cut = line.slice(0, most)
  const words = cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : most)
  return `${words.replace(/[\s.,;:?!]+$/, "")}…`
}

/** Of a request, that may have been written with no title. */
export const requestTitle = (body: Body): string => titleOf(body) ?? shorten(firstLine(under(body, "Pedido")))

export const milestoneTitle = Effect.fnUntraced(function*(id: string) {
  const milestones = (yield* (yield* Records).find("milestones"))?.value.header.milestones ?? []
  return milestones.find((one) => one.id === id)?.title ?? id
})

/** The first line that says something, less the marks of a heading or a list. */
export const firstLine = (text: string): string =>
  (text.split("\n").find((line) => /[\p{L}\p{N}]/u.test(line)) ?? "").replace(/^\s*(#+|[-*]|\d+[.)])\s+/, "").trim()

/** Lower case letters, digits and hyphens, for a name in a path. Empty when the text has none. */
export const slugOf = (text: string, words = 5): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== "").slice(0, words).join("-")
    .slice(0, 60).replace(/-$/, "")
