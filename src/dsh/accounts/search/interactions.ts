import { instructions, once, parse, post, SearchRefused, titled } from "./shape.ts"
import type { Search } from "./shape.ts"

// aistudio.google.com/docs/google-search and aistudio.google.com/api-reference/interactions-api. Read on 2026-12-23.

export const interactions = (base: string): Search => async ({ key, model, query, signal, spent }) => {
  const { text } = await post(`${base}/interactions`, { "x-goog-api-key": key }, {
    model,
    system_instruction: instructions,
    input: query,
    tools: [{ type: "google_search" }],
    store: false
  }, signal)
  const { error, status, steps = [], usage } = parse(text)
  const parts = steps.filter(({ type }: any) => type === "model_output").flatMap(({ content }: any) => content ?? []).filter(({ text }: any) => typeof text === "string")
  const queries = steps.filter(({ type }: any) => type === "google_search_call").flatMap((step: any) => step.arguments?.queries ?? [])
  const counted = (usage?.grounding_tool_count ?? []).find(({ type }: any) => type === "google_search")?.count
  const { total_cached_tokens: cached = 0, total_input_tokens: input = 0, total_output_tokens: output = 0, total_thought_tokens: thought = 0, total_tool_use_tokens: pages = 0 } = usage ?? {}
  spent({ in: Math.max(0, input - cached) + pages, cached, written: 0, out: output + thought }, Math.max(counted ?? 0, queries.length))
  if (status === "failed") throw new SearchRefused(200, `the search failed: ${JSON.stringify(error ?? "it does not say why")}`)
  return {
    content: parts.map(({ text }: any) => text).join(""),
    sources: once(parts.flatMap(({ annotations }: any) => annotations ?? []).filter(({ type }: any) => type === "url_citation").map(({ title, url }: any) => ({ url, ...titled(title) })))
  }
}
