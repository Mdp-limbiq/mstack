import { Effect } from "effect"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import packageFile from "../../../package.json" with { type: "json" }
import { parseCommand } from "./arguments.ts"
import { endsWhenStoppedWith, writesWith } from "./contract.ts"
import { inbox } from "./contracts/inbox.ts"
import { supervise } from "./contracts/supervise.ts"
import { record } from "./contracts/record.ts"
import { contracts } from "./contracts/index.ts"
import { helpOf } from "./help.ts"
import { readFields } from "./input.ts"
import { version } from "./version.ts"

// The frame as a real process, with its arguments, its streams and its end.

const run = fileURLToPath(new URL("./fixtures/run.ts", import.meta.url))
const product = contracts.find((one) => one.name === "product")!
let home: string
let project: string

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mstack-frame-")))
  project = join(home, "facturas")
  mkdirSync(project)
  writeFileSync(join(project, "mstack.yaml"), "")
})
afterAll(() => rmSync(home, { recursive: true, force: true }))

interface With {
  readonly input?: string | Uint8Array
  readonly env?: Record<string, string>
  readonly cwd?: string
}

const sample = (args: ReadonlyArray<string>, { cwd = project, env = {}, input = "" }: With = {}) => {
  const { status, stderr, stdout } = spawnSync(process.execPath, [run, ...args], {
    cwd,
    env: { PATH: process.env["PATH"], HOME: home, ...env },
    input,
    encoding: "utf8"
  })
  return { code: status, out: stdout, err: stderr }
}

describe("the exit codes", () => {
  it("0: done", () => expect(sample(["nothing"])).toEqual({ code: 0, out: "{\"done\":true}\n", err: "" }))

  it("1: refused, with the rule and what satisfies it on standard error", () =>
    expect(sample(["end", "refused"])).toEqual({
      code: 1,
      out: "",
      err: "mstack sample: refused: sample-rule\nIt has no goal\nGive it one\n"
    }))

  it("1: the answer is no", () => expect(sample(["end", "no"])).toMatchObject({ code: 1, err: "" }))

  it("2: used wrongly", () => {
    expect(sample(["end", "misused"])).toMatchObject({ code: 2, out: "" })
    expect(sample(["end", "misused"]).err).toContain("that is not a day")
  })

  it("3: could not run", () => {
    expect(sample(["end", "unavailable"])).toMatchObject({ code: 3, err: "mstack sample: could not run: git: it did not answer\n" })
    expect(sample(["end", "broken"])).toMatchObject({ code: 3, out: "" })
  })

  it("4: time ran out, or the result comes later", () => {
    expect(sample(["end", "time"])).toMatchObject({ code: 4, err: "mstack sample: ten minutes passed\n" })
    expect(sample(["end", "later"])).toMatchObject({ code: 4, err: "" })
  })
})

describe("what is wrong with a command", () => {
  it.each([
    [["nothing", "--colour"], "--colour"],
    [["nothing", "more"], "standard input"],
    [["other"], "nothing, echo"],
    [[], "nothing, echo"],
    [["add"], "--line is missing"],
    [["count"], "<to> is missing"],
    [["end", "badly"], "how"],
    [["echo", "--times", "many"], "times"],
    [["nothing", "--request-id", "7"], "not a UUID"],
    [["--colour", "nothing"], "--colour"],
    [["who", "--project", "nowhere"], "nowhere"]
  ])("%j ends with 2", (args, says) => {
    const { code, err, out } = sample(args)
    expect({ code, out }).toEqual({ code: 2, out: "" })
    expect(err).toContain(says)
  })
})

