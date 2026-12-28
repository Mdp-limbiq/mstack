import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { reasonOf } from "./stdio.ts"

// `mstack-only-reads <command> …`: a server of others for a role that may not write with it. It gives only the tools that
// the server itself says that only read, and answers for the rest. The server is trusted to say it.

interface Message {
  readonly id?: string | number
  readonly method?: string
  readonly params?: { readonly name?: unknown }
  readonly result?: { readonly tools?: ReadonlyArray<{ readonly name: string; readonly annotations?: { readonly readOnlyHint?: boolean } }> }
}

const [program, ...args] = process.argv.slice(2)
if (program === undefined) throw new Error("mstack-only-reads needs the command of a server")

const server = spawn(program, args, { stdio: ["pipe", "pipe", "inherit"] })
const reads = new Set<string>()
const say = (message: object) => void process.stdout.write(`${JSON.stringify(message)}\n`)

createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return
  const { id, method, params } = JSON.parse(line) as Message
  if (method === "tools/call" && id !== undefined && !reads.has(String(params?.name))) {
    const text = `\`${String(params?.name)}\` is not one of the tools that only read, and this project gives no other of this service`
    return say({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } })
  }
  server.stdin.write(`${line}\n`)
}).on("close", () => server.stdin.end())

createInterface({ input: server.stdout }).on("line", (line) => {
  let message: Message
  try {
    message = JSON.parse(line) as Message
  } catch {
    return
  }
  const tools = message.result?.tools
  if (!Array.isArray(tools)) return void process.stdout.write(`${line}\n`)
  const its = tools.filter(({ annotations }) => annotations?.readOnlyHint === true)
  for (const { name } of its) reads.add(name)
  say({ ...message, result: { ...message.result, tools: its } })
})

server.stdin.on("error", () => {})
server.on("error", (error) => {
  console.error(reasonOf(error))
  process.exitCode = 1
})
server.on("close", (code) => process.exit(code ?? 1))
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => server.kill(signal))
