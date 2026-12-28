import type { Form, ModelRequest } from "./request.ts"
import type { Answer, Refusal, Usage } from "./script.ts"

type Json = Readonly<Record<string, unknown>>

export interface Written {
  readonly events: ReadonlyArray<{ readonly type: string; readonly data: Json }>
  /** How many of them are sent before `holdInside` and `cut`. */
  readonly start: number
  /** The same answer in one piece, for a request with no `stream`. */
  readonly whole: Json
}

const usageOf = (request: ModelRequest, answer: Answer): Usage => ({
  input: Math.ceil(request.body.length / 4),
  cached: 0,
  written: 0,
  output: Math.ceil(JSON.stringify([answer.think, answer.say, answer.calls]).length / 4),
  ...answer.usage
})

/** Three pieces of a text, never cut in the middle of a letter. */
const pieces = (text: string): ReadonlyArray<string> => {
  const letters = Array.from(text)
  const size = Math.max(1, Math.ceil(letters.length / 3))
  return Array.from({ length: Math.ceil(letters.length / size) }, (_, at) =>
    letters.slice(at * size, (at + 1) * size).join(""))
}

/** The events in their order. `start` is after the first one that has a piece of the answer. */
const recorder = (numbered: boolean) => {
  const events: Array<{ readonly type: string; readonly data: Json }> = []
  let start = 0
  const add = (type: string, data: Json) => {
    events.push({ type, data: { type, ...(numbered ? { sequence_number: events.length } : {}), ...data } })
  }
  const addPiece = (type: string, data: Json) => {
    add(type, data)
    start ||= events.length
  }
  return { add, addPiece, done: (whole: Json): Written => ({ events, start: start || 1, whole }) }
}

const responses = (request: ModelRequest, answer: Answer): Written => {
  const { add, addPiece, done } = recorder(true)
  const usage = usageOf(request, answer)
  const response = { id: `resp_${request.number}`, object: "response", created_at: 0, model: request.model }
  add("response.created", { response: { ...response, status: "in_progress", output: [] } })

  const output: Array<Json> = []
  const item = (first: Json, last: Json, middle: (at: Json) => void) => {
    const output_index = output.length
    add("response.output_item.added", { output_index, item: first })
    middle({ output_index, item_id: first["id"] })
    add("response.output_item.done", { output_index, item: last })
    output.push(last)
  }

  const { think, say } = answer
  if (think !== undefined) {
    const base = { type: "reasoning", id: `rs_${request.number}` }
    const part = { type: "summary_text", text: think }
    item({ ...base, summary: [] }, { ...base, summary: [part] }, (place) => {
      const at = { ...place, summary_index: 0 }
      add("response.reasoning_summary_part.added", { ...at, part: { ...part, text: "" } })
      for (const delta of pieces(think)) addPiece("response.reasoning_summary_text.delta", { ...at, delta })
      add("response.reasoning_summary_text.done", { ...at, text: think })
      add("response.reasoning_summary_part.done", { ...at, part })
    })
  }
  if (say !== undefined) {
    const base = { type: "message", id: `msg_${request.number}`, role: "assistant" }
    const part = { type: "output_text", text: say, annotations: [] }
    const last = { ...base, status: "completed", content: [part] }
    item({ ...base, status: "in_progress", content: [] }, last, (place) => {
      const at = { ...place, content_index: 0 }
      add("response.content_part.added", { ...at, part: { ...part, text: "" } })
      for (const delta of pieces(say)) addPiece("response.output_text.delta", { ...at, delta })
      add("response.output_text.done", { ...at, text: say })
      add("response.content_part.done", { ...at, part })
    })
  }
  for (const [index, { args, tool }] of (answer.calls ?? []).entries()) {
    const own = `${request.number}_${index}`
    const base = { type: "function_call", id: `fc_${own}`, call_id: `call_${own}`, name: tool }
    const text = JSON.stringify(args)
    const last = { ...base, status: "completed", arguments: text }
    item({ ...base, status: "in_progress", arguments: "" }, last, (at) => {
      for (const delta of pieces(text)) addPiece("response.function_call_arguments.delta", { ...at, delta })
      add("response.function_call_arguments.done", { ...at, name: tool, arguments: text })
    })
  }

  const whole = {
    ...response,
    status: "completed",
    output,
    usage: {
      input_tokens: usage.input,
      input_tokens_details: { cached_tokens: usage.cached },
      output_tokens: usage.output,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: usage.input + usage.output
    }
  }
  add("response.completed", { response: whole })
  return done(whole)
}

const messages = (request: ModelRequest, answer: Answer): Written => {
  const { add, addPiece, done } = recorder(false)
  const usage = usageOf(request, answer)
  // This form counts apart what came from the cache.
  const reading = {
    input_tokens: Math.max(0, usage.input - usage.cached - usage.written),
    cache_read_input_tokens: usage.cached,
    cache_creation_input_tokens: usage.written
  }
  const message = { id: `msg_${request.number}`, type: "message", role: "assistant", model: request.model }
  const stop = { stop_reason: answer.calls?.length ? "tool_use" : "end_turn", stop_sequence: null }
  add("message_start", {
    message: { ...message, content: [], stop_reason: null, stop_sequence: null, usage: { ...reading, output_tokens: 1 } }
  })

  const content: Array<Json> = []
  const block = (first: Json, last: Json, deltas: ReadonlyArray<Json>) => {
    const index = content.length
    add("content_block_start", { index, content_block: first })
    for (const delta of deltas) addPiece("content_block_delta", { index, delta })
    add("content_block_stop", { index })
    content.push(last)
  }

  const { say, think } = answer
  if (think !== undefined) {
    const signature = `signature_${request.number}`
    const deltas = pieces(think).map((thinking): Json => ({ type: "thinking_delta", thinking }))
    block({ type: "thinking", thinking: "", signature: "" }, { type: "thinking", thinking: think, signature }, [
      ...deltas,
      { type: "signature_delta", signature }
    ])
  }
  if (say !== undefined) {
    block({ type: "text", text: "" }, { type: "text", text: say }, pieces(say).map((text) => ({ type: "text_delta", text })))
  }
  for (const [index, { args, tool }] of (answer.calls ?? []).entries()) {
    const base = { type: "tool_use", id: `toolu_${request.number}_${index}`, name: tool }
    const deltas = pieces(JSON.stringify(args)).map((partial_json) => ({ type: "input_json_delta", partial_json }))
    block({ ...base, input: {} }, { ...base, input: args }, deltas)
  }

  add("message_delta", { delta: stop, usage: { output_tokens: usage.output } })
  add("message_stop", {})
  return done({ ...message, content, ...stop, usage: { ...reading, output_tokens: usage.output } })
}

export const writeAnswer = (request: ModelRequest, answer: Answer): Written =>
  request.form === "responses" ? responses(request, answer) : messages(request, answer)

export const writeRefusal = (form: Form, { code, message }: Pick<Refusal, "code" | "message">): Json => {
  const error = { type: code, code, message }
  return form === "responses" ? { error } : { type: "error", error }
}
