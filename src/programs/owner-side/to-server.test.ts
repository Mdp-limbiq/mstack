import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { makeOwner } from "../../notifier/fixtures/folder.ts"
import type { Owner } from "../../notifier/fixtures/folder.ts"

// The programs of the owner's side as commands, with a project of a server: who may speak there is looked at here.

const program = fileURLToPath(new URL("./fixtures/to-server.ts", import.meta.url))
let owner: Owner
beforeEach(() => void (owner = makeOwner()))
afterEach(() => owner.remove())

const mstack = (folder: string, chat: string, args: ReadonlyArray<string>, input = "") => {
  const { status, stderr, stdout } = spawnSync(process.execPath, [program, ...args], {
    cwd: folder,
    env: { PATH: process.env["PATH"], HOME: owner.home, CLAUDE_CODE_SESSION_ID: chat, SERVER: join(owner.root, "server") },
    input,
    encoding: "utf8"
  })
  return { code: status, out: stdout, err: stderr }
}
/** What got to the server. */
const arrived = () => {
  const path = join(owner.root, "server")
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>) : []
}

const id = "2026-12-23-del-servidor"
const mark = `decision/${id}@${"0".repeat(16)}`

describe("a command of the owner's chat", () => {
  it.each([["a server", "casa"], ["this computer", null]] as const)("not-yours: writes nothing in the project of another chat, that is on %s", (_, host) => {
    owner.project("project", { tool: "claude", id: "chat-2" }, host)
    const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
    const to = ["--project", "project"]
    for (const [args, input] of [
      [["answer", id, "--option", "B", ...to], "Dale"],
      [["inbox", "--shown", mark, ...to], ""],
      [["send", "general-cto", ...to], "Hola"],
      [["request", "draft", ...to], "Facturas"],
      [["request", "withdraw", id, ...to], ""]
    ] as const) {
      const { code, err } = mstack(folder, "chat-1", args, input)
      expect({ args, code }).toEqual({ args, code: 1 })
      expect(err).toContain("refused: not-yours\nThis chat is not the controller of project, whose folder is ")
    }
    expect(arrived()).toEqual([])
  })

  it.each([["a server", "casa"], ["this computer", null]] as const)("not-yours: starts no mstack in the project of another chat, that is on %s", (_, host) => {
    owner.project("project", { tool: "claude", id: "chat-2" }, host)
    const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
    for (const chat of ["chat-1", "chat-of-nobody"]) {
      const { code, err } = mstack(folder, chat, ["init", "--project", "project"], "name: project\n")
      expect({ chat, code }).toEqual({ chat, code: 1 })
      expect(err).toContain(`refused: not-yours\nThis chat is not the controller of project, whose folder is ${join(owner.root, "project controller")}`)
    }
    expect(arrived()).toEqual([])
  })

  it("starts mstack in its own project, and any chat in one that has no controller", () => {
    const folder = owner.project("project", { tool: "claude", id: "chat-2" }, "casa")
    owner.write(join(owner.home, ".mstack", "projects.yaml"), JSON.stringify({ projects: [
      { name: "project", path: join(owner.root, "project"), host: "casa", controller: folder },
      { name: "nuevo", path: "/srv/nuevo", host: "casa" }
    ] }))
    expect(mstack(folder, "chat-2", ["init"], "name: project\n")).toMatchObject({ code: 0, err: "" })
    expect(mstack(owner.root, "chat-9", ["init", "--project", "nuevo"], "name: nuevo\n")).toMatchObject({ code: 0, err: "" })
    expect(arrived()).toMatchObject([{ program: "init", project: "project" }, { program: "init", project: "nuevo" }])
  })

  it("a link to a project is that project", () => {
    owner.project("project", { tool: "claude", id: "chat-2" })
    const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
    const [its, of2] = [join(owner.root, "enlace"), join(owner.root, "enlace-2")]
    symlinkSync(join(owner.root, "facturas"), its)
    symlinkSync(join(owner.root, "project"), of2)
    expect(mstack(folder, "chat-1", ["answer", id, "--option", "B", "--project", its], "Dale").err).not.toContain("not-yours")
    expect(mstack(folder, "chat-1", ["answer", id, "--option", "B", "--project", of2], "Dale").err).toContain("This chat is not the controller of project,")
  })

  it("a path with a slash at the end is the project that has that path", () => {
    owner.project("project", { tool: "claude", id: "chat-2" })
    const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
    const { code, err } = mstack(folder, "chat-1", ["answer", id, "--option", "B", "--project", `${join(owner.root, "project")}/`], "Dale")
    expect(code).toBe(1)
    expect(err).toContain(`This chat is not the controller of project, whose folder is ${join(owner.root, "project controller")}`)
  })

  it("goes to the server of its own project, and to a project of its portfolio", () => {
    const folder = owner.project("project", { tool: "claude", id: "chat-2" }, "casa")
    owner.project("facturas", { tool: "claude", id: "chat-1" })
    expect(mstack(folder, "chat-2", ["answer", id, "--option", "B"], "Dale")).toMatchObject({ code: 0, err: "" })
    expect(mstack(folder, "chat-2", ["answer", id, "--option", "B", "--project", "project"], "Dale")).toMatchObject({ code: 0, err: "" })
    expect(arrived()).toMatchObject([{ program: "answer", caller: "Controller" }, { program: "answer", caller: "Controller" }])
  })

  it("reads the project of another chat, as one more chat", () => {
    owner.project("project", { tool: "claude", id: "chat-2" }, "casa")
    const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
    const { code, err, out } = mstack(folder, "chat-1", ["inbox", "--project", "project"])
    expect({ code, err }).toEqual({ code: 0, err: "" })
    expect(out).toContain("¿Del servidor?")
    expect(out).toContain(`-> only the chat that is registered in ${join(owner.root, "project controller")} closes it`)
  })
})

