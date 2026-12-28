import { Effect } from "effect"
import { Refused } from "../schema/errors.ts"
import type { DatedId } from "../schema/ids.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"

export const isOpen = ({ value: { header: { state } } }: KeptRecord<"architecture">) => state === "drafting" || state === "proposed"

export const noSuchArchitecture = (id: string) =>
  new Refused({ rule: "no-such-architecture", says: `there is no open architecture \`${id}\``, satisfy: "`record list architecture` has the ones that there are" })

export const architectureNow = Effect.fnUntraced(function*(id: DatedId) {
  const record = yield* (yield* Records).find("architecture", id)
  if (record === undefined || !isOpen(record)) return yield* noSuchArchitecture(id)
  return { id, record }
})
export type ArchitectureNow = Effect.Success<ReturnType<typeof architectureNow>>
