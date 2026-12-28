import type { ChatTool } from "../core/program/caller.ts"
import { version } from "../core/program/version.ts"
import type { HookEvent } from "./chat-file.ts"

// The three hooks of the owner's chat as each application wants them written. `setup` (B8) installs them, and
// `trial/` puts them for a trial.

const names: Readonly<Record<HookEvent, string>> = { start: "SessionStart", prompt: "UserPromptSubmit", stop: "Stop" }
/** In seconds. More than what `mstack hook` gives itself, so that what it says of a failure arrives. */
const timeouts: Readonly<Record<HookEvent, number>> = { start: 30, prompt: 15, stop: 15 }

/**
 * Codex approves this text and not the program that it calls, so it never changes. It ends with 0 whatever happens: both
 * applications take a 2 as an order to throw away what the owner wrote, and a bad option of a program is a 2.
 */
export const hookCommand = (event: HookEvent, tool: ChatTool, mstack = "mstack"): string =>
  `[ -f controller.yaml ] || exit 0; ${mstack} hook ${event} --tool ${tool} || exit 0`

/** The `hooks` of a `hooks.json`: the same form in both. */
export const hookEntries = (tool: ChatTool, mstack?: string) =>
  Object.fromEntries((["start", "prompt", "stop"] as const).map((event) => [
    names[event],
    [{ hooks: [{ type: "command", command: hookCommand(event, tool, mstack), timeout: timeouts[event] }] }]
  ]))

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** The files of `~/.claude/skills/mstack/`, a folder that is only mstack's, by their path in it. */
export const claudeFolder = (mstack?: string): Readonly<Record<string, string>> => ({
  ".claude-plugin/plugin.json": json({ name: "mstack", version, description: "The hooks of the chat of an owner of mstack" }),
  "hooks/hooks.json": json({ hooks: hookEntries("claude", mstack) })
})
