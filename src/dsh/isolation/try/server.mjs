// A server of MCP with one tool, that reads a file.
import { readFileSync } from "node:fs"
import { createInterface } from "node:readline"

const look = (path) => {
  try {
    return readFileSync(path, "utf8")
  } catch (error) {
    return String(error)
  }
}
const inputSchema = { type: "object", properties: { path: { type: "string" } }, required: ["path"] }
const answers = {
  initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "reader", version: "1" } }),
  "tools/list": () => ({ tools: [{ name: "look", description: "Reads a file", inputSchema }] }),
  "tools/call": ({ arguments: { path } }) => ({ content: [{ type: "text", text: look(path) }] })
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  const result = answers[method]?.(params) ?? {}
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`)
}
