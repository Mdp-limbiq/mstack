import { Effect, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { Misused } from "../schema/errors.ts"
import { Uuid } from "../schema/ids.ts"
import type { TeamRole } from "../schema/ids.ts"
import type { Caller } from "./caller.ts"
import { commandOf, toolNameOf } from "./contract.ts"
import type { AnyProgram, Contract, Form } from "./contract.ts"
import { execute, explain } from "./execute.ts"
import { now, schemaOf, strict } from "./fields.ts"
import type { Field } from "./fields.ts"
import { leaveRow, traceOf } from "./trace.ts"

// A program as a tool of a session of dsh. The same function, the same fields and the same refusals.

const isOfTool = (one: Field): boolean => one.shellOnly !== true && one.filled !== true

/** What dsh needs to offer it. It comes from the contract alone, so listing the tools of a role loads no program. */
export interface ToolShape {
  readonly name: string
  readonly program: string
  readonly word: string
  readonly description: string
  /** JSON schema, draft 2020-12. An unknown key is refused. */
  readonly inputSchema: Readonly<Record<string, unknown>>
  /** The fields that the host has to give in `filled`, because the role does not choose them. */
  readonly filled: ReadonlyArray<string>
}

/** For a schema with no fields Effect gives one that takes anything but null, and a tool has to say that it takes an object. */
const empty = { type: "object", properties: {}, additionalProperties: false }

const inputOf = (form: Form): Readonly<Record<string, unknown>> =>
  now(form.input).some(([, one]) => isOfTool(one))
    ? Schema.toJsonSchemaDocument(schemaOf(form.input, isOfTool), strict).schema as Record<string, unknown>
    : empty

const toolOf = (its: Contract, word: string, form: Form): ToolShape => ({
  name: toolNameOf(its.name, word),
  program: its.name,
  word,
  description: form.does,
  inputSchema: inputOf(form),
  filled: now(form.input).filter(([, one]) => one.filled === true).map(([key]) => key)
})

/** The tools of a role, by name: their order goes before the prompt, and has to be the same byte by byte. */
export const toolsOfRole = (contracts: ReadonlyArray<Contract>, role: TeamRole): ReadonlyArray<ToolShape> =>
  contracts.flatMap((its) =>
    Object.entries(its.forms).filter(([, form]) => form.who.includes(role)).map(([word, form]) => toolOf(its, word, form))
  ).sort((a, b) => (a.name < b.name ? -1 : 1))

export interface ToolCall {
  readonly word: string
  /** What the model gave. */
  readonly given: unknown
  /** What the host knows: which change, which question. It wins over what the model gave, which is refused if it says it. */
  readonly filled?: Readonly<Record<string, unknown>>
  readonly caller: Extract<Caller, { _tag: "Role" }>
  /** When the host can give the same one again: its result is kept, and a second call gives it. */
  readonly requestId?: Uuid
}

export interface ToolAnswer {
  readonly code: 0 | 1 | 2 | 3 | 4
  /** The same words that the command prints: the result, and what standard error would say. */
  readonly text: string
}

/**
 * Runs it for a session. It never fails: a refusal is an answer that the role reads. The host provides what `run` needs,
 * and `CallLog`.
 */
export const runTool = Effect.fnUntraced(function*(program: AnyProgram, tool: ToolCall) {
  const form = program.contract.forms[tool.word]!
  const parts: Array<string> = []
  const requestId = tool.requestId ?? Uuid.make(randomUUID())
  const trace = traceOf(
    { requestId, program: commandOf(program.name, tool.word), startedAt: performance.now() },
    { given: tool.given, filled: tool.filled }
  )
  const warn = (line: string) => Effect.logWarning(`${trace.program}: ${line}`)
  const write = (text: string) => Effect.sync(() => void parts.push(text))
  const answer = yield* Effect.gen(function*() {
    // Against the schema that the role was given, so that naming a field that the host fills is a wrong use
    yield* Schema.decodeUnknownEffect(schemaOf(form.input, isOfTool), strict)(tool.given).pipe(
      Effect.mapError((error) => new Misused({ says: error.message }))
    )
    return yield* execute(program, {
      word: tool.word,
      given: { ...(tool.given as Record<string, unknown>), ...tool.filled },
      call: { caller: tool.caller, requestId },
      format: "text",
      repeatable: tool.requestId !== undefined,
      trace,
      warn
    }, write)
  }).pipe(
    Effect.map((code) => ({ code, says: "", cause: undefined })),
    Effect.catchCause((cause) => Effect.succeed({ ...explain(cause), cause }))
  )
  yield* leaveRow(trace, answer, warn)
  return {
    code: answer.code,
    text: parts.join("") + answer.says || `${commandOf(program.name, tool.word)}: done`
  } satisfies ToolAnswer
})
