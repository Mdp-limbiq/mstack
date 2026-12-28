import { Effect } from "effect"
import { fact } from "../guidance/known.ts"
import type { Known } from "../guidance/known.ts"
import { code } from "../guidance/words.ts"
import { Records } from "../services/records.ts"

/** The sheet as it is, for who brings it about: also before there is one. A project that did not start with this mstack has none. */
export const sheetSlot = Effect.fnUntraced(function*({ project, recordAt, role }: Known) {
  if (project.started_on === undefined) return undefined
  const sheet = yield* (yield* Records).find("product")
  if (sheet === undefined) return fact("there is none yet", "product.md")
  const { path, value: { header: { state } } } = sheet
  // The owner's chat may be on another computer
  return fact(`${role === "controller" ? "`mstack record get product`" : code(recordAt(path))} (${state})`, path)
})
