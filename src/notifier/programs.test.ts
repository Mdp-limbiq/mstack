import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { chmodSync, existsSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { makeOwner } from "./fixtures/folder.ts"
import type { Owner } from "./fixtures/folder.ts"
import { told } from "./fixtures/told.ts"
import { claudeFolder, hookCommand, hookEntries } from "./hook-files.ts"
import { replacedLine, wakeLine } from "./lines.ts"

// The three programs as processes, and the hooks as the two applications run them: a command of a shell, in the folder
// of the chat, with its JSON on the standard input.

const run = fileURLToPath(new URL("./fixtures/run.ts", import.meta.url))
let owner: Owner
let folder: string
beforeEach(() => {
  owner = makeOwner()
  folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
})
afterEach(() => owner.remove())

const chat = { CLAUDE_CODE_SESSION_ID: "chat-1" }
const base = () => ({ PATH: process.env["PATH"], HOME: owner.home })

const mstack = (args: ReadonlyArray<string>, env: Record<string, string> = {}, cwd = folder, input = "") => {
  const { status, stderr, stdout } = spawnSync(process.execPath, [run, ...args], { cwd, env: { ...base(), ...env }, input, encoding: "utf8" })
  return { code: status, out: stdout, err: stderr }
}

describe("mstack wait", () => {
  const withNotifier = { ...chat, HELD: JSON.stringify(["notifier"]) }

  it("ends with 1 and tells the chat how to read the inbox and start the missing notifier", () => {
    const { code, out, err } = mstack(["wait", "--timeout", "1s"], chat)
    expect([code, out]).toEqual([1, ""])
    expect(err).toContain("no-notifier")
    expect(err).toContain("The notifier of this computer is not running, so nothing would wake this chat")
    expect(err).toContain("Read `mstack inbox` now and at each turn, and tell the owner: `mstack setup --install` makes the computer start the notifier, and `mstack notifier` runs it in a terminal")
  })

  it("prints the line and ends with 0", () => {
    const { code, out } = mstack(["wait"], { ...withNotifier, WAKES: JSON.stringify([["facturas", "chat-1", 7]]) })
    expect([code, out]).toEqual([0, `${wakeLine}\n`])
    expect(wakeLine).toBe("mstack: something needs you. Run \"mstack inbox\".")
    expect(replacedLine).toBe("mstack: replaced. Do nothing.")
  })

  it("ends with 1 in a chat that is not the registered one, and with 4 when its time ran out", () => {
    const other = mstack(["wait"], { CLAUDE_CODE_SESSION_ID: "chat-2" })
    expect([other.code, other.out]).toEqual([1, ""])
    expect(other.err).toContain("not-registered")
    const late = mstack(["wait", "--timeout", "1s"], withNotifier)
    expect([late.code, late.out]).toEqual([4, ""])
  })
})

describe("mstack notifier", () => {
  it("ends with 1 when there is one already, and with 0 when it is stopped", async () => {
    const second = mstack(["notifier"], { MSTACK_CALLER: "service", HELD: "[\"notifier\"]" }, owner.root)
    expect([second.code, second.err.includes("already-running")]).toEqual([1, true])

    // No program answers it, so it says that of the first project and goes on
    const child = spawn(process.execPath, [run, "notifier"], {
      cwd: owner.root,
      env: { ...base(), MSTACK_CALLER: "service" },
      stdio: ["ignore", "ignore", "pipe"]
    })
    try {
      const ended = once(child, "exit")
      let said = ""
      for await (const part of child.stderr.setEncoding("utf8")) {
        said += part
        if (said.includes("facturas: mstack inbox")) break
      }
      child.kill("SIGTERM")
      expect(await ended, said).toEqual([0, null])
    } finally {
      child.kill("SIGKILL")
    }
  })
})

describe("the installed command of a hook", () => {
  const answers = JSON.stringify({ brief: ["The brief."], progress: [{ project: "facturas", line: "Nada en marcha" }] })
  /** `mstack` in the PATH of the application, or another program in its place. */
  const install = (script: string) => {
    const bin = join(owner.root, "bin")
    owner.write(join(bin, "mstack"), `#!/bin/sh\n${script}\n`)
    chmodSync(join(bin, "mstack"), 0o755)
    return `${bin}:${process.env["PATH"]}`
  }
  const real = () => install(`exec "${process.execPath}" "${run}" "$@"`)
  const inShell = (command: string, given: unknown, PATH: string, cwd = folder) => {
    const { status, stdout } = spawnSync("/bin/sh", ["-c", command], {
      cwd,
      env: { ...base(), PATH, ANSWERS: answers },
      input: JSON.stringify(given),
      encoding: "utf8"
    })
    return { code: status, out: stdout }
  }

  it("prints one JSON for the application, and nothing else", () => {
    const PATH = real()
    const { code, out } = inShell(hookCommand("start", "claude"), told.claude.start("chat-1"), PATH)
    expect(code).toBe(0)
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "The brief." } })
    const stop = inShell(hookCommand("stop", "claude"), told.claude.stop("chat-1", "Listo.", []), PATH)
    expect([stop.code, JSON.parse(stop.out).decision]).toEqual([0, "block"])
    expect(inShell(hookCommand("prompt", "claude"), told.claude.prompt("another"), PATH)).toEqual({ code: 0, out: "" })
  })

  it("does not call mstack in the other folders of the owner", () => {
    const called = join(owner.root, "called")
    const PATH = install(`touch "${called}"`)
    expect(inShell(hookCommand("prompt", "claude"), told.claude.prompt("chat-1"), PATH, owner.root)).toEqual({ code: 0, out: "" })
    expect(existsSync(called)).toBe(false)
    inShell(hookCommand("prompt", "claude"), told.claude.prompt("chat-1"), PATH)
    expect(existsSync(called)).toBe(true)
  })

  it("never ends with the code that throws away what the owner wrote", () => {
    for (const code of [1, 2, 3, 127]) {
      expect(inShell(hookCommand("prompt", "codex"), told.codex.prompt("chat-1"), install(`exit ${code}`)).code).toBe(0)
    }
    expect(inShell(hookCommand("prompt", "codex"), told.codex.prompt("chat-1"), "/usr/bin:/bin").code).toBe(0)
    const bad = mstack(["hook", "prompt", "--tool", "claude"], {}, folder, "not JSON")
    expect(bad.code).toBe(3)
  })

  it("is the same in every version, because Codex approves its text", () => {
    expect(hookEntries("codex")).toEqual({
      SessionStart: [{ hooks: [{ type: "command", command: "[ -f controller.yaml ] || exit 0; mstack hook start --tool codex || exit 0", timeout: 30 }] }],
      UserPromptSubmit: [{ hooks: [{ type: "command", command: "[ -f controller.yaml ] || exit 0; mstack hook prompt --tool codex || exit 0", timeout: 15 }] }],
      Stop: [{ hooks: [{ type: "command", command: "[ -f controller.yaml ] || exit 0; mstack hook stop --tool codex || exit 0", timeout: 15 }] }]
    })
    const files = claudeFolder()
    expect(Object.keys(files)).toEqual([".claude-plugin/plugin.json", "hooks/hooks.json"])
    expect(JSON.parse(files[".claude-plugin/plugin.json"]!).name).toBe("mstack")
    expect(JSON.parse(files["hooks/hooks.json"]!).hooks).toEqual(hookEntries("claude"))
  })
})
