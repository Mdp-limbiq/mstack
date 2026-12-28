import { Effect, Result } from "effect"
import { dirname, join } from "node:path"
import { assetPath } from "../program/assets.ts"
import { together } from "../records/refusals.ts"
import { Unavailable } from "../schema/errors.ts"
import { Slug } from "../schema/ids.ts"
import type { Day } from "../schema/ids.ts"
import { acceptRecord, runbookRecord } from "../schema/records/index.ts"
import type { Runbook } from "../schema/records/index.ts"
import { sectionOf } from "../schema/body.ts"
import type { Body } from "../schema/body.ts"
import type { RecordOf } from "../schema/records/record.ts"
import { Files } from "../services/platform.ts"
import { Records } from "../services/records.ts"

// R9: each project has written what is done when a credential leaks, before it has one of production.

export const leakRunbook = Slug.make("leak")
export const leakPath = runbookRecord.path(leakRunbook)

export const leakParts = ["How it is found", "Revoke, at once", "Another one", "Clean up", "Who used it", "Who is told"] as const

/** What the template leaves for whoever knows the providers of the project. Alone, it is a part that nobody wrote. */
const toFill = /^\s*[-*]\s*To fill:.*$/gm

/** The parts that say nothing. All of them, when there is no runbook. */
export const emptyParts = (runbook: Body | undefined): ReadonlyArray<string> =>
  leakParts.filter((part) => (runbook === undefined ? "" : sectionOf(runbook, part) ?? "").replaceAll(toFill, "").trim() === "")

/** The text of a file of `guidance/templates`. */
export const templateOf = Effect.fnUntraced(function*(name: "leak" | "bootstrap" | "evidence") {
  const damaged = (says: string) => new Unavailable({ needs: `guidance/templates/${name}.md`, says })
  const folder = yield* Effect.try({ try: () => dirname(assetPath("guidance/guides.yaml")), catch: (error) => damaged((error as Error).message) })
  return (yield* (yield* Files).readIfThere(join(folder, "templates", `${name}.md`))) ?? (yield* damaged("this build of mstack does not have it"))
})

/** The runbook with which a project starts: the procedure that holds anywhere, and what is left to fill for its providers. */
export const firstLeakRunbook = Effect.fnUntraced(function*(day: Day) {
  const content = yield* templateOf("leak")
  const accepted = acceptRecord(runbookRecord, content, day)
  if (Result.isFailure(accepted)) return yield* together(accepted.failure)
  return { path: leakPath, content, record: accepted.success as RecordOf<Runbook> }
})

/** For a project that was made or moved before its mstack had this. It writes nothing over one that is there. */
export const keepLeakRunbook = Effect.fnUntraced(function*(day: Day) {
  const records = yield* Records
  if ((yield* records.find("runbook", leakRunbook)) !== undefined) return false
  const { record } = yield* firstLeakRunbook(day)
  yield* records.write({ records: [{ kind: "runbook", id: leakRunbook, rev: 0, value: record }], message: "Write what is done when a credential leaks", by: "supervisor" })
  return true
})