describe("standard input", () => {
  const prose = `Cobra $1500 y no $HOME, con "comillas", 'simples', \`atrás\` y \\n.\r\n\n  ¿Está?\t— 100 %\n\n`

  it("gives prose byte for byte", () => {
    expect(JSON.parse(sample(["echo", "--json"], { input: prose }).out)).toBe(prose)
    expect(sample(["echo"], { input: prose }).out).toBe(prose)
  })

  it("keeps a text that looks like something else", () =>
    expect(JSON.parse(sample(["echo", "--json"], { input: "\uFEFF---\na: 1\n---\n" }).out)).toBe("\uFEFF---\na: 1\n---\n"))

  it("refuses bytes that are not UTF-8, because it would change them", () =>
    expect(sample(["echo"], { input: new Uint8Array([0x61, 0xff]) }).code).toBe(2))

  it("reads a header before the prose, and only at the start", () => {
    const read = (input: string) => JSON.parse(sample(["page", "--json"], { input }).out) as unknown
    expect(read(`---\ntitle: Fechas\n---\n${prose}`)).toEqual({ title: "Fechas", body: prose })
    expect(read(prose)).toEqual({ body: prose })
  })

  it("tells where the text goes when product reply receives words as a YAML key", async () => {
    const bytes = Buffer.from("---\nunderstood: yes\nwords: $1500\n---\n")
    const error = await Effect.runPromise(Effect.flip(readFields(product.forms["reply"]!, bytes)))
    expect(error.says).toContain("`words` is not a YAML key")
    expect(error.says).toContain("as it is after the second `---`")
  })

  it("reads keys in YAML", () => {
    expect(JSON.parse(sample(["keys", "a", "--json"], { input: "goal: Que $1500 llegue\nfiles: [a.ts]\n" }).out)).toEqual({
      id: "a",
      goal: "Que $1500 llegue",
      files: ["a.ts"]
    })
    expect(sample(["keys", "a"], { input: "goal: x\ngaol: y\n" })).toMatchObject({ code: 2 })
    expect(sample(["keys", "a"], { input: "goal: x\nid: b\n" })).toMatchObject({ code: 2 })
    expect(sample(["keys", "a"], { input: "- x\n" })).toMatchObject({ code: 2 })
    expect(sample(["keys", "a"], { input: "goal: [x\n" })).toMatchObject({ code: 2 })
    expect(sample(["keys", "a"])).toMatchObject({ code: 2 })
  })

  it("reads and gives NDJSON", () => {
    const input = "{\"name\":\"a\",\"size\":1}\n\n{\"name\":\"b\",\"size\":2}\n"
    expect(sample(["rows"], { input }).out).toBe("a 1\nb 2\n")
    expect(sample(["rows", "--json"], { input }).out).toBe("{\"name\":\"a\",\"size\":1}\n{\"name\":\"b\",\"size\":2}\n")
    const wrong = sample(["rows"], { input: "{\"name\":\"a\",\"size\":1}\n{name}\n" })
    expect(wrong.code).toBe(2)
    expect(wrong.err).toContain("line 2")
  })
})

it("ends with 0 when who reads has enough", () => {
  const { status, stderr, stdout } = spawnSync(
    "bash",
    ["-c", "\"$NODE\" \"$RUN\" count 200000 | head -1; exit ${PIPESTATUS[0]}"],
    { cwd: project, env: { PATH: process.env["PATH"], HOME: home, NODE: process.execPath, RUN: run }, encoding: "utf8" }
  )
  expect({ status, stderr, stdout }).toEqual({ status: 0, stderr: "", stdout: "1\n" })
})

it("keeps the answer of the program when who reads has enough", () => {
  const calls = join(home, "calls-of-head")
  const { status, stderr, stdout } = spawnSync(
    "bash",
    ["-c", "\"$NODE\" \"$RUN\" faults 200000 | head -1; exit ${PIPESTATUS[0]}"],
    { cwd: project, env: { PATH: process.env["PATH"], HOME: home, NODE: process.execPath, RUN: run, SAMPLE_CALLS: calls }, encoding: "utf8" }
  )
  expect({ status, stderr, stdout }).toEqual({ status: 1, stderr: "", stdout: "1\n" })
  expect(JSON.parse(readFileSync(calls, "utf8"))).toMatchObject({ exit_code: 1 })
})

describe("words that go only with some options", () => {
  it("are not waited for in a call without them, though nobody closes its input", async () => {
    const child = spawn(process.execPath, [run, "seen"], { cwd: project, env: { PATH: process.env["PATH"], HOME: home }, stdio: ["pipe", "ignore", "ignore"] })
    expect(await once(child, "exit")).toEqual([0, null])
    child.stdin.end()
  })

  it("setup", () => {
    const { readsInput } = contracts.find((one) => one.name === "setup")!.forms["only"] as unknown as { readonly readsInput?: (given: object) => boolean }
    expect(readsInput?.({})).not.toBe(true)
    expect(["install", "upgrade", "remove"].map((one) => readsInput?.({ [one]: true }))).toEqual([true, true, true])
  })

  it("account use, that with nothing only says which account each provider uses", () => {
    const { readsInput } = contracts.find((one) => one.name === "account use")!.forms["only"] as unknown as { readonly readsInput?: (given: object) => boolean }
    expect([{}, { all: true }, { provider: "openai" }].map((given) => readsInput?.(given))).toEqual([false, false, true])
  })
})

