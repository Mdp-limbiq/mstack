import { Effect } from "effect"
import { parseAddress } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import { Records } from "../services/records.ts"

/** A legacy review row or a message alone must never open a reader session. */
export const readingFor = Effect.fnUntraced(function*(address: Address) {
  const parts = parseAddress(address)
  if (parts.role !== "architecture-reviewer" || parts.reading === undefined) return undefined
  const records = yield* Records
  const pending = yield* records.find("pending", parts.reading)
  const header = pending?.value.header
  if (header?.holder !== address || header.state !== "open" || header.given_by !== "supervisor" || header.about !== `architecture/${parts.architecture}`) return undefined
  const its = yield* records.find("architecture", parts.architecture)
  return its?.value.header.state === "proposed" ? pending : undefined
})
