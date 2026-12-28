import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { waitRunning } from "../hook.ts"
import { replacedLine, wakeLine } from "../lines.ts"
import { told } from "./told.ts"

// One chat of Claude Code or of Codex, as the applications are. It finds the
// hooks where they were installed, runs them in a shell, and starts a turn when a command of the background ends (Claude)
// or when a line is in its queue (Codex). Only its model is made up: it obeys what mstack prints, with no judgment.

export type Tool = "claude" | "codex"

/** What came into the conversation, or left it. */
export interface Line {
  readonly by: "owner" | "wake" | "hook" | "command" | "chat"
  readonly text: string
  readonly chat: string
  readonly turn: number
}

export interface Options {
  readonly tool: Tool
  /** Of the person who uses it. Its hooks are there. */
  readonly home: string
  readonly folder: string
  readonly env: Readonly<Record<string, string>>
  /** How its model calls mstack. */
  readonly mstack?: string
  /** Where the `codex` of the test writes what is queued: one JSON for each line. */
  readonly queue?: string
  /** What its model does with the words of the owner, besides what mstack says. What it gives is its answer. */
  readonly obeys?: (words: string, chat: Chat) => Promise<string | void>
  /** Nobody saw yet whether a wake calls the hook of the prompt. */
  readonly wakesCallPrompt?: boolean
  /** One that does not start a turn when it should. */
  readonly sleepsThrough?: boolean
}

interface Hook {
  readonly command: string
  readonly timeout?: number
  readonly asyncRewake?: boolean
}
type Hooks = Readonly<Record<string, ReadonlyArray<{ readonly hooks: ReadonlyArray<Hook> }>>>

/** From the disk each time that the application starts, as it does. */
const hooksIn = ({ folder, home, tool }: Options): ReadonlyArray<Hooks> => {
  const plugins = join(home, ".claude", "skills")
  const files = tool === "codex"
    ? [join(home, ".codex", "hooks.json"), join(folder, ".codex", "hooks.json")]
    : [
      ...(existsSync(plugins) ? readdirSync(plugins) : [])
        .filter((name) => existsSync(join(plugins, name, ".claude-plugin", "plugin.json")))
        .map((name) => join(plugins, name, "hooks", "hooks.json")),
      join(folder, ".claude", "settings.local.json")
    ]
  return files.filter((file) => existsSync(file)).map((file) => (JSON.parse(readFileSync(file, "utf8")) as { readonly hooks?: Hooks }).hooks ?? {})
}

export interface Ran {
  readonly code: number | null
  readonly out: string
  readonly err: string
}

const kill = (child: ChildProcess) => {
  try {
    // With what it started: it is the first of its group
    process.kill(-child.pid!, "SIGKILL")
  } catch {
    // It had ended
  }
}

