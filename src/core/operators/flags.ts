import { Effect } from "effect"
import { Slug } from "../schema/ids.ts"
import type { FlagRow } from "../schema/tables/index.ts"
import type { ProjectTables, Reads } from "../services/store.ts"

/** The subject of a flag that asks for a runbook. The name alone may be the one of a change or of an item too. */
export const subjectOfRunbook = (runbook: Slug) => `runbook/${runbook}`

const supervisor = Slug.make("supervisor")

/**
 * The open flags that name one of these runbooks, the first one first. A flag of the board is of whoever found its token,
 * that chooses its subject: only one that mstack said to a CTO asks for something.
 */
export const flagsFor = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, runbooks: ReadonlyArray<Slug>) {
  const names = new Map(runbooks.map((one) => [subjectOfRunbook(one), one]))
  if (names.size === 0) return []
  const flags = yield* reads.rows("flag", { state: "open", subject: { in: [...names.keys()] } }, { order: ["at"] })
  if (flags.length === 0) return []
  const said = yield* reads.rows("event", { actor: supervisor, kind: "flag", subject: { in: [...names.keys()] } })
  return flags.filter((flag) => said.some(({ at, subject }) => subject === flag.subject && at === flag.at))
    .map((flag): { readonly flag: FlagRow; readonly runbook: Slug } => ({ flag, runbook: names.get(flag.subject)! }))
})
