import { spawn, spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { told } from "../fixtures/told.ts"
import { waitRunning } from "../hook.ts"
import { wakeLine } from "../lines.ts"
import { trialAt } from "./folder.ts"
import type { Tool, Trial } from "./folder.ts"

// That the script of the trials does what its page says, with a home that is made here and a `codex` that only answers.

const script = fileURLToPath(new URL("./trial.ts", import.meta.url))
let root: string
let env: Record<string, string>
let trial: Trial

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "mstack trial ")))
  mkdirSync(join(root, "bin"))
  writeFileSync(join(root, "bin", "codex"), `#!/bin/sh\necho "$HOME $*" >> '${root}/codex'\n`, { mode: 0o755 })
  env = { HOME: join(root, "owner"), PATH: `${join(root, "bin")}:${process.env["PATH"]}` }
  mkdirSync(env["HOME"]!)
  trial = trialAt(join(root, "the trial"))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const run = (...args: ReadonlyArray<string>) => {
  const { status, stderr, stdout } = spawnSync(process.execPath, [script, trial.root, ...args], { env, encoding: "utf8" })
  return { code: status, out: stdout, err: stderr }
}
/** Everything under a folder: which file it is, its mode, where a link goes, and every byte. */
const filesOf = (folder: string): Record<string, string> =>
  Object.fromEntries(readdirSync(folder, { recursive: true, encoding: "utf8" }).sort().map((path) => {
    const whole = join(folder, path)
    const its = lstatSync(whole)
    const content = its.isDirectory() ? "" : its.isSymbolicLink() ? readlinkSync(whole) : readFileSync(whole, "base64")
    return [path, `${its.mode.toString(8)} ${its.ino} ${content}`]
  }))
/** A command as the application runs it. */
const inChat = (tool: Tool, id: string, command: string, input = "") => {
  const { status, stdout } = spawnSync("/bin/sh", ["-c", command], {
    cwd: trial.controller(tool),
    env: { ...env, [tool === "claude" ? "CLAUDE_CODE_SESSION_ID" : "CODEX_THREAD_ID"]: id },
    input,
    encoding: "utf8"
  })
  return { code: status, out: stdout }
}
const mstack = (args: string) => `"${trial.mstack}" ${args}`
const hookOf = (path: string, event: string): string => JSON.parse(readFileSync(path, "utf8")).hooks[event].at(-1).hooks[0].command