export const openChat = (options: Options) => {
  const { env, folder, mstack = "mstack", tool } = options
  const lines: Array<Line> = []
  const running = new Map<ChildProcess, string>()
  const others = new Set<ChildProcess>()
  const listeners = new Set<() => void>()
  let hooks: ReadonlyArray<Hooks> = []
  let id: string = randomUUID()
  let turn = 0
  let isOpen = false
  let wasInterrupted = false
  let interrupts: (() => void) | undefined
  let progress: string | undefined
  /** How many lines of the queue it took. The queue is on disk, and outlives the application. */
  let taken = 0
  let toldOf = new Set<string>()
  let mustRegister = false

  const changed = () => {
    for (const listener of [...listeners]) listener()
  }
  const add = (by: Line["by"], text: string) => {
    if (text.trim() === "") return
    lines.push({ by, text, chat: id, turn })
    const found = [...text.matchAll(/^(?:Line of progress: )?((?:En marcha|Nada en marcha|Prueba en marcha|Terminado hoy|Espera)\b.*)$/gm)].at(-1)
    if (by !== "chat" && found !== undefined) progress = found[1]
    changed()
  }

  const inShell = (command: string, { background = false, input = "", isHook = false, seconds = 60 } = {}) => {
    // What was going on when it was closed does nothing more
    if (!isOpen) return Promise.resolve<Ran>({ code: null, out: "", err: "" })
    // Codex promises its variable only to the commands of the chat
    const its = tool === "claude" ? { CLAUDE_CODE_SESSION_ID: id } : isHook ? {} : { CODEX_THREAD_ID: id }
    const child = spawn("/bin/sh", ["-c", command], { cwd: folder, env: { ...env, ...its }, detached: true })
    const all = background ? running : others
    if (all === running) running.set(child, command)
    else others.add(child)
    let [out, err] = ["", ""]
    child.stdout.setEncoding("utf8").on("data", (part: string) => (out += part))
    child.stderr.setEncoding("utf8").on("data", (part: string) => (err += part))
    // One that ends without reading it is not a fault
    child.stdin.on("error", () => {}).end(input)
    const limit = background ? undefined : setTimeout(() => kill(child), seconds * 1000)
    return new Promise<Ran>((done) => {
      const ends = (code: number | null) => {
        clearTimeout(limit)
        running.delete(child)
        others.delete(child)
        done({ code, out, err })
      }
      // Its folder is not there any more
      child.on("error", () => ends(127)).on("close", ends)
    })
  }

  // ---------------------------------------------------------------- its hooks

  const callHooks = async (event: "SessionStart" | "UserPromptSubmit" | "Stop", given: object): Promise<ReadonlyArray<string>> => {
    const asks: Array<string> = []
    for (const { asyncRewake, command, timeout = 60 } of hooks.flatMap((one) => one[event] ?? []).flatMap((group) => group.hooks)) {
      const ran = inShell(command, { isHook: true, input: JSON.stringify(given), seconds: timeout })
      if (asyncRewake === true) {
        void ran.then(({ code, err }) => (code === 2 && isOpen ? wake(err.trim()) : undefined))
        continue
      }
      const { code, out } = await ran
      if (code !== 0 || out.trim() === "") continue
      const said = JSON.parse(out) as { readonly decision?: string; readonly reason?: string; readonly hookSpecificOutput?: { readonly additionalContext: string } }
      if (said.decision === "block") asks.push(said.reason!)
      const text = said.hookSpecificOutput?.additionalContext ?? said.reason ?? ""
      if (text.includes("run `mstack controller here")) mustRegister = true
      add("hook", text)
    }
    return asks
  }

  // ---------------------------------------------------------------- its model

  /** Runs it and reads what it prints. */
  const run = async (args: string, input = "") => {
    const ran = await inShell(`${mstack} ${args}`, { input })
    add("command", ran.out + ran.err)
    return ran
  }
  /** Says each thing that was printed to the owner once, and marks it. What is finished is tried before it is marked. */
  const tell = async (printed: string) => {
    for (const [, mark] of printed.matchAll(/^(?:\[|This waits: `)([a-z]+\/[^@\s]+@[0-9a-f]{16})/gm)) {
      if (toldOf.has(mark!)) continue
      toldOf.add(mark!)
      add("chat", `A ti: ${mark}`)
      if (!mark!.startsWith("request/")) await run(`inbox --shown ${mark}`)
    }
  }
  const startWait = () => {
    void inShell(`${mstack} wait`, { background: true }).then(({ code, out }) => {
      if (!isOpen || code === null) return
      return wake(out.trim())
    })
  }
  const chat = { run, tell, startWait, interrupted: () => new Promise<void>((done) => (interrupts = done)) }

  const think = async (by: "owner" | "wake", text: string): Promise<string | void> => {
    if (mustRegister) {
      mustRegister = false
      await run(`controller here --tool ${tool}`)
      await run("brief controller")
    }
    if (text.includes(wakeLine)) await tell((await run("inbox")).out)
    else if (by === "owner") {
      await tell(lines.filter((line) => line.turn === turn && line.by === "hook").map((line) => line.text).join("\n"))
      return await options.obeys?.(text, chat)
    }
  }
  const answer = () => ["Listo.", ...(progress === undefined ? [] : [progress])].join("\n\n")

  // ---------------------------------------------------------------- its turns

  let last: Promise<unknown> = Promise.resolve()
  /** One turn at a time. The others wait. */
  const inLine = <A>(work: () => Promise<A>): Promise<A> => {
    const next = last.then(work)
    last = next.catch(() => {})
    return next
  }

  const runTurn = async (by: "owner" | "wake", text: string) => {
    if (!isOpen) return
    turn += 1
    add(by, text)
    wasInterrupted = false
    if (by === "owner" || options.wakesCallPrompt === true) await callHooks("UserPromptSubmit", told[tool].prompt(id, text))
    const thinking = think(by, text)
    const isCut = await Promise.race([thinking.then(() => false), new Promise<boolean>((done) => (cut = () => done(true)))])
    if (isCut) {
      wasInterrupted = true
      interrupts?.()
      changed()
      return
    }
    if (text.includes(replacedLine)) add("chat", "Nada.")
    let says = (await thinking) ?? answer()
    for (let active = false;; active = true) {
      add("chat", says)
      const tasks = [...running.values()].map(told.shell)
      const given = tool === "claude" ? told.claude.stop(id, says, tasks, active) : told.codex.stop(id, says, active)
      const asks = await callHooks("Stop", given)
      if (asks.length === 0) return
      if (asks.some((one) => one.includes(waitRunning))) startWait()
      says = answer()
    }
  }
  let cut: () => void = () => {}
  const wake = (text: string) => (options.sleepsThrough === true ? Promise.resolve() : inLine(() => runTurn("wake", text)))

  // ---------------------------------------------------------------- the queue of Codex

  const queued = () => {
    if (options.queue === undefined || !existsSync(options.queue)) return []
    return readFileSync(options.queue, "utf8").split("\n").slice(0, -1).map((line) => JSON.parse(line) as { readonly thread: string; readonly message: string })
  }
  let isBusy = false
  const look = setInterval(() => {
    // Held after an interruption, until another turn ends
    if (!isOpen || isBusy || wasInterrupted || options.sleepsThrough === true) return
    const next = queued().slice(taken).findIndex(({ thread }) => thread === id)
    if (next === -1) return
    const { message } = queued()[taken + next]!
    taken += next + 1
    isBusy = true
    void inLine(() => runTurn("wake", message)).finally(() => (isBusy = false))
  }, 100)

  const start = async (source: "startup" | "resume" | "clear" | "compact") => {
    hooks = hooksIn(options)
    isOpen = true
    await callHooks("SessionStart", told[tool].start(id, source))
  }
  const close = () => {
    isOpen = false
    for (const child of [...running.keys(), ...others]) kill(child)
  }

  return {
    id: () => id,
    lines,
    background: () => [...running.values()],
    open: () => inLine(() => start(turn === 0 ? "startup" : "resume")),
    /** Ends when the answer does. */
    write: (words: string) => inLine(() => runTurn("owner", words)),
    interrupt: () => cut(),
    /** What was read is not in the conversation any more. The commands of the background go on. */
    compact: () =>
      inLine(async () => {
        toldOf = new Set()
        await start("compact")
      }),
    /** The same, and it is another chat for whoever knew its id. */
    clear: () =>
      inLine(async () => {
        toldOf = new Set()
        progress = undefined
        id = randomUUID()
        await start("clear")
      }),
    close,
    /** For the end of a test. */
    quit: () => {
      close()
      clearInterval(look)
    },
    /** When it is so. It is asked each time that something is said. */
    until: (isSo: () => boolean) =>
      new Promise<void>((done) => {
        const ask = () => {
          if (!isSo()) return
          listeners.delete(ask)
          done()
        }
        listeners.add(ask)
        ask()
      }),
    /** Every turn that was due has ended. */
    rest: () => inLine(async () => {})
  }
}
export interface Chat {
  readonly run: (args: string, input?: string) => Promise<Ran>
  readonly tell: (printed: string) => Promise<void>
  readonly startWait: () => void
  /** Ends when the owner stops this turn. */
  readonly interrupted: () => Promise<void>
}
export type OpenChat = ReturnType<typeof openChat>

/** The text of a `codex` that has only its queue, for a folder of the PATH. */
export const codexScript = (queue: string): string => `#!/bin/sh
[ "$1 $2 $4" = "queue --thread --message" ] || { echo "Error: thread already has an active writer" >&2; exit 1; }
printf '{"thread":"%s","message":"%s"}\\n' "$3" "$(printf %s "$5" | sed 's/"/\\\\"/g')" >> '${queue}'
`
