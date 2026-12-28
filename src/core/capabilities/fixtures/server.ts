import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { url } from "node:inspector"
import { join } from "node:path"
import { createInterface } from "node:readline"

// A server of others: `server.ts <log> [dies | no-tools | alone | needs=<file>]`. `alone` wants its folder for itself, and answers once two
// were started. It writes each start in the log, with what it was
// given and whether it could write beside the folder where the servers are.

const [log, broken] = process.argv.slice(2)
const say = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
const tool = (name: string, readOnlyHint?: boolean) => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: {} },
  ...(readOnlyHint === undefined ? {} : { annotations: { readOnlyHint } })
})

if (log !== undefined) {
  const { SERVICE_TOKEN: token } = process.env
  const inherited = execFileSync("sh", ["-c", "echo ${SERVICE_TOKEN:-none}"], { encoding: "utf8", env: { ...process.env } }).trim()
  let isHeld = false
  try {
    writeFileSync(join(process.cwd(), "../../../../outside"), "")
  } catch {
    isHeld = true
  }
  appendFileSync(log, `${JSON.stringify({ token, inherited, isHeld, cwd: process.cwd(), pid: process.pid })}\n`)
}
if (broken === "dies") {
  console.error("there is no such package")
  process.exit(3)
}
const needs = broken?.startsWith("needs=") ? broken.slice("needs=".length) : undefined
if (needs !== undefined && !existsSync(needs)) {
  console.error(`${needs} is not there`)
  process.exit(4)
}
if (broken === "alone") {
  mkdirSync("mine")
  while (readFileSync(log!, "utf8").trim().split("\n").length < 2) await new Promise((resolve) => setTimeout(resolve, 20))
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line) as { readonly id?: number; readonly method: string; readonly params: { readonly name?: string } }
  if (id === undefined) return
  if (method === "initialize") return say({ id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "others", version: "1.4.0" } } })
  if (method === "tools/list") return say({ id, result: { tools: broken === "no-tools" ? [] : [tool("find", true), tool("remove", false), tool("change")] } })
  if (method === "tools/call" && params.name === "debugger") return say({ id, result: { content: [{ type: "text", text: url() ?? "none" }] } })
  if (method === "tools/call") return say({ id, result: { content: [{ type: "text", text: `${params.name} was done` }] } })
  say({ id, error: { code: -32601, message: "no such method" } })
})
