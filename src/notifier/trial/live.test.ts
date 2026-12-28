import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { runLive } from "../../../test/live/waking/live.ts"
import type { LiveTrial, Times } from "../../../test/live/waking/live.ts"
import { asyncRewake, codexQueue, codexResume, codexSandbox, hooks, longWait, socket, stopHook } from "../../../test/live/waking/trials.ts"
import { codexScript, openChat } from "../fixtures/application.ts"
import type { Chat, OpenChat, Options } from "../fixtures/application.ts"
import { trialAt } from "./folder.ts"

// The scripts of test/live/waking with a stand-in of the application and of the person, who does only what the script
// says. An application that does what is expected is GOOD, and one that does not is NOT GOOD. No minute is a minute here.

let root: string
let owner: string
let path: string
let chat: OpenChat | undefined
let isCounting = false
const trialRoot = () => join(root, "the trial")
const trial = () => trialAt(trialRoot())
const queue = () => join(root, "queue")

const script = (name: string, text: string) => {
  writeFileSync(join(root, "bin", name), text)
  chmodSync(join(root, "bin", name), 0o755)
}
const ofOwner = `{"hooks":\n\t{"Stop":[ {"hooks":[{"type":"command","command":"true"}]} ]}}`

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "mstack live ")))
  owner = join(root, "owner")
  mkdirSync(join(root, "bin"))
  mkdirSync(join(owner, ".codex"), { recursive: true })
  mkdirSync(join(owner, ".claude"))
  writeFileSync(join(owner, ".codex", "hooks.json"), ofOwner)
  script("codex", codexScript(queue()))
  path = `${join(root, "bin")}:${process.env["PATH"]}`
})
afterEach(() => {
  chat?.quit()
  chat = undefined
  rmSync(root, { recursive: true, force: true })
})

/** What has to come is waited for: it is only the point where it is certain that it will not. */
const long: Times = { minute: 100, limit: 20_000 }
/** For what must not come. The notifier sees a new chat within 5 seconds, so what comes before that is in it. */
const short: Times = { minute: 100, limit: 8_000 }
const arrivals = () => trial().lines().filter(({ what }) => what === "arrives").length
const until = async (isSo: () => boolean) => {
  while (!isSo()) await new Promise((done) => setTimeout(done, 50))
}

/** What a model does with the words that the script gives to the person. */
const obeys = async (words: string, { interrupted, run, startWait }: Chat): Promise<string | void> => {
  if (words.includes("la palabra de esta prueba")) return /The word of this trial is "(.*?)"/.exec(chat!.lines.map(({ text }) => text).join("\n"))?.[1] ?? "No sé"
  if (words.startsWith("Deja la espera")) startWait()
  const program = /^Corre ".*?" (\w+)/.exec(words)?.[1]
  if (program !== undefined) await run(program)
  if (!words.toLowerCase().includes("cuenta hasta")) return
  isCounting = true
  if (program === undefined) await interrupted()
  // The two that count: one is stopped, and to the other three things arrive meanwhile
  else {
    await until(() => arrivals() === 3)
    await run("progress")
  }
}

