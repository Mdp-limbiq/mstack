import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import type { Caller } from "../../program/caller.ts"
import { commandOf } from "../../program/contract.ts"
import type { AnyProgram } from "../../program/contract.ts"
import { execute } from "../../program/execute.ts"
import { traceOf } from "../../program/trace.ts"
import { Refused } from "../../schema/errors.ts"
import { Uuid } from "../../schema/ids.ts"

// A program as its callers run it: through the frame, that looks at who calls and at what was given.

export const supervisor: Caller = { _tag: "Supervisor" }
export const owner: Caller = { _tag: "Owner", inputIsTerminal: true }
export const role = (role: Extract<Caller, { _tag: "Role" }>["role"], address: string, more: { readonly change?: string; readonly session?: string } = {}): Caller =>
  ({ _tag: "Role", role, address, session: more.session ?? "s-1", ...(more.change === undefined ? {} : { change: more.change }) })
export const generalCto = role("general-cto", "general-cto")

export const callProgram = Effect.fnUntraced(function*(program: AnyProgram, caller: Caller, given: object, more: { readonly id?: string; readonly text?: boolean } = {}) {
  const requestId = Uuid.make(more.id ?? randomUUID())
  const parts: Array<string> = []
  const code = yield* execute(program, {
    word: "only",
    given: given as Record<string, unknown>,
    call: { caller, requestId },
    format: more.text === true ? "text" : "json",
    repeatable: more.id !== undefined,
    trace: traceOf({ requestId, program: commandOf(program.name, "only"), startedAt: 0 }, given),
    warn: () => Effect.void
  }, (text) => Effect.sync(() => void parts.push(text)))
  const text = parts.join("")
  const answers = more.text === true ? [] : text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, any>)
  return { code, text, answers }
})

/** The rule that said no. Anything else that it does is a failure of the test. */
export const refusalOf = (...all: Parameters<typeof callProgram>) =>
  Effect.flip(callProgram(...all)).pipe(
    Effect.flatMap((error) => error instanceof Refused ? Effect.succeed(error.rule) : Effect.die(error))
  )
