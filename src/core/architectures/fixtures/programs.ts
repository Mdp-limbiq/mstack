import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import type { Caller } from "../../program/caller.ts"
import type { AnyProgram } from "../../program/contract.ts"
import { execute } from "../../program/execute.ts"
import { traceOf } from "../../program/trace.ts"
import { roleOf } from "../../schema/address.ts"
import type { Address } from "../../schema/address.ts"
import { Uuid } from "../../schema/ids.ts"
import type { DatedId, TeamRole } from "../../schema/ids.ts"
import { Duties } from "../../services/duties.ts"
import type { DutyKind } from "../../schema/duties.ts"
import { layerDuties } from "../../duties/index.ts"
import { sessionOf } from "../../stages/fixtures/team.ts"
import type { Asked } from "../../stages/fixtures/team.ts"
import { pass } from "../../../../test/support/clock.ts"
import architecture from "../../../programs/architecture.ts"

// What the researcher, the architect and the reader of an architecture do, over the project of the tests of the changes.

/** Runs one form of a program for a role, and gives each thing that it printed with `--json`. */
export const run = Effect.fnUntraced(function*(address: Address, program: AnyProgram, word: string, given: Readonly<Record<string, unknown>>, { filled, requestId }: Asked = {}) {
  const { id: session } = yield* sessionOf(address, { change: null })
  const caller: Caller = { _tag: "Role", role: roleOf(address) as TeamRole, address, session }
  const id = requestId ?? Uuid.make(randomUUID())
  const parts: Array<string> = []
  yield* execute(program, {
    word,
    given: { ...given, ...filled },
    call: { caller, requestId: id },
    format: "json",
    repeatable: requestId !== undefined,
    trace: traceOf({ requestId: id, program: program.name, startedAt: performance.now() }, given),
    warn: () => Effect.void
  }, (text) => Effect.sync(() => void parts.push(text))) as Effect.Effect<unknown, { readonly _tag: string; readonly rule?: string; readonly says?: string }, any>
  return parts.join("").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as any)
})
export const one = (...args: Parameters<typeof run>) => Effect.map(run(...args), ([first]) => first)

/** What is owed now, of one kind. The fixture of the team only knows what `direct` asks for. */
export const owed = <A, E, R>(body: (duties: Duties["Service"]) => Effect.Effect<A, E, R>) => Effect.flatMap(Duties, body).pipe(Effect.provide(layerDuties))
export const owedOf = (kind: DutyKind) => owed(({ now }) => Effect.map(now, (all) => all.filter((duty) => duty.kind === kind)))
/** Who owes each one, and what about. */
export const owes = (kind: DutyKind) => Effect.map(owedOf(kind), (all) => all.map(({ address, subject }) => `${address}: ${subject}`))

export const written = { text: "On the server, because the PDF and the list then agree." }

export const submits = (by: Address, id: DatedId, given: Readonly<Record<string, unknown>> = {}, asked: Asked = {}) =>
  Effect.andThen(pass("1 minute"), one(by, architecture, "submit", { ...written, ...given }, { ...asked, filled: { slug: id } }))
