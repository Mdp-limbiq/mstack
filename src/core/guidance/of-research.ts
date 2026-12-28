import { Effect } from "effect"
import { Refused } from "../schema/errors.ts"
import type { DatedId } from "../schema/ids.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import { Workspaces } from "../services/workspaces.ts"
import { fact, written } from "./known.ts"
import type { Known } from "./known.ts"
import type { Slots } from "./template.ts"

// The slots of who answers one question.

export const researcherSlots = Effect.fnUntraced(function*(known: Known, id: DatedId) {
  const found = yield* (yield* Records).find("research", id)
  if (found === undefined || found.value.header.state !== "asked") {
    return yield* new Refused({
      rule: "no-such-address",
      says: `${found === undefined ? `there is no question \`${id}\`` : `the question \`${id}\` is \`${found.value.header.state}\``}, so nobody is at \`${known.address}\``,
      satisfy: "Ask it with `research ask`"
    })
  }
  const { path, value } = found
  const { asked_by } = value.header
  // On reopening a 2.0.3 question, keep the context that used to have slots of its own.
  const already = [
    value.header.known,
    ...Object.entries(value.header).flatMap(([key, text]) =>
      (key === "decides" || key === "enough") && typeof text === "string" ? [`${key}: ${text}`] : [])
  ].join("\n")
  const at = known.recordAt(path)

  const slots: Slots = {
    "project.name": known.slots["project.name"],
    "project.tools": known.slots["project.tools"],
    "project.instructions": yield* known.instructions,
    "research.question": written(under(value, "Question"), path, { at, isLast: true }),
    "research.known": already.trim() === "" ? fact("nothing", path) : written(already, path, { at }),
    asked_by: fact(asked_by, path),
    "workspace.path": fact((yield* Workspaces).folderOf(known.address), path)
  }
  return { slots }
})
