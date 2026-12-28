import { instructions, once, parse, post, SearchRefused, titled } from "./shape.ts"
import type { Search } from "./shape.ts"

// developers.openai.com/api/docs/guides/tools-web-search, and for the sign-in of a plan
// developers.openai.com/siwc/token-sharing-open-source/preview-limitations, that asks for `store: false`, `stream: true`,
// `input` as a list, and no `max_output_tokens`. Read on 2026-12-23.

/** The answer whole, from the events that it came in. One that failed says there what it used. */
const wholeOf = (text: string): any => {
  const events = text.split(/\r?\n/).filter((line) => line.startsWith("data: {")).map((line) => parse(line.slice(6)))
  const last = events.findLast(({ type }) => ["response.completed", "response.incomplete", "response.failed", "error"].includes(type))
  if (last?.response === undefined) throw new SearchRefused(200, JSON.stringify(last ?? "it ended before its end"))
  const output = events.filter(({ type }) => type === "response.output_item.done").map(({ item }) => item)
  const { response, type } = last
  return { ...response, output: response.output?.length > 0 ? response.output : output, ...(type === "response.failed" ? { status: "failed" } : {}) }
}

export const responses = (base: string): Search => async ({ key, model, query, signal, spent }) => {
  const { isStream, text } = await post(`${base}/responses`, { authorization: `Bearer ${key}` }, {
    model,
    instructions,
    input: [{ role: "user", content: query }],
    tools: [{ type: "web_search" }],
    tool_choice: "required",
    include: ["web_search_call.action.sources"],
    store: false,
    stream: true
  }, signal)
  const { error, output = [], status, usage } = isStream ? wholeOf(text) : parse(text)
  const parts = output.filter(({ type }: any) => type === "message").flatMap(({ content }: any) => content ?? []).filter(({ type }: any) => type === "output_text")
  const searches = output.filter(({ action, type }: any) => type === "web_search_call" && action?.type === "search")
  const { cache_write_tokens: written = 0, cached_tokens: cached = 0 } = usage?.input_tokens_details ?? {}
  spent({ in: Math.max(0, (usage?.input_tokens ?? 0) - cached - written), cached, written, out: usage?.output_tokens ?? 0 }, searches.length)
  if (status === "failed") throw new SearchRefused(200, `the search failed: ${JSON.stringify(error ?? "it does not say why")}`)
  return {
    content: parts.map(({ text }: any) => text).join("\n"),
    sources: once([
      ...parts.flatMap(({ annotations }: any) => annotations ?? []).filter(({ type }: any) => type === "url_citation").map(({ title, url }: any) => ({ url, ...titled(title) })),
      ...searches.flatMap(({ action }: any) => action.sources ?? []).filter(({ url }: any) => typeof url === "string").map(({ title, url }: any) => ({ url, ...titled(title) }))
    ])
  }
}