describe("what is looked at here before it goes", () => {
  it("not-the-owner: an account needs the words of the owner in the registered chat, and to look at one it does not", () => {
    const folder = owner.project("project", { tool: "claude", id: "chat-2" }, "casa")
    const pool = ["account pool", "main", "--projects", "all"]
    for (const args of [pool, ["account use", "chatgpt-plan", "plan-2"]]) {
      const { code, err } = mstack(folder, "chat-2", args)
      expect({ args, code }).toEqual({ args, code: 1 })
      expect(err).toContain("refused: not-the-owner\nOnly the owner does this\nRun it in a terminal, or from the registered chat with what the owner wrote")
    }
    expect(arrived()).toEqual([])
    expect(mstack(folder, "chat-2", pool, "Que la use todo")).toMatchObject({ code: 0, err: "" })
    expect(mstack(folder, "chat-2", ["account use"])).toMatchObject({ code: 0, err: "" })
    // Only to look at it is not kept when there is no connection
    expect(arrived()).toMatchObject([{ program: "account", args: ["pool", ...pool.slice(1)], writes: true }, { program: "account", args: ["use"], writes: false }])
  })

  it("what is wrong in a command is said at once, and not when it gets there", () => {
    const folder = owner.project("project", { tool: "claude", id: "chat-2" }, "casa")
    const { code, err } = mstack(folder, "chat-2", ["answer", "not a decision", "--option", "B"], "Dale")
    expect(code).toBe(2)
    expect(err).toContain("mstack answer")
    expect(arrived()).toEqual([])
  })
})

describe("what a server refused of what was kept", () => {
  const request = "11111111-1111-4111-8111-111111111111"

  it("is printed by `mstack inbox` beside what the server has, and is closed by its mark", () => {
    const folder = owner.project("project", { tool: "claude", id: "chat-2" }, "casa")
    const other = owner.project("facturas", { tool: "claude", id: "chat-1" })
    const file = join(owner.home, ".mstack", "remote", "project", "refused", `${request}.json`)
    owner.write(file, JSON.stringify({
      request_id: request, program: "answer", arguments: [id, "--option", "B"], input: "Dale, $1500\n",
      says: "mstack answer: refused: already-answered\nThe owner answered it with A", at: "2026-12-23T11:00:00.000Z"
    }))
    const { code, err, out } = mstack(folder, "chat-2", ["inbox"])
    expect({ code, err }).toEqual({ code: 0, err: "" })
    expect(out).toContain("¿Del servidor?")
    expect(out).toContain("Dale, $1500\n\nPor qué: esa pregunta ya tenía respuesta.")
    const close = /mstack (inbox --shown refused\/\S+)/.exec(out)![1]!.split(" ")

    expect(mstack(other, "chat-1", [...close, "--project", "project"])).toMatchObject({ code: 1 })
    expect(existsSync(file)).toBe(true)
    expect(mstack(folder, "chat-2", close)).toEqual({ code: 0, out: "Recorded as shown.\n", err: "" })
    expect(existsSync(file)).toBe(false)
    expect(mstack(folder, "chat-2", ["inbox"]).out).not.toContain("Dale")
    // The server was only read, and a mark of its own still goes there
    expect(arrived().every(({ args }) => !(args as Array<string>).includes("--shown"))).toBe(true)
    expect(mstack(folder, "chat-2", ["inbox", "--shown", mark])).toMatchObject({ code: 0 })
    expect(arrived().at(-1)).toMatchObject({ program: "inbox", args: ["--shown", mark], caller: "Controller" })
  })
})
