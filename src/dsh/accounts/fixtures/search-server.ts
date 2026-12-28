import { Effect } from "effect"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

// The search of the web of each provider, with the form that its public document gives. What is not a search goes to `rest`.

export const pages = [
  { url: "https://one.example/a", title: "One" },
  { url: "https://two.example/b", title: "Two" }
] as const

export interface SearchAsked {
  readonly path: string
  readonly headers: Readonly<Record<string, unknown>>
  readonly body: any
}

const tokens = { in: 10_000, cached: 2000, written: 1000, out: 500 }
/** What one of these answers uses, as mstack counts it. */
export const usedInSearch = tokens

/** developers.openai.com/api/docs/guides/tools-web-search */
const responses = {
  status: "completed",
  output: [
    { type: "reasoning", id: "rs_1", summary: [] },
    { type: "web_search_call", id: "ws_1", status: "completed", action: { type: "search", queries: ["a"], sources: pages.map(({ url }) => ({ type: "url", url })) } },
    { type: "web_search_call", id: "ws_2", status: "completed", action: { type: "open_page", url: pages[0].url } },
    {
      type: "message",
      id: "msg_1",
      role: "assistant",
      content: [{ type: "output_text", text: "It is so.", annotations: [{ type: "url_citation", start_index: 0, end_index: 9, ...pages[1] }] }]
    }
  ],
  usage: { input_tokens: 13_000, input_tokens_details: { cached_tokens: tokens.cached, cache_write_tokens: tokens.written }, output_tokens: tokens.out, total_tokens: 13_500 }
}

/** platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool */
const messages = {
  type: "message",
  role: "assistant",
  stop_reason: "end_turn",
  content: [
    { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "a" } },
    {
      type: "web_search_tool_result",
      tool_use_id: "srvtoolu_1",
      content: pages.map((page) => ({ type: "web_search_result", ...page, encrypted_content: "x", page_age: "April 30, 2025" }))
    },
    { type: "text", text: "It is " },
    { type: "text", text: "so.", citations: [{ type: "web_search_result_location", ...pages[1], encrypted_index: "x", cited_text: "so it is" }] }
  ],
  usage: {
    input_tokens: tokens.in,
    cache_read_input_tokens: tokens.cached,
    cache_creation_input_tokens: tokens.written,
    output_tokens: tokens.out,
    server_tool_use: { web_search_requests: 1 }
  }
}

/** aistudio.google.com/api-reference/interactions-api */
const interactions = {
  status: "completed",
  steps: [
    { type: "google_search_call", id: "call_1", arguments: { queries: ["a"] } },
    { type: "google_search_result", call_id: "call_1", result: [{ search_suggestions: "<div></div>" }] },
    { type: "model_output", content: [{ type: "text", text: "It is so.", annotations: pages.toReversed().map((page) => ({ type: "url_citation", ...page, start_index: 0, end_index: 9 })) }] }
  ],
  usage: {
    total_input_tokens: 8000,
    total_cached_tokens: tokens.cached,
    total_tool_use_tokens: 4000,
    total_output_tokens: 400,
    total_thought_tokens: 100,
    grounding_tool_count: [{ type: "google_search", count: 1 }]
  }
}

const inStream = (events: ReadonlyArray<{ readonly type: string; readonly [field: string]: unknown }>) => events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("")
const eventsOf = ({ output, ...rest }: typeof responses) =>
  inStream([
    ...output.map((item, output_index) => ({ type: "response.output_item.done", output_index, item })),
    { type: "response.completed", response: { ...rest, output } }
  ])

const isSearch = ({ tools }: any) => Array.isArray(tools) && tools.some(({ type }: any) => /^(web_search(_\d+)?|google_search)$/.test(type))

export type SearchAnswer = (asked: SearchAsked, count: number) => { readonly status: number; readonly body: unknown } | undefined

export const makeSearchServer = Effect.fnUntraced(function*({ answer, rest }: { readonly answer?: SearchAnswer; readonly rest?: string } = {}) {
  const asked: Array<SearchAsked> = []
  const server = createServer(async (request, response) => {
    let text = ""
    for await (const piece of request) text += piece
    const path = request.url!
    const body = text === "" ? {} : JSON.parse(text)
    if (!isSearch(body)) {
      if (rest === undefined) return void response.writeHead(404).end()
      const { "content-length": _, connection: __, host: ___, "transfer-encoding": ____, ...headers } = request.headers
      const its = await fetch(`${rest}${path}`, { method: request.method!, headers: headers as Record<string, string>, ...(text === "" ? {} : { body: text }) })
      response.writeHead(its.status, { "content-type": its.headers.get("content-type") ?? "application/json" })
      return void response.end(await its.text())
    }
    asked.push({ path, headers: request.headers, body })
    const other = answer?.(asked.at(-1)!, asked.length)
    // A list: the events of a stream
    if (Array.isArray(other?.body)) return void response.writeHead(other.status, { "content-type": "text/event-stream" }).end(inStream(other.body))
    if (other !== undefined) return void response.writeHead(other.status, { "content-type": "application/json" }).end(JSON.stringify(other.body))
    if (path.endsWith("/responses") && body.stream === true) return void response.writeHead(200, { "content-type": "text/event-stream" }).end(eventsOf(responses))
    const whole = path.endsWith("/responses") ? responses : path.endsWith("/messages") ? messages : interactions
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(whole))
  })
  yield* Effect.acquireRelease(
    Effect.promise(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))),
    () => Effect.promise(() => new Promise((resolve) => {
      server.close(resolve)
      server.closeAllConnections()
    }))
  )
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked }
})