describe("a program that is asked to stop", () => {
  const stopped = async (word: string, signal: "SIGTERM" | "SIGINT") => {
    const calls = join(home, `calls-${word}-${signal}`)
    const child = spawn(process.execPath, [run, word], {
      cwd: project,
      env: { PATH: process.env["PATH"], HOME: home, SAMPLE_CALLS: calls },
      stdio: ["ignore", "pipe", "ignore"]
    })
    const ended = once(child, "exit")
    await once(child.stdout, "data")
    child.kill(signal)
    const [code] = await ended as [number | null]
    return { code, rows: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown) : [] }
  }

  it.each(["SIGTERM", "SIGINT"] as const)("ends with 3 and leaves its row: %s", async (signal) => {
    const { code, rows } = await stopped("hold", signal)
    expect(code).toBe(3)
    expect(rows).toMatchObject([{ kind: "end", program: "sample hold", exit_code: 3, failure: null }])
  })

  it("ends with 0 when that is how it ends", async () => {
    const { code, rows } = await stopped("stay", "SIGTERM")
    expect(code).toBe(0)
    expect(rows).toMatchObject([{ exit_code: 0, failure: null }])
    const byItself = contracts.flatMap((one) => Object.values(one.forms).filter((its) => endsWhenStoppedWith(its, { follow: true })).map(() => one.name))
    expect(byItself.sort()).toEqual(["events", "inbox", "notifier", "supervise"])
    expect(endsWhenStoppedWith(inbox.forms.only, {})).toBe(false)
    // Who asks for a stop and does not wait for it does not know whether it was done
    for (const asks of [{ stop: true }, { pause: true }]) expect(endsWhenStoppedWith(supervise.forms.only, asks)).toBe(false)
  })
})

it("prints all of a long result before it ends", () =>
  expect(sample(["count", "30000"]).out.trimEnd().split("\n")).toHaveLength(30_000))

it("takes the options before the word too", () => {
  expect(sample(["--times", "2", "echo", "--json"], { input: "x" })).toMatchObject({ code: 0, out: "\"x\"\n" })
  expect(sample(["--project", project, "--json", "nothing"])).toMatchObject({ code: 0 })
  expect(parseCommand(record, ["--rev", "2", "put", "backlog", "x"])).toMatchObject({
    word: "put",
    given: { rev: 2, kind: "backlog", id: "x" }
  })
  expect(parseCommand(record, ["--rev=2", "--json", "put", "backlog"])).toMatchObject({ word: "put", given: { rev: 2, kind: "backlog" } })
})

describe("the help and the version", () => {
  it("product reply help separates the owner's text from the YAML header", () => {
    const help = helpOf(product, "reply")
    expect(help).toMatch(/these keys in YAML between two lines of `---`:\n  understood +Only if it helps/)
    expect(help).not.toMatch(/^ +words\s/m)
    expect(help).toContain("After the second `---`, the text as it is:\n  What the owner said, exactly as they wrote it")
  })

  it("prose help describes the text without a field name", () => {
    expect(helpOf(product, "close")).toContain("On standard input, the text as it is:\n  Exactly what the owner wrote")
  })

  it("answers also when the rest is wrong", () => {
    expect(sample(["--version"])).toEqual({ code: 0, out: "mstack 3.0.5\n", err: "" })
    expect(version).toBe(packageFile.version)
    const help = sample(["keys", "--help", "--colour"])
    expect(help.code).toBe(0)
    expect(help.out).toContain("Usage: mstack sample keys <id> < input")
    expect(help.out).toContain("goal")
    expect(sample(["--help"]).out).toContain("Gives back a text")
  })
})

