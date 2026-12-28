import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { execFile } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { makeWorld } from "../../../test/support/world.ts"
import type { Caller } from "../../core/program/caller.ts"
import { contracts } from "../../core/program/contracts/index.ts"
import { findPlace } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import { sendingPath } from "../../core/releases/sending.ts"
import { programNames } from "../../core/schema/telemetry.ts"
import { Files } from "../../core/services/platform.ts"
import { layerSystem } from "../../platform/layer.ts"
import controller from "../controller.ts"
import { actOnce } from "../owner-side/fixtures/desk.ts"
import { claudeLimits, codexLimits, controllerRuns } from "./narrow.ts"

// Nobody opens an application here. What it would let through is worked out with the rules of its documents, that are
// written in `letsClaude`, and with the program of Codex, that says it by itself.

const caller: Caller = { _tag: "Chat", chats: [] }
const chats = { claude: { CLAUDE_CODE_SESSION_ID: "chat-1" }, codex: { CODEX_THREAD_ID: "chat-1" } }

/** Deny, then ask, then allow. A command of several parts needs all of them, and ` *` at the end also takes nothing. */
const letsClaude = (settings: { permissions: { defaultMode?: string; allow: ReadonlyArray<string>; deny: ReadonlyArray<string> } }) => {
  const { allow, defaultMode, deny } = settings.permissions
  const matches = (rule: string, tool: string, what: string) => {
    const [, its, pattern] = /^(\w+)(?:\((.*)\))?$/s.exec(rule) ?? []
    if (its !== tool) return false
    if (pattern === undefined) return true
    const text = pattern.replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&")
    const re = tool === "Bash" ? text.replace(/ \*$/, "( .*)?").replaceAll(/(?<!\.)\*/g, ".*") : text.replace(/^\/\//, "/").replace(/\/\*\*$/, "(/.*)?")
    return new RegExp(`^${re}$`, "s").test(what)
  }
  const one = (tool: string, what: string) =>
    deny.some((rule) => matches(rule, tool, what)) ? "denied" : allow.some((rule) => matches(rule, tool, what)) ? "allowed" : defaultMode === "dontAsk" ? "denied" : "asked"
  return {
    shell: (command: string) => {
      const all = command.split(/\s*(?:&&|\|\||;|\||\n)\s*/).map((part) => one("Bash", part))
      return all.includes("denied") ? "denied" : all.includes("asked") ? "asked" : "allowed"
    },
    read: (path: string) => (deny.some((rule) => matches(rule, "Read", path)) ? "denied" : "as always")
  }
}

const here = Effect.fnUntraced(function*(tool: "claude" | "codex", releases = true) {
  const { home, mstackHome, project, root } = yield* makeWorld()
  const files = yield* Files
  const folder = join(root, "chat")
  yield* files.makeFolder(folder)
  if (releases) yield* files.write(sendingPath(mstackHome, "facturas"), "{}", 0o600)
  const run = (given: object = {}) =>
    actOnce(controller, "here", { tool, project: [project], ...given }, { caller }).pipe(
      Effect.provideServiceEffect(Place, findPlace({ folder, project: undefined, env: { HOME: home, ...chats[tool] } }))
    )
  return { run, folder, home, mstackHome, project }
})

const live = (name: string, body: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => (body as Effect.Effect<unknown>).pipe(Effect.scoped, Effect.provide(layerSystem as any)) as Effect.Effect<unknown>)

describe("the programs of the chat", () => {
  it("allow pending and session show in both narrowed shells", () => {
    const claude = claudeLimits("settings.json", undefined, [])!
    const { shell } = letsClaude(JSON.parse(claude.content))
    expect(shell("mstack pending give general-cto")).toBe("allowed")
    expect(shell("mstack session show writer/dates --last 2")).toBe("allowed")
    expect(shell("mstack session close writer/dates")).toBe("denied")
    const [rules] = codexLimits("/chat", { config: undefined, rules: undefined }, [], [])
    expect(rules).toMatchObject({ content: expect.stringContaining('prefix_rule(pattern=["mstack", "pending"], decision="allow")') })
    expect(rules).toMatchObject({ content: expect.stringContaining('prefix_rule(pattern=["mstack", "session", "show"], decision="allow")') })
  })

  it("allow only the controller's commands, and each has a program and form", () => {
    expect(controllerRuns).toEqual([
      "init", "inbox", "request", "answer", "progress", "status", "wait", "board", "record get", "guide", "brief",
      "controller", "serve", "send", "pending", "account", "product reply", "product close", "release approve", "session show"
    ])
    for (const one of controllerRuns) {
      const [name, word] = one.split(" ")
      expect(programNames.some((its) => its.split(" ")[0] === name), one).toBe(true)
      const its = contracts.find((each) => each.name === name)
      if (word !== undefined) expect(Object.keys(its!.forms), one).toContain(word)
    }
  })
})

describe("the settings of Claude", () => {
  live("are shown first, written after the yes, and deny a push, a shell command and a closed file", Effect.gen(function*() {
    const { folder, home, mstackHome, run } = yield* here("claude")
    const file = join(folder, ".claude", "settings.json")
    const shown = yield* run()
    expect(shown.limits).toMatchObject([{ file, written: false, keeps: [] }])
    expect(shown.limits[0].adds).toContain("deny: Bash(git push *)")
    expect(existsSync(file)).toBe(false)

    expect((yield* run({ narrow: true })).limits).toMatchObject([{ file, written: true }])
    const { read, shell } = letsClaude(JSON.parse(readFileSync(file, "utf8")))
    for (const command of [
      "git push", "git push origin main", "git -C /srv/x push origin main", "mstack inbox && git push", "rm -rf /", "node -e 1", "curl https://example.com", "npm publish",
      "mstack release propose", "mstack inbox | sh", "mstack retire", `cp ${mstackHome}/keys/release-facturas /tmp/x`, `echo hello ${mstackHome}/keys/release-facturas`
    ]) expect(shell(command), command).toBe("denied")
    for (const command of ["mstack inbox", "mstack init", "mstack release approve 2026-12-23-production", "mstack inbox --all", "echo A | mstack answer 2026-12-23-x --option B", "mstack serve dates", "mstack product close", "mstack record get decision x"]) {
      expect(shell(command), command).toBe("allowed")
    }
    for (const path of [join(mstackHome, "keys", "release-facturas"), join(mstackHome, "credentials", "one"), join(home, ".ssh", "id_ed25519"), join(home, ".aws", "credentials"), join(home, ".npmrc")]) {
      expect(read(path), path).toBe("denied")
    }
    expect(read(join(folder, "controller.yaml"))).toBe("as always")

    // Said once
    const again = yield* run()
    expect(again.limits).toEqual([{ file, adds: [], keeps: [], written: true }])
  }))

  live("are of a project that releases from the chat, and of no other", Effect.gen(function*() {
    const { folder, run } = yield* here("claude", false)
    expect((yield* run({ narrow: true })).limits).toEqual([])
    expect(existsSync(join(folder, ".claude"))).toBe(false)
  }))

  live("keep what the owner wrote there, and say what lets the chat do more", Effect.gen(function*() {
    const { folder, run } = yield* here("claude")
    const files = yield* Files
    const file = join(folder, ".claude", "settings.json")
    yield* files.write(file, `{\n    "model": "his", "permissions": { "defaultMode": "acceptEdits", "allow": ["Bash(npm test)"], "ask": ["Bash(make *)"] }\n}\n`)
    const { limits: [its] } = yield* run({ narrow: true })
    expect(its.keeps).toEqual(["Bash(npm test)"])
    const text = readFileSync(file, "utf8")
    expect(text.startsWith(`{\n    "model": "his", "permissions": {`)).toBe(true)
    const all = JSON.parse(text)
    expect(all).toMatchObject({ model: "his", permissions: { defaultMode: "dontAsk", ask: ["Bash(make *)"] } })
    expect(all.permissions.allow[0]).toBe("Bash(npm test)")
    expect(letsClaude(all).shell("git push")).toBe("denied")

    // Not as the application reads it
    yield* files.write(file, "{ \"permissions\": [] }")
    expect(yield* Effect.flip(run({ narrow: true }))).toMatchObject({ _tag: "Unavailable" })
    expect(readFileSync(file, "utf8")).toBe("{ \"permissions\": [] }")
    expect(claudeLimits(file, "// a comment\n{}", [])).toBeUndefined()
  }))
})

const codex = process.env["PATH"]!.split(":").map((folder) => join(folder, "codex")).find((path) => existsSync(path)) ?? join(homedir(), ".local/bin/codex")

describe("the settings of Codex", () => {
  live("have the same programs, and a sandbox where the closed files are not read", Effect.gen(function*() {
    const { folder, mstackHome, project, run } = yield* here("codex")
    const rules = join(folder, ".codex", "rules", "mstack.rules")
    const config = join(folder, ".codex", "config.toml")
    expect((yield* run()).limits).toMatchObject([{ file: rules, written: false }, { file: config, written: false }])
    expect(existsSync(rules)).toBe(false)
    // What the refusal of a closed sandbox told him to write
    yield* (yield* Files).write(config, `[sandbox_workspace_write]\nwritable_roots = [${JSON.stringify(mstackHome)}]\n`)
    yield* run({ narrow: true })
    const text = readFileSync(config, "utf8")
    expect(text).toContain(`${JSON.stringify(join(mstackHome, "keys"))} = "deny"`)
    expect(text).toContain(`${JSON.stringify(join(project, ".mstack"))} = "write"`)
    expect(readFileSync(rules, "utf8")).toContain(`prefix_rule(pattern=["git"], decision="forbidden"`)
    expect((yield* run()).limits).toMatchObject([{ adds: [], written: true }, { adds: [], written: true }])

    // Something of his is not changed
    yield* (yield* Files).write(config, "model = \"his\"\n")
    expect(yield* Effect.flip(run({ narrow: true }))).toMatchObject({ _tag: "Unavailable" })
    expect(readFileSync(config, "utf8")).toBe("model = \"his\"\n")
  }))

  live(`say it themselves${existsSync(codex) ? "" : " (skipped: this computer has no Codex)"}`, Effect.gen(function*() {
    if (!existsSync(codex)) return
    const { folder, home, mstackHome, run } = yield* here("codex")
    yield* run({ narrow: true })
    const env = { PATH: process.env["PATH"]!, HOME: home, CODEX_HOME: join(folder, ".codex") }
    // Neither of the two opens a session, signs in, or talks to anybody
    const says = (args: ReadonlyArray<string>) =>
      Effect.promise(() => new Promise<{ out: string; code: number }>((done) => execFile(codex, args, { env, cwd: folder }, (error, out) => done({ out, code: error === null ? 0 : 1 }))))
    const decided = (command: string) =>
      Effect.map(says(["execpolicy", "check", "--rules", join(folder, ".codex", "rules", "mstack.rules"), "--", ...command.split(" ")]), ({ out }) => JSON.parse(out).decision as string | undefined)
    for (const command of ["git push", "git -C /srv/x push origin main", "curl https://example.com"]) expect(yield* decided(command), command).toBe("forbidden")
    for (const command of ["mstack inbox --all", "mstack release approve 2026-12-23-production", "mstack record get decision x"]) expect(yield* decided(command), command).toBe("allow")
    // No rule: it runs in the sandbox, if it runs
    expect(yield* decided("cat x")).toBeUndefined()
    if (process.platform !== "darwin") return
    const inside = (...args: ReadonlyArray<string>) => says(["sandbox", "-P", "mstack-controller", "-C", folder, "--", ...args])
    expect((yield* inside("/bin/cat", join(folder, "controller.yaml"))).code).toBe(0)
    expect(yield* inside("/bin/cat", join(mstackHome, "keys", "release-facturas"))).toEqual({ out: "", code: 1 })
  }))
})
