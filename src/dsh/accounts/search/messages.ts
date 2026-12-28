import type { WebSearchSource } from "@deepseek-ai/dsh-web"
import { instructions, maxOutput, once, parse, post, SearchRefused, titled } from "./shape.ts"
import type { Search } from "./shape.ts"

// platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool, and api-docs.deepseek.com/guides/anthropic_api, that
// has the same shape. Read on 2026-12-23.

/** Of one question. Each one is charged. */
const mostSearches = 3
/** The provider stops a long turn, and it goes on when what it wrote is given back. */
const mostPauses = 2

/** "April 30, 2025". The other forms, such as "3 days ago", are not a date. */
const dated = (age: unknown) => {
  const at = typeof age === "string" && /\d{4}$/.test(age) ? Date.parse(`${age} UTC`) : Number.NaN
  return Number.isNaN(at) ? {} : { publishedAt: new Date(at).toISOString().slice(0, 10) }
}

export const messages = (base: string, more: object = {}): Search => async ({ key, model, query, signal, spent }) => {
  const conversation: Array<object> = [{ role: "user", content: `Search the web for this: ${query}` }]
  const content: Array<any> = []
  for (let pauses = 0;; pauses += 1) {
    const { text } = await post(`${base}/messages`, { "x-api-key": key, "anthropic-version": "2023-06-01" }, {
      model,
      max_tokens: maxOutput,
      system: instructions,
      messages: conversation,
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: mostSearches }],
      ...more
    }, signal)
    const answer = parse(text)
    const { cache_creation_input_tokens: written = 0, cache_read_input_tokens: cached = 0, input_tokens: input = 0, output_tokens: out = 0, server_tool_use: tools } = answer.usage ?? {}
    // The searches: the ones that it charges
    spent({ in: input, cached: cached ?? 0, written: written ?? 0, out }, tools?.web_search_requests ?? 0)
    content.push(...(answer.content ?? []))
    if (answer.stop_reason !== "pause_turn" || pauses === mostPauses) break
    conversation.push({ role: "assistant", content: answer.content })
  }
  const texts = content.filter(({ type }) => type === "text")
  const results = content.filter(({ type }) => type === "web_search_tool_result").map((one) => one.content)
  const found = results.filter(Array.isArray).flat()
  const failed = results.find((one) => !Array.isArray(one))
  if (found.length === 0 && failed !== undefined) throw new SearchRefused(200, `the search failed: ${failed?.error_code ?? "it does not say why"}`)
  return {
    content: texts.map(({ text }) => text).join(""),
    sources: once([
      ...texts.flatMap(({ citations }) => citations ?? []).filter(({ url }) => typeof url === "string").map(({ cited_text, title, url }): WebSearchSource => ({
        url, ...titled(title), ...(typeof cited_text === "string" ? { snippet: cited_text } : {})
      })),
      ...found.filter(({ url }) => typeof url === "string").map(({ page_age, title, url }): WebSearchSource => ({ url, ...titled(title), ...dated(page_age) }))
    ])
  }
}
