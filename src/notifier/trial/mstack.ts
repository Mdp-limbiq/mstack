import { Effect } from "effect"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { findPlace } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import type { AnyProgram } from "../../core/program/contract.ts"
import { runAsProcess } from "../../core/program/shell.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { layer as files } from "../../platform/files.ts"
import hook from "../../programs/hook.ts"
import notifier from "../../programs/notifier.ts"
import wait from "../../programs/wait.ts"
import { layerAskFrom } from "../ask.ts"
import { hooksMissing } from "../chat-file.ts"
import { hookLayer, notifierLayer } from "../layers.ts"
import { isTool, trialAt, write } from "./folder.ts"
import type { Tool } from "./folder.ts"
import { others } from "./others.ts"

// The `mstack` of a trial: the notifier, the wait and the hooks are the real ones, and what they ask is of the trial.
// `bin/mstack` of the trial's folder runs it, and leaves in the log when each call started, ended and what it printed.

const [name = "", ...args] = process.argv.slice(2)
const trial = trialAt(process.env["MSTACK_TRIAL"]!)
const its = others(trial)
const ask = layerAskFrom((path) => (path in its ? Promise.resolve(its[path]!) : undefined))
const programs: Readonly<Record<string, AnyProgram>> = {
  hook: { ...hook, layer: hookLayer(ask) } as AnyProgram,
  notifier: { ...notifier, layer: notifierLayer(ask) } as AnyProgram,
  wait: wait as AnyProgram,
  ...Object.fromEntries(Object.entries(its).map(([path, { default: one }]: [string, any]) => [path.slice("programs/".length), one as AnyProgram]))
}

const tools = ["claude", "codex"] as const
const chatIds = { claude: process.env["CLAUDE_CODE_SESSION_ID"], codex: process.env["CODEX_THREAD_ID"] }

const register = (tool: Tool, id: string) =>
  write(join(trial.controller(tool), "controller.yaml"), printYaml({
    format: "2.0",
    project: trial.project(tool),
    host: null,
    chat: { tool, id, registered_at: new Date().toISOString() }
  }))

/** What `mstack controller here` does of a trial: it registers this chat, and says which hooks did not run in it. */
const controllerHere = async (tool: string | undefined) => {
  if (!isTool(tool)) throw new Error("say --tool claude or --tool codex")
  const id = chatIds[tool]
  if (id === undefined || id === "") throw new Error(`this shell is not of a chat of ${tool}`)
  register(tool, id)
  const folder = trial.controller(tool)
  const place = await Effect.runPromise(findPlace({ folder, project: undefined, env: process.env }))
  const missing = await Effect.runPromise(hooksMissing(tool, id).pipe(Effect.provideService(Place, place), Effect.provide(files)))
  process.stdout.write(`This chat (${id}) is the controller of trial-${tool}\n`)
  process.stdout.write(missing.length === 0 ? "The three hooks ran in it\n" : `Hooks that did not run in it yet: ${missing.join(", ")}\n`)
}

/** The chat that calls, or the one that a hook is of: Codex does not say it in the environment of a hook. */
const chatNow = (): readonly [Tool, string] | undefined => {
  const given = process.env["TRIAL_GIVEN"]
  if (name === "hook" && given !== undefined && isTool(args[2])) {
    const { session_id } = JSON.parse(readFileSync(given, "utf8")) as { readonly session_id: string }
    return [args[2], session_id]
  }
  const tool = isTool(args[args.indexOf("--tool") + 1]) ? args[args.indexOf("--tool") + 1] as Tool : tools.find((one) => process.cwd() === trial.controller(one))
  const id = tool === undefined ? undefined : chatIds[tool]
  return tool === undefined || id === undefined || id === "" ? undefined : [tool, id]
}

/** So that a person has one thing less to do: whoever writes last in that folder is the chat of the trial. */
const registerIfAsked = () => {
  const now = existsSync(trial.registers) ? chatNow() : undefined
  if (now === undefined) return
  const [tool, id] = now
  const text = readFileSync(join(trial.controller(tool), "controller.yaml"), "utf8")
  if (!text.includes(id)) register(tool, id)
}

const socketName = "CLAUDE_CODE_MESSAGING_SOCKET"
const tokenName = "CLAUDE_CODE_MESSAGING_TOKEN"

/** For the trial of the socket: where the application of this chat listens. The file goes when it is used. */
const saveSocket = () => {
  const { [socketName]: path, [tokenName]: token } = process.env
  if (path === undefined || token === undefined) throw new Error(`this shell has no ${socketName} or no ${tokenName}`)
  write(trial.socket, JSON.stringify({ path, token }), 0o600)
  process.stdout.write("Saved\n")
}

let printed = ""
const out = process.stdout.write.bind(process.stdout)
process.stdout.write = ((...given: Parameters<typeof out>) => {
  printed = (printed + String(given[0])).slice(0, 400)
  return out(...given)
}) as typeof process.stdout.write

const about = {
  args: [name, ...args].join(" "),
  chat: chatIds.claude ?? chatIds.codex ?? null,
  // What the application gives to its commands. `setup` has to know whether `mstack` can be in it
  ...(name === "hook" ? { path: process.env["TRIAL_PATH"] } : {})
}
const started = Date.now()
trial.note("starts", about)
process.on("exit", (code) => trial.note("ends", { args: about.args, code, seconds: Math.round((Date.now() - started) / 1000), printed: printed.trim() }))

try {
  registerIfAsked()
  if (name === "controller") await controllerHere(args[args.indexOf("--tool") + 1])
  else if (name === "socket") saveSocket()
  else if (Object.hasOwn(programs, name)) runAsProcess(programs[name]!, { args })
  else throw new Error(`a trial has no \`${name}\``)
} catch (error) {
  process.stderr.write(`mstack of the trial: ${(error as Error).message}\n`)
  process.exitCode = 2
}
