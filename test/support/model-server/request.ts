/** The two ways of asking a model that dsh speaks here. */
export type Form = "responses" | "messages"

export interface Entry {
  readonly kind: "user" | "assistant" | "call" | "result"
  readonly text: string
  /** Of a call. */
  readonly tool?: string
  /** What joins a call and its result. */
  readonly id?: string
}

export interface ModelRequest {
  /** From 1, in the order of arrival. */
  readonly number: number
  /** When it arrived, in milliseconds of the clock. */
  readonly at: number
  readonly form: Form
  readonly path: string
  readonly headers: Readonly<Record<string, string>>
  /** Exactly what arrived. */
  readonly body: Buffer
  readonly json: Readonly<Record<string, unknown>>
  readonly model: string
  readonly effort: string | undefined
  /** The key or token that it came with. A test only has made up ones. */
  readonly credential: string
  readonly system: string
  readonly conversation: ReadonlyArray<Entry>
  readonly tools: ReadonlyArray<string>
  /** Whose script answered. Undefined when none did. */
  session: string | undefined
  outcome: "waiting" | "answered" | "refused" | "cut" | "the client left"
}

type Json = Readonly<Record<string, unknown>>
const object = (value: unknown): Json => value !== null && typeof value === "object" ? value as Json : {}
const list = (value: unknown): ReadonlyArray<Json> => Array.isArray(value) ? value.map(object) : []

/** The text of a content, that is a text or a list of parts. */
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : list(content).map((part) => typeof part["text"] === "string" ? part["text"] : "").filter(Boolean).join("\n")

/** A group of tools has its own ones inside. */
const toolNames = (value: unknown): ReadonlyArray<string> =>
  list(value).flatMap((tool) => Array.isArray(tool["tools"]) ? toolNames(tool["tools"]) : [String(tool["name"] ?? tool["type"])])

// Both forms may also bring tools in the middle of the conversation, so that what goes before it stays the same.

const fromResponses = (json: Json) => {
  const system = [textOf(json["instructions"])]
  const tools = [...toolNames(json["tools"])]
  const conversation: Array<Entry> = []
  const input = typeof json["input"] === "string" ? [{ role: "user", content: json["input"] }] : list(json["input"])
  for (const item of input as ReadonlyArray<Json>) {
    const id = String(item["call_id"] ?? "")
    if (item["type"] === "additional_tools" || item["type"] === "tool_search_output") {
      tools.push(...toolNames(item["tools"]))
    } else if (item["type"] === "function_call" || item["type"] === "custom_tool_call") {
      const text = String(item["arguments"] ?? item["input"] ?? "")
      conversation.push({ kind: "call", text, tool: String(item["name"]), id })
    } else if (item["type"] === "function_call_output" || item["type"] === "custom_tool_call_output") {
      conversation.push({ kind: "result", text: textOf(item["output"]), id })
    } else if (item["role"] === "system" || item["role"] === "developer") {
      system.push(textOf(item["content"]))
    } else if (item["role"] === "user" || item["role"] === "assistant") {
      conversation.push({ kind: item["role"], text: textOf(item["content"]) })
    }
  }
  return { system, tools, conversation, effort: object(json["reasoning"])["effort"] }
}

const fromMessages = (json: Json) => {
  const system = [textOf(json["system"])]
  const tools = [...toolNames(json["tools"])]
  let effort = object(json["output_config"])["effort"]
  const conversation: Array<Entry> = []
  for (const { content, output_config, role } of list(json["messages"])) {
    if (role === "system") {
      system.push(textOf(content))
      const added = list(content).filter((part) => part["type"] === "tool_addition")
      tools.push(...toolNames(added.map((part) => object(part["tool"])["definition"])))
      effort = object(output_config)["effort"] ?? effort
      continue
    }
    const kind = role === "assistant" ? "assistant" : "user"
    if (typeof content === "string") conversation.push({ kind, text: content })
    for (const part of list(content)) {
      const id = String(part["id"] ?? part["tool_use_id"] ?? "")
      if (part["type"] === "text") conversation.push({ kind, text: String(part["text"]) })
      if (part["type"] === "tool_use") {
        conversation.push({ kind: "call", text: JSON.stringify(part["input"]), tool: String(part["name"]), id })
      }
      if (part["type"] === "tool_result") conversation.push({ kind: "result", text: textOf(part["content"]), id })
    }
  }
  return { system, tools, conversation, effort }
}

export const readRequest = (
  number: number,
  form: Form,
  path: string,
  headers: Readonly<Record<string, string>>,
  body: Buffer
): ModelRequest => {
  const json = object(JSON.parse(body.toString("utf8")))
  const { conversation, effort, system, tools } = form === "responses" ? fromResponses(json) : fromMessages(json)
  return {
    number,
    at: Date.now(),
    form,
    path,
    headers,
    body,
    json,
    model: String(json["model"]),
    effort: typeof effort === "string" ? effort : undefined,
    credential: headers["x-api-key"] ?? headers["authorization"]?.replace(/^Bearer /, "") ?? "",
    system: system.filter(Boolean).join("\n"),
    conversation,
    tools: [...new Set(tools)],
    session: undefined,
    outcome: "waiting"
  }
}

/** How many bytes at the start of two requests are the same: what a cache of prompts can serve again. */
export const sameStart = (a: ModelRequest, b: ModelRequest) => {
  const most = Math.min(a.body.length, b.body.length)
  let at = 0
  while (at < most && a.body[at] === b.body[at]) at++
  return at
}