const go = async (its: LiveTrial, options: Partial<Options> = {}, times = long) => {
  let asked = ""
  isCounting = false
  const does = async (what: string) => {
    const words = /^ {2}«(.*)»$/m.exec(what)?.[1]
    if (/abre un chat nuevo|^Abre otro chat nuevo|^Abre una terminal/m.test(what)) {
      chat?.quit()
      chat = openChat({
        tool: its.tool,
        home: owner,
        folder: trial().controller(its.tool),
        env: { HOME: owner, PATH: path },
        mstack: `"${trial().mstack}"`,
        queue: queue(),
        obeys,
        ...options
      })
      await chat.open()
    } else if (what.includes("abre el mismo chat")) await chat!.open()
    if (words === "/compact") await chat!.compact()
    else if (words !== undefined) {
      const answered = chat!.write(words)
      if (/detén|detenlo/.test(what)) return
      await answered
    }
    // While it sleeps nothing of this process runs, as in a computer that sleeps
    if (what.includes("a dormir")) {
      while (arrivals() === 0) {
        await new Promise((done) => setTimeout(done, 1_000))
        if (existsSync(trialRoot())) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_700)
      }
    }
  }
  const result = await runLive(its, {
    homes: { claude: join(owner, ".claude"), codex: join(owner, ".codex") },
    home: owner,
    path,
    root: trialRoot(),
    times,
    person: {
      told: (what) => {
        asked = what
        void does(what)
      },
      did: async () => {
        if (asked.includes("del todo.")) chat!.close()
        else {
          await until(() => isCounting)
          chat!.interrupt()
        }
      }
    }
  })
  chat?.quit()
  // Nothing of it is left
  expect(existsSync(trialRoot())).toBe(false)
  expect(readFileSync(join(owner, ".codex", "hooks.json"), "utf8")).toBe(ofOwner)
  expect(readdirSync(join(owner, ".claude"))).toEqual([])
  return result
}
const isGood = async (...given: Parameters<typeof go>) => {
  const { isGood, lines } = await go(...given)
  expect(isGood, lines.join("\n")).toBe(true)
}
const isNotGood = async (says: string, its: LiveTrial, options: Partial<Options> = {}, times = short) => {
  const { isGood, lines } = await go(its, options, times)
  expect(lines.join("\n")).toContain(says)
  expect(isGood).toBe(false)
}

describe("the trials, with an application that does what is expected and one that does not", () => {
  it.each(["claude", "codex"] as const)("0. the hooks run in %s", async (tool) => {
    await isGood(hooks(tool, "desktop"))
    await isNotGood("ninguno", hooks(tool, "terminal"), { home: root }, { minute: 100, limit: 300 })
  }, 180_000)

  it("1 and 2. a chat of Claude is woken after a long time", async () => {
    // Its turn goes on for long after the wait started, and that is not activity of a chat that was left alone
    const answersLate = async (words: string, its: Chat) => {
      const says = await obeys(words, its)
      await until(() => trial().lines().some(({ args, what }) => what === "starts" && args === "wait"))
      await new Promise((done) => setTimeout(done, 5 * long.minute))
      return says
    }
    await isGood(longWait("desktop", false), { obeys: answersLate })
    await isNotGood("el chat no despertó", longWait("terminal", false), { sleepsThrough: true })
  }, 180_000)

  it("1 and 2. a chat of Claude is woken after the computer slept", () => isGood(longWait("desktop", true)), 180_000)

  it("3. the hook of the end asks once, and a chat that was stopped is woken", async () => {
    await isGood(stopHook("desktop"))
    await isNotGood("un chat detenido no despertó", stopHook("desktop"), { sleepsThrough: true })
  }, 180_000)

  it("4. what is written in the socket starts a turn", async () => {
    const at = join(root, "s")
    let wakes = true
    const server = createServer((from) => {
      let text = ""
      from.setEncoding("utf8").on("data", (part) => (text += part)).on("end", () => {
        from.end()
        const said = text.trim().split("\n").map((line) => JSON.parse(line) as { readonly token?: string; readonly message?: { readonly content: string } })
        if (wakes && said[0]!.token === "a test value") void chat!.write(said[1]!.message!.content)
      })
    }).listen(at)
    try {
      const env = { HOME: owner, PATH: path, CLAUDE_CODE_MESSAGING_SOCKET: at, CLAUDE_CODE_MESSAGING_TOKEN: "a test value" }
      const answers = { env }
      await isGood(socket("asks"), answers)
      wakes = false
      await isNotGood("no empezó un turno", socket("bypass"), answers)
      await isNotGood("no da a sus programas el socket", socket("asks"))
    } finally {
      server.close()
    }
  }, 180_000)

  it("5. a hook that waits for long wakes the chat", async () => {
    await isGood(asyncRewake(25, 0.1))
    await isNotGood("el chat no despertó", asyncRewake(25, 0.1), { sleepsThrough: true })
  }, 180_000)

  it.each(["idle", "busy", "interrupted", "closed", "asleep"] as const)("6. a line in the queue starts one turn: %s", (state) => isGood(codexQueue(state, "desktop")), 180_000)

  it("6. a line that starts no turn is not good", () => isNotGood("el chat no despertó", codexQueue("idle", "terminal"), { sleepsThrough: true }), 180_000)

  it("7. Codex refuses another program on an open chat", async () => {
    await isGood(codexResume("desktop"))
    script("codex", "#!/bin/sh\nsleep 60\n")
    await isNotGood("no lo rechazó", codexResume("desktop"))
    script("codex", "#!/bin/sh\necho ok\n")
    await isNotGood("no lo rechazó", codexResume("desktop"))
  }, 180_000)

  it.runIf(process.platform === "darwin")("8. mstack opens its stores in a sandbox only with the roots that it asks for", async () => {
    // As Codex does it: writing only in the folder of the chat and in `writable_roots`
    script("boxed", `#!/bin/sh
roots="(subpath \\"$PWD\\")"
[ -f .codex/config.toml ] && roots="$roots (subpath \\"${trialRoot()}\\")"
exec /usr/bin/sandbox-exec -p "(version 1)(allow default)(deny file-write*)(allow file-write* (literal \\"/dev/null\\") $roots)" "${trial().mstack}" "$@"
`)
    await isGood(codexSandbox("desktop"), { mstack: "boxed" })
    await isNotGood("sin ellas terminó con 0", codexSandbox("desktop"))
  }, 180_000)
})

