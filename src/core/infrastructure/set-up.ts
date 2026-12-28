import { Effect, Result } from "effect"
import { together } from "../records/refusals.ts"
import { Slug } from "../schema/ids.ts"
import type { Day } from "../schema/ids.ts"
import { acceptRecord, runbookRecord } from "../schema/records/index.ts"
import { infrastructureLine } from "../schema/records/project.ts"
import type { Project } from "../schema/records/project.ts"
import { Records } from "../services/records.ts"
import { keepLeakRunbook, leakRunbook, templateOf } from "./leak-runbook.ts"

// What a project has of infrastructure before anybody works in it. `init` writes it, and a project of before this
// release gets it when the supervisor starts.

/** Every project has the line. Its CTO is not the one of a line of the product. */
export const withInfrastructure = (lines: Project["lines"]): Project["lines"] => lines.includes(infrastructureLine) ? lines : [...lines, infrastructureLine]

const keepLine = Effect.gen(function*() {
  const records = yield* Records
  const { value } = yield* records.get("project")
  const { lines, rev } = value.header
  if (lines.includes(infrastructureLine)) return
  yield* records.write({
    records: [{ kind: "project", id: "", rev, value: { ...value, header: { ...value.header, lines: withInfrastructure(lines) } } }],
    message: "Give the project its line of infrastructure",
    by: "supervisor"
  })
})

/** The ones that its CTO fills, with what the records say when each one is written. */
const toBeFilled = {
  bootstrap: "Write the first step of the owner at the provider, to be filled",
  evidence: "Write how the job of production says what happens there, to be filled"
} as const
const namesToFill = Object.keys(toBeFilled) as ReadonlyArray<keyof typeof toBeFilled>
/** The runbooks that every project has. */
export const runbooksOfAll: ReadonlyArray<string> = [leakRunbook, ...namesToFill]

/** It writes nothing over one that is there. */
const keepToFill = Effect.fnUntraced(function*(name: keyof typeof toBeFilled, day: Day) {
  const records = yield* Records
  const id = Slug.make(name)
  if ((yield* records.find("runbook", id)) !== undefined) return
  const accepted = acceptRecord(runbookRecord, yield* templateOf(name), day)
  if (Result.isFailure(accepted)) return yield* together(accepted.failure)
  yield* records.write({ records: [{ kind: "runbook", id, rev: 0, value: accepted.success }], message: toBeFilled[name], by: "supervisor" })
})

export const setUpInfrastructure = Effect.fnUntraced(function*(day: Day) {
  yield* keepLine
  yield* keepLeakRunbook(day)
  yield* Effect.forEach(namesToFill, (name) => keepToFill(name, day), { discard: true })
})
