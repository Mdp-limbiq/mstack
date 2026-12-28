import { Effect } from "effect"
import { Refused } from "../schema/errors.ts"
import { isTheOwner } from "./caller.ts"
import type { Caller } from "./caller.ts"
import type { Form } from "./contract.ts"
import { decodeInput } from "./execute.ts"
import { readFields } from "./input.ts"

// What is looked at on the owner's computer before a command goes to a server. It may be kept there for hours, and what is
// wrong in it has to be said to whoever is giving it.

/**
 * Its input, and that the one that only the owner may give is given by them: the server hears who calls, and has no terminal
 * and no chat to look at. With nothing to do, `account use` only reads.
 */
export const checkBeforeItGoes = Effect.fnUntraced(function*(
  its: Form,
  given: Readonly<Record<string, unknown>>,
  input: Uint8Array | undefined,
  caller: Caller
) {
  const fields = input === undefined ? {} : yield* readFields(its, input)
  const { words } = yield* decodeInput(its, { ...given, ...fields })
  const does = Object.keys(given).length > 0
  if (its.refusals.includes("not-the-owner") && does && !isTheOwner(caller, typeof words === "string" ? words : undefined)) {
    return yield* new Refused({
      rule: "not-the-owner",
      says: "Only the owner does this",
      satisfy: "Run it in a terminal, or from the registered chat with what the owner wrote on standard input"
    })
  }
})