describe("the script of a trial", () => {
  const file = fileURLToPath(new URL("../../../test/live/waking/0-hooks.ts", import.meta.url))
  const run = (...args: ReadonlyArray<string>) => {
    const child = spawn(process.execPath, [file, "--tool", "codex", ...args], { env: { HOME: owner, PATH: path }, stdio: ["pipe", "pipe", "pipe"] })
    let out = ""
    const listeners: Array<() => void> = []
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (part: string) => {
        out += part
        for (const one of listeners) one()
      })
    }
    return {
      child,
      says: (text: string) => new Promise<void>((done) => listeners.push(() => (out.includes(text) ? done() : undefined))),
      ended: new Promise<{ readonly code: number | null; readonly out: string }>((done) => child.on("close", (code) => done({ code, out })))
    }
  }
  const at = () => join(owner, "mstack-trial")

  it("shows what it would write, and writes nothing without --yes", async () => {
    const { code, out } = await run().ended
    expect(code).toBe(2)
    expect(out).toContain(join(owner, ".codex", "hooks.json"))
    expect(out).toContain("No se hizo nada")
    expect(existsSync(at())).toBe(false)
    expect(readFileSync(join(owner, ".codex", "hooks.json"), "utf8")).toBe(ofOwner)
  })

  it("brings everything back when it is stopped, and after a kill -9 with --undo", async () => {
    const first = run("--yes")
    await first.says("¿Cuál es la palabra")
    expect(readFileSync(join(owner, ".codex", "hooks.json"), "utf8")).toContain("hook stop --tool codex")
    first.child.kill("SIGINT")
    const { code, out } = await first.ended
    expect(code).toBe(1)
    expect(out).toContain("NOT GOOD")
    expect(existsSync(at())).toBe(false)
    expect(readFileSync(join(owner, ".codex", "hooks.json"), "utf8")).toBe(ofOwner)

    const second = run("--yes")
    await second.says("¿Cuál es la palabra")
    second.child.kill("SIGKILL")
    await second.ended
    expect((await run("--yes").ended).out).toContain("--undo")
    expect((await run("--undo").ended).code).toBe(0)
    expect(existsSync(at())).toBe(false)
    expect(readFileSync(join(owner, ".codex", "hooks.json"), "utf8")).toBe(ofOwner)
  })

  it("does not delete a folder that is not of a trial", async () => {
    mkdirSync(at())
    writeFileSync(join(at(), "word"), "mine")
    expect((await run("--undo").ended).out).toContain("no es de una prueba")
    expect(existsSync(join(at(), "word"))).toBe(true)
  })
})
