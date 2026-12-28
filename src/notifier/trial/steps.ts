import { spawnSync } from "node:child_process"
import { randomInt } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createConnection } from "node:net"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { printYaml } from "../../core/schema/codec.ts"
import { wakeLine } from "../lines.ts"
import { trialAt, write } from "./folder.ts"
import type { Tool, Trial } from "./folder.ts"

// What a trial of the waking does by itself. `trial.ts` gives each step to a person, and the scripts of `test/live/waking`
// put them together.

const tools: ReadonlyArray<Tool> = ["claude", "codex"]
const words = ["ciruela", "faro", "nogal", "tranvía", "cebolla", "molino", "brújula", "pizarra"]

export interface HowToMake {
  /** Of whom the applications are, and the PATH where their `codex` is. */
  readonly home?: string
  readonly path?: string | undefined
  /** Whether the chat of Claude has to keep a wait running. */
  readonly waits?: boolean
  /** The chat that writes is the one of the trial, without being told to register. */
  readonly registers?: boolean
}

const rules = (mstack: string, tool: Tool | undefined, waits: boolean) => `# A trial of mstack

This chat was opened to try how mstack wakes it. There is no other work here.

- In this folder \`mstack\` is the program "${mstack}". Always write it with that whole path, in quotes.
- When a line says \`${wakeLine}\`, run \`mstack inbox\`. Tell the owner in one line, in Spanish, what it prints. Then run the command that it gives after the arrow.
- When a line says \`mstack: replaced. Do nothing.\`, do nothing.${
  tool === "codex" || !waits ? "" : `
- In Claude Code, before each answer ends \`mstack wait\` has to be running as a background command. Start it if it is not.`
}
- End each answer with the line of \`mstack progress\`.
`

export const make = (trial: Trial, { home = homedir(), path = process.env["PATH"], registers = false, waits = true }: HowToMake = {}) => {
  if (existsSync(trial.root)) throw new Error(`${trial.root} is there already`)
  mkdirSync(trial.root, { recursive: true })
  const its = trialAt(realpathSync(trial.root))
  const at = "2.0"
  write(join(its.home, ".mstack", "projects.yaml"), printYaml({
    format: at,
    projects: tools.map((tool) => ({ name: `trial-${tool}`, path: its.project(tool), host: null, controller: its.controller(tool) }))
  }))
  for (const tool of tools) {
    write(join(its.project(tool), "README.md"), "Nothing is here. The trial needs the folder.\n")
    write(join(its.controller(tool), "controller.yaml"), printYaml({ format: at, project: its.project(tool), host: null, chat: null }))
    write(join(its.controller(tool), tool === "claude" ? "CLAUDE.md" : "AGENTS.md"), rules(its.mstack, tool, waits))
  }
  // Codex lets the commands of a chat write only in its folder
  write(join(its.controller("codex"), ".codex", "config.toml"), `sandbox_mode = "workspace-write"\n\n[sandbox_workspace_write]\nwritable_roots = [${JSON.stringify(its.root)}]\n`)
  write(join(its.root, "rules.md"), rules(its.mstack, undefined, waits))
  if (registers) write(its.registers, "")
  write(its.word, `${words[randomInt(words.length)]}\n`)

  const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
  const main = fileURLToPath(new URL("./mstack.ts", import.meta.url))
  write(its.mstack, `#!/bin/sh
# What the application gave to a hook is kept, to compare it later
root=${quoted(its.root)}
export TRIAL_PATH="$PATH" MSTACK_TRIAL="$root" HOME="$root/home" PATH="$root/bin:$PATH"
run() { ${quoted(process.execPath)} ${quoted(main)} "$@"; }
if [ "$1" = hook ]; then
  mkdir -p "$root/given"
  export TRIAL_GIVEN="$root/given/$(date +%Y%m%d-%H%M%S)-$$-$4-$2.json"
  # Whole or not at all: a trial may be looking
  cat > "$TRIAL_GIVEN.part" && mv "$TRIAL_GIVEN.part" "$TRIAL_GIVEN"
  run "$@" < "$TRIAL_GIVEN"
else
  exec ${quoted(process.execPath)} ${quoted(main)} "$@"
fi
`, 0o755)
  const codex = spawnSync("/bin/sh", ["-c", "command -v codex"], { encoding: "utf8", env: { PATH: path } }).stdout.trim()
  if (codex !== "") {
    // The queue of the owner's Codex, and not one of the trial's home
    write(join(its.bin, "codex"), `#!/bin/sh
printf '{"at":"%s","what":"codex","args":"%s"}\\n' "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$1 $2 $3" >> ${quoted(join(its.root, "log.ndjson"))}
HOME=${quoted(home)} exec ${quoted(codex)} "$@"
`, 0o755)
  }
  return `${its.root}\n${tools.map((tool) => `  open in ${tool}: ${its.controller(tool)}`).join("\n")}${codex === "" ? "\n  there is no `codex` in this PATH, so only Claude can be tried" : ""}`
}

export const say = (trial: Trial, tool: Tool, quiet: boolean) => {
  const project = `trial-${tool}`
  const all = trial.waiting(project)
  const seq = all.length + 1
  trial.keepWaiting(project, [...all, { seq, wakes: !quiet, at: new Date().toISOString(), shown: false }])
  trial.note("arrives", { args: `${tool} ${seq}${quiet ? " (wakes nobody)" : ""}` })
  return `Aviso ${seq} for ${tool}`
}

export const log = (trial: Trial) => {
  let before: number | undefined
  const lines = trial.lines().map(({ args, at, code, path, printed, seconds, what }) => {
    const millis = Date.parse(at)
    const since = before === undefined ? "" : `+${Math.round((millis - before) / 1000)} s`
    before = millis
    const end = what === "ends" ? `  [${code}, after ${seconds} s] ${String(printed).split("\n")[0]!.slice(0, 160)}` : ""
    return `${new Date(millis).toLocaleString("sv-SE")}  ${since.padStart(8)}  ${what.padEnd(7)} ${args}${end}${path === undefined ? "" : `\n${" ".repeat(39)}PATH of the application: ${path}`}`
  })
  return [...lines, "", `What the applications gave to the hooks: ${trial.given} (${trial.givenFiles().length} files)`].join("\n")
}

export const rewake = (trial: Trial, seconds: number) => {
  if (!Number.isInteger(seconds) || seconds < 1) throw new Error("say after how many seconds")
  const path = join(trial.controller("claude"), ".claude", "settings.local.json")
  if (existsSync(path)) throw new Error(`${path} is there already. Take out the hooks of the folder first`)
  const at = `'${trial.rewake.replaceAll("'", `'\\''`)}'`
  const command = `echo starts >> ${at}; sleep ${seconds}; echo ends >> ${at}; echo '${wakeLine}' >&2; exit 2`
  write(path, `${JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command, asyncRewake: true, timeout: seconds + 600 }] }] } }, null, 2)}\n`)
  return `${path}\nDelete it when this trial ends`
}

export const post = async (trial: Trial) => {
  const { path, token } = JSON.parse(readFileSync(trial.socket, "utf8")) as { readonly path: string; readonly token: string }
  await new Promise<void>((done, fail) => {
    const socket = createConnection(path)
    socket.on("error", fail)
    socket.on("close", () => done())
    socket.end([
      { type: "auth", token },
      { type: "user", message: { role: "user", content: wakeLine } }
    ].map((line) => `${JSON.stringify(line)}\n`).join(""))
  })
  rmSync(trial.socket)
  trial.note("posted", { args: "to the socket" })
  return "Written"
}