describe("who calls", () => {
  const who = (env: Record<string, string>, cwd?: string) => {
    const { out } = sample(["who", "--json"], cwd === undefined ? { env } : { env, cwd })
    return (JSON.parse(out) as { caller: unknown }).caller
  }
  const chat = "6b0f1f0e-9d1c-4d57-8b5e-2f6f0f3c1a11"

  it("is a service with no terminal and no chat", () => expect(who({})).toEqual({ _tag: "Service" }))

  it("is a chat, that is only the controller where it is registered", () => {
    const folder = join(home, "controller")
    mkdirSync(folder)
    writeFileSync(
      join(folder, "controller.yaml"),
      `format: "2.0"\nproject: ${project}\nchat: { tool: codex, id: ${chat}, registered_at: 2026-12-23T10:00:00Z }\n`
    )
    expect(who({ CODEX_THREAD_ID: chat })).toEqual({ _tag: "Chat", chats: [{ tool: "codex", id: chat }] })
    expect(who({ CODEX_THREAD_ID: chat }, folder)).toEqual({ _tag: "Controller", tool: "codex", chat })
    // Opened from the other one, so both are set
    expect(who({ CODEX_THREAD_ID: chat, CLAUDE_CODE_SESSION_ID: "x" }, folder)).toEqual({ _tag: "Controller", tool: "codex", chat })
    expect(who({ CLAUDE_CODE_SESSION_ID: chat }, folder)).toEqual({ _tag: "Chat", chats: [{ tool: "claude", id: chat }] })
  })

  it("is the supervisor in what it starts", () => expect(who({ MSTACK_CALLER: "supervisor" })).toEqual({ _tag: "Supervisor" }))

  it("is refused in the shell of a role, and it is told which tool it has", () => {
    const { code, err } = sample(["who"], { env: { MSTACK_SESSION: `1:writer/fechas:${project}`, MSTACK_CALLER: "owner:terminal" } })
    expect(code).toBe(1)
    expect(err).toContain("refused: use-the-tool")
    expect(err).toContain("writer/fechas")
    expect(err).toContain("`sample_who`")
  })

  it("is refused when the program is not for them", () => {
    const { code, err } = sample(["owner"])
    expect(code).toBe(1)
    expect(err).toContain("refused: not-yours")
  })
})

describe("where the project is", () => {
  const where = (args: ReadonlyArray<string>, cwd: string) => {
    const { code, err, out } = sample(["who", "--json", ...args], { cwd })
    return code === 0 ? (JSON.parse(out) as { project: { name: string; path: string } }).project : err
  }

  it("is the folder, one above it, the one of --project, or the one of the controller", () => {
    const inside = join(project, "src", "deep")
    mkdirSync(inside, { recursive: true })
    expect(where([], inside)).toMatchObject({ name: "facturas", path: project })
    expect(where(["--project", project], home)).toMatchObject({ path: project })
    expect(where([], home)).toContain("there is no project in this folder")

    mkdirSync(join(home, ".mstack"))
    writeFileSync(
      join(home, ".mstack", "projects.yaml"),
      `format: "2.0"\nprojects:\n  - { name: cobros, path: ${project}, host: null, controller: null }\n  - { name: otro, path: /srv/otro, host: vps, controller: null }\n`
    )
    expect(where(["--project", "cobros"], home)).toMatchObject({ name: "cobros", path: project })
    expect(where([], inside)).toMatchObject({ name: "cobros" })

    const portfolio = join(home, "portfolio")
    mkdirSync(portfolio)
    writeFileSync(join(portfolio, "controller.yaml"), "format: \"2.0\"\nprojects: [cobros, otro]\n")
    expect(where([], portfolio)).toContain("cobros, otro")
    expect(where(["--project", "cobros"], portfolio)).toMatchObject({ path: project })
    // This build has no way to a server
    expect(sample(["who", "--project", "otro"], { cwd: home })).toMatchObject({ code: 3 })
  })
})