describe("the hooks of a trial", () => {
  it.each(["home", "in-folder"])("are shown, written and taken out, and leave every byte as it was: %s", (where) => {
    expect(run("make").code).toBe(0)
    const owner = env["HOME"]!
    mkdirSync(join(owner, ".codex"))
    // Written by the owner, with a form that no program would give
    writeFileSync(join(owner, ".codex", "hooks.json"), `{"hooks":\n\t{"Stop":[ {"hooks":[{"type":"command","command":"say done"}]} ]}}`)
    mkdirSync(join(owner, ".claude", "skills", "another"), { recursive: true })
    const before = [filesOf(owner), filesOf(trial.controller("claude")), filesOf(trial.controller("codex"))]
    const flags = where === "home" ? [] : ["--in-folder"]
    for (const tool of ["claude", "codex"]) {
      expect(run("hooks", tool, ...flags).out).toContain("Nothing was written")
    }
    expect([filesOf(owner), filesOf(trial.controller("claude")), filesOf(trial.controller("codex"))]).toEqual(before)

    for (const tool of ["claude", "codex"]) expect(run("hooks", tool, ...flags, "--yes").code).toBe(0)
    if (where === "home") {
      expect(Object.keys(filesOf(join(owner, ".claude", "skills", "mstack")))).toContain("hooks/hooks.json")
      const { hooks } = JSON.parse(readFileSync(join(owner, ".codex", "hooks.json"), "utf8"))
      expect(hooks.Stop.map((one: any) => one.hooks[0].command)).toEqual(["say done", expect.stringContaining("hook stop --tool codex")])
    }
    expect(run("hooks", "claude", ...flags, "--yes").err).toContain("installed already")
    for (const tool of ["claude", "codex"]) expect(run("unhook", tool, ...flags).code).toBe(0)
    expect([filesOf(owner), filesOf(trial.controller("claude")), filesOf(trial.controller("codex"))]).toEqual(before)
  })

  it("leave a link of the owner as a link, and the mode and the other names of its file", () => {
    run("make")
    const owner = env["HOME"]!
    const dots = join(owner, "dots")
    mkdirSync(dots)
    mkdirSync(join(owner, ".codex"))
    writeFileSync(join(dots, "hooks.json"), "{ }")
    chmodSync(join(dots, "hooks.json"), 0o600)
    linkSync(join(dots, "hooks.json"), join(dots, "the same.json"))
    symlinkSync("../dots/hooks.json", join(owner, ".codex", "hooks.json"))
    const before = filesOf(owner)
    expect(run("hooks", "codex", "--yes").code).toBe(0)
    expect(readlinkSync(join(owner, ".codex", "hooks.json"))).toBe("../dots/hooks.json")
    expect(JSON.parse(readFileSync(join(dots, "the same.json"), "utf8")).hooks.Stop).toHaveLength(1)
    expect(statSync(join(dots, "hooks.json")).mode & 0o777).toBe(0o600)
    expect(run("unhook", "codex").out).toContain("As it was")
    expect(filesOf(owner)).toEqual(before)
  })

  it("are not written where what is there would not come back the same", () => {
    run("make")
    const owner = env["HOME"]!
    const path = join(owner, ".codex", "hooks.json")
    const refused = (says: string) => {
      const before = filesOf(owner)
      expect(run("hooks", "codex", "--yes").err).toContain(says)
      expect(filesOf(owner)).toEqual(before)
      expect(run("unhook", "codex").err).toContain("not installed")
      rmSync(join(owner, ".codex"), { recursive: true })
    }
    mkdirSync(join(owner, ".codex"))
    symlinkSync("nowhere.json", path)
    refused("a link to something that is not there")
    symlinkSync("nowhere", join(owner, ".codex"))
    refused("a link to something that is not there")
    mkdirSync(join(owner, ".codex"))
    writeFileSync(path, Buffer.from([...Buffer.from("{\"a\":\""), 0xe9, ...Buffer.from("\"}")]))
    refused("not all UTF-8")
    mkdirSync(join(owner, ".codex"))
    writeFileSync(path, "{}", { mode: 0o400 })
    refused("permission denied")
  })

  it("are not taken out over what somebody wrote since, nor written over a folder that is not of the trial", () => {
    run("make")
    const owner = env["HOME"]!
    const path = join(owner, ".codex", "hooks.json")
    run("hooks", "codex", "--yes")
    writeFileSync(path, "{\"hooks\":{}}")
    expect(run("unhook", "codex").err).toContain("changed since")
    expect(readFileSync(path, "utf8")).toBe("{\"hooks\":{}}")
    mkdirSync(join(owner, ".claude", "skills", "mstack"), { recursive: true })
    expect(run("hooks", "claude", "--yes").err).toContain("is there already")
  })

  it("run in a shell as the application runs them, and leave what it gave", () => {
    run("make")
    run("hooks", "claude", "--yes")
    const file = join(env["HOME"]!, ".claude", "skills", "mstack", "hooks", "hooks.json")
    const here = inChat("claude", "chat-1", mstack("controller here --tool claude"))
    expect(here.out).toContain("did not run in it yet: start, prompt, stop")

    const start = inChat("claude", "chat-1", hookOf(file, "SessionStart"), JSON.stringify(told.claude.start("chat-1")))
    expect(start.code).toBe(0)
    expect(JSON.parse(start.out).hookSpecificOutput.additionalContext).toContain(readFileSync(trial.word, "utf8").trim())
    const stop = inChat("claude", "chat-1", hookOf(file, "Stop"), JSON.stringify(told.claude.stop("chat-1", "Listo.", [])))
    expect(JSON.parse(stop.out).reason).toContain(waitRunning)
    expect(JSON.parse(stop.out).reason).not.toContain("line of progress")
    expect(inChat("claude", "chat-1", mstack("controller here --tool claude")).out).toContain("did not run in it yet: prompt")

    expect(trial.givenFiles()).toHaveLength(2)
    expect(JSON.parse(readFileSync(join(trial.given, trial.givenFiles().find((name) => name.endsWith("claude-stop.json"))!), "utf8")).background_tasks).toEqual([])
    expect(run("log").out).toContain("hook stop --tool claude")
  })

  it("of the other mechanism, and the socket, that mstack does not use", async () => {
    run("make")
    expect(run("rewake", "1500").code).toBe(0)
    const [{ hooks: [hook] }] = JSON.parse(readFileSync(join(trial.controller("claude"), ".claude", "settings.local.json"), "utf8")).hooks.SessionStart
    expect(hook).toMatchObject({ asyncRewake: true, timeout: 2100 })

    const path = join(root, "s")
    const got = new Promise<string>((done) => {
      const server = createServer((socket) => {
        let text = ""
        socket.setEncoding("utf8").on("data", (part) => (text += part)).on("end", () => {
          server.close()
          socket.end()
          done(text)
        })
      }).listen(path)
    })
    env = { ...env, CLAUDE_CODE_MESSAGING_SOCKET: path, CLAUDE_CODE_MESSAGING_TOKEN: "a test value" }
    expect(inChat("claude", "chat-1", mstack("socket")).code).toBe(0)
    expect(statSync(trial.socket).mode & 0o777).toBe(0o600)
    const child = spawn(process.execPath, [script, trial.root, "post"], { env, stdio: "ignore" })
    expect((await got).trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      { type: "auth", token: "a test value" },
      { type: "user", message: { role: "user", content: wakeLine } }
    ])
    if (child.exitCode === null) await new Promise((done) => child.on("exit", done))
    expect(existsSync(trial.socket)).toBe(false)
  })
})

