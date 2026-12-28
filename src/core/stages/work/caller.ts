import { Effect, Schema } from "effect"
import type { Call } from "../../program/contract.ts"
import { Address, parseAddress } from "../../schema/address.ts"
import { Misused } from "../../schema/errors.ts"
import { ChangeName, Uuid } from "../../schema/ids.ts"
import type { Line } from "../../schema/ids.ts"
import { ctoOfLine } from "../../schema/records/project.ts"
import type { ChangeRow } from "../../schema/tables/index.ts"
import { Records } from "../../services/records.ts"
import type { ProjectWrites } from "../../services/store.ts"
import { isOfDocumenter } from "../say/who.ts"
import { refuse } from "./refuse.ts"

export interface RoleCaller {
  readonly address: Address
  readonly session: string
  readonly change: ChangeName | undefined
}

/** The role that calls. These programs are not for a person, and the frame said so already. */
export const roleOfCall = Effect.fnUntraced(function*({ caller }: Call) {
  if (caller._tag !== "Role" || !Schema.is(Address)(caller.address)) {
    return yield* new Misused({ says: "only a role in its session runs this" })
  }
  const { address, change, session } = caller
  return { address, session, change: Schema.is(ChangeName)(change) ? change : undefined } satisfies RoleCaller
})

export const isSession = Schema.is(Uuid)

/** A CTO decides over its line. The general CTO decides over all of them. */
export const holdLine = Effect.fnUntraced(function*(address: Address, line: Line, what: string) {
  const parts = parseAddress(address)
  if (parts.role !== "line-cto" && parts.role !== "infrastructure-cto") return
  const { value } = yield* (yield* Records).get("project")
  const its = ctoOfLine(value.header, line)
  if (its === address) return
  return yield* refuse("not-your-line", `${what} is of the line ${line}`, `Ask ${its}, or the general CTO`)
})

/** Who may say something of an open change: who writes it, and its CTO. The documenter has only the pages that it writes. */
export const holdChange = Effect.fnUntraced(function*(address: Address, change: ChangeRow) {
  if (change.writer === address) return
  const { role } = parseAddress(address)
  if (role === "documenter") {
    return yield* refuse("only-documents", `${change.writer} writes ${change.name}`, "Only what you write yourself is yours. Tell a CTO what is wrong in the others")
  }
  if ((role === "line-cto" || role === "infrastructure-cto") && isOfDocumenter(change)) {
    return yield* refuse("not-your-line", `${change.name} is of the documenter`, "The general CTO decides over it")
  }
  yield* holdLine(address, change.line, change.name)
})

/** What this call answers if somebody repeats it, in the transaction of what it did. */
export const keepAnswer = (tx: ProjectWrites, { kept }: Pick<Call, "kept">, output: unknown) => {
  const row = kept?.(output)
  return row === undefined ? Effect.void : tx.keepCall(row)
}