describe("a project of a server", () => {
  const server = () => {
    const at = join(home, "from-the-mac")
    mkdirSync(join(at, ".mstack"), { recursive: true })
    writeFileSync(
      join(at, ".mstack", "projects.yaml"),
      `format: "2.0"\nprojects:\n  - { name: otro, path: /srv/otro, host: vps, controller: null }\n`
    )
    return { cwd: home, env: { HOME: at, SAMPLE_SERVER: "1", SAMPLE_CALLS: join(at, "calls") } }
  }

  it("sends the command there, with who calls, and gives what comes back", () => {
    const { code, err, out } = sample(["add", "--project", "otro", "--line", "$1500", "--request-id=0b5f3c52-6f6d-4f0e-9a39-6d737461636b"], server())
    expect({ code, err }).toEqual({ code: 1, err: "from the server\n" })
    expect(JSON.parse(out)).toEqual({
      host: "vps",
      program: "sample",
      args: ["add", "--line", "$1500"],
      input: null,
      caller: "Service",
      requestId: "0b5f3c52-6f6d-4f0e-9a39-6d737461636b",
      writes: true
    })
    expect(JSON.parse(sample(["echo", "--project=otro"], { ...server(), input: "$1500 \"x\"\n" }).out)).toMatchObject({ input: "$1500 \"x\"\n" })
    const writes = (args: ReadonlyArray<string>) =>
      (JSON.parse(sample(["seen", "--project", "otro", ...args], server()).out) as { writes: boolean }).writes
    expect([writes([]), writes(["--shown", "x"])]).toEqual([false, true])
    expect([writesWith(inbox.forms.only, {}), writesWith(inbox.forms.only, { shown: "notice/a@0123456789abcdef" })]).toEqual([false, true])
    // The row is of the server
    expect(existsSync(server().env.SAMPLE_CALLS)).toBe(false)
  })

  it("refuses here what whoever calls may not do", () =>
    expect(sample(["owner", "--project", "otro"], server())).toMatchObject({ code: 1, out: "" }))
})

describe("the row that each call leaves", () => {
  let next = 0
  const files = () => {
    next += 1
    return { SAMPLE_CALLS: join(home, `calls-${next}`), SAMPLE_FILE: join(home, `lines-${next}`) }
  }
  const rows = (env: { readonly SAMPLE_CALLS: string }) =>
    readFileSync(env.SAMPLE_CALLS, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>)
  const id = "0b5f3c52-6f6d-4f0e-9a39-6d737461636b"

  it("has its time, its code and an id of its own", () => {
    const env = files()
    expect(sample(["nothing"], { env }).code).toBe(0)
    expect(sample(["end", "refused"], { env }).code).toBe(1)
    expect(sample(["nothing", "--colour"], { env }).code).toBe(2)
    const all = rows(env)
    expect(all.map((row) => [row["kind"], row["program"], row["exit_code"], row["failure"], row["version"]])).toEqual([
      ["end", "sample nothing", 0, null, "3.0.5"],
      ["end", "sample end", 1, null, "3.0.5"],
      ["end", "sample nothing", 2, null, "3.0.5"]
    ])
    expect(new Set(all.map((row) => row["request_id"])).size).toBe(3)
    for (const row of all) expect(row["seconds"]).toBeGreaterThan(0)
  })

  it("has a fingerprint with code 3, and never a word of the error", () => {
    const env = files()
    expect(sample(["end", "broken"], { env }).code).toBe(3)
    expect(sample(["end", "unavailable"], { env }).code).toBe(3)
    expect(rows(env).map((row) => (row["failure"] as { class: string }).class)).toEqual(["TypeError", "Unavailable"])
    expect(readFileSync(env.SAMPLE_CALLS, "utf8")).not.toMatch(/secret|somebody|answer/)
  })

  it("gives the first result to a call that is repeated, and does it once", () => {
    const env = files()
    const add = (line: string) => sample(["add", "--line", line, "--request-id", id.toUpperCase()], { env })
    const first = add("$1500")
    expect(first).toEqual({ code: 0, out: "{\"added\":\"$1500\"}\n", err: "" })
    expect(add("$1500")).toEqual(first)
    expect(readFileSync(env.SAMPLE_FILE, "utf8")).toBe("$1500\nsample add [{\"added\":\"$1500\"}]\n")
    const other = add("$1600")
    expect(other.code).toBe(1)
    expect(other.err).toContain("refused: same-request-id")
    expect(rows(env).map((row) => row["kind"])).toEqual(["keep", "end"])
  })

  it("keeps no result of a call that nobody can repeat", () => {
    const env = files()
    expect(sample(["add", "--line", "a"], { env }).code).toBe(0)
    expect(rows(env).map((row) => row["kind"])).toEqual(["end"])
  })

  it("does not change how it ends when it cannot be written", () => {
    const env = { SAMPLE_CALLS: "broken", SAMPLE_FILE: join(home, "lines-broken") }
    expect(sample(["nothing"], { env })).toEqual({
      code: 0,
      out: "{\"done\":true}\n",
      err: "mstack: the time of this call was not kept\n"
    })
    expect(sample(["end", "refused"], { env }).code).toBe(1)
    // Whether it was done before cannot be known, so it is not done
    expect(sample(["add", "--line", "a", "--request-id", id], { env }).code).toBe(3)
  })
})