describe("a trial from end to end, with the real store", () => {
  it("wakes a chat of each application, once for each thing", async () => {
    run("make")
    for (const tool of ["claude", "codex"] as const) inChat(tool, `${tool}-1`, mstack(`controller here --tool ${tool}`))
    const wait = () => {
      const child = spawn(trial.mstack, ["wait"], { cwd: trial.controller("claude"), env: { ...env, CLAUDE_CODE_SESSION_ID: "claude-1" }, stdio: ["ignore", "pipe", "inherit"] })
      let out = ""
      child.stdout.setEncoding("utf8").on("data", (part) => (out += part))
      return new Promise<string>((done) => child.on("exit", (code) => done(`${code} ${out.trim()}`)))
    }
    const notifier = spawn(trial.mstack, ["notifier"], { cwd: trial.root, env, stdio: "ignore" })
    const stopped = new Promise<unknown>((done) => notifier.on("exit", done))
    try {
      // A wake on the queue proves that the notifier has its lease before Claude waits.
      run("say", "codex")
      while (!existsSync(join(root, "codex"))) await new Promise((done) => setTimeout(done, 100))
      const first = wait()
      await new Promise<void>((done) => {
        const look = setInterval(() => {
          if (!trial.lines().some(({ args, what }) => what === "starts" && args === "wait")) return
          clearInterval(look)
          done()
        }, 100)
      })
      run("say", "claude", "--quiet")
      run("say", "claude")
      expect(await first).toBe(`0 ${wakeLine}`)
      expect(inChat("claude", "claude-1", mstack("inbox")).out).toContain("Aviso 2")
      // The chat has it now, so its hook adds nothing when the owner writes: not what was read, and no line of progress
      const writes = () => inChat("claude", "claude-1", mstack("hook prompt --tool claude"), JSON.stringify(told.claude.prompt("claude-1"))).out
      expect(writes().trim()).toBe("")

      // It was taken, so the next wait goes on until the third thing
      const second = wait()
      const third = wait()
      expect([await Promise.race([second, third])]).toEqual(["0 mstack: replaced. Do nothing."])
      run("say", "claude")
      expect((await Promise.all([second, third])).sort()).toEqual(["0 mstack: replaced. Do nothing.", `0 ${wakeLine}`])

      expect(readFileSync(join(root, "codex"), "utf8")).toBe(`${env["HOME"]} queue --thread codex-1 --message ${wakeLine}\n`)
    } finally {
      notifier.kill("SIGTERM")
    }
    expect(await stopped).toBe(0)
  }, 60_000)
})
