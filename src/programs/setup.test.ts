import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Stream } from "effect"
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { defaultMstackYaml, defaultProject } from "../../test/support/world.ts"
import { program } from "../core/program/contract.ts"
import { setup as contract } from "../core/program/contracts/setup.ts"
import { command } from "../core/program/shell.ts"
import setup from "./setup.ts"
import { everything, makeComputer, of } from "./setup/fixtures/computer.ts"
import type { Computer } from "./setup/fixtures/computer.ts"
import { layerSystem } from "../platform/layer.ts"
import { Place } from "../core/program/place.ts"
import { printYaml } from "../core/schema/codec.ts"
import { Files, Git, Locks } from "../core/services/platform.ts"
import { ownerText } from "../owner-text/index.ts"
import { gitServes, nodeServes, retiredRows } from "./setup/look.ts"
import { undoLeftStop } from "./setup/services.ts"
import { pauseOfRetire } from "../dsh/supervisor/wanted.ts"
import type { Row } from "./setup/look.ts"

const code = (rows: ReadonlyArray<Row>) => (rows.some((row) => setup.handlers.only.code!(row) === 1) ? 1 : 0)
const states = (rows: ReadonlyArray<Row>) => Object.fromEntries(rows.map(({ state, what }) => [what, state]))
const failure = <A, E>(work: Effect.Effect<A, E>) => Effect.flip(work) as Effect.Effect<{ readonly _tag: string; readonly rule?: string; readonly message: string }, A>

const agentsOf = ({ home }: Computer) => join(home, "Library", "LaunchAgents")
const plist = (computer: Computer, name: string) => join(agentsOf(computer), `com.mstack.${name}.plist`)

/** The copy that npx runs and puts first on PATH, separate from the one npm installs. */
const throughNpx = (computer: Computer, bin = computer.bin) => {
  const version = "2.1.0"
  const modules = join(computer.root, "_npx", "x", "node_modules")
  const releaseRoot = join(modules, "mstack")
  cpSync(computer.releaseOf(version).root, releaseRoot, { recursive: true })
  mkdirSync(join(modules, ".bin"))
  symlinkSync(join(releaseRoot, "dist", "mstack.mjs"), join(modules, ".bin", "mstack"))
  return { version, releaseRoot, path: `${modules}/.bin:${bin}` }
}

/** The projects that launchd ended before their turns had. The notifier has none. */
const cutIn = ({ mac }: Computer) => mac.cut.filter((label) => label !== "com.mstack.notifier")

/** The settings of an owner who uses both applications, with hooks of their own. */
const ownerFiles = {
  ".claude/settings.json": "{ \"model\": \"x\",\n  \"hooks\": {\"Stop\": [ {\"hooks\": [{\"type\":\"command\",\"command\":\"say done\"}]} ]} }",
  ".claude/skills/mine/SKILL.md": "# Mine\n",
  ".codex/config.toml": "model = \"y\"\n",
  ".codex/hooks.json": "{\n\t\"hooks\": { \"Stop\": [ {\"hooks\": [ {\"type\": \"command\", \"command\": \"say done\"} ]} ] },\n\t\"mine\": [1,2]\n}",
  ".zshrc": "export A=1\n"
}
const withOwner = (options?: Parameters<typeof makeComputer>[0]) =>
  Effect.tap(makeComputer(options), (computer) =>
    Effect.sync(() => {
      for (const [path, text] of Object.entries(ownerFiles)) computer.put(path, text, 0o640)
      mkdirSync(agentsOf(computer), { recursive: true })
      writeFileSync(join(agentsOf(computer), "com.other.plist"), "<plist/>")
    }))
const without = (files: Readonly<Record<string, string>>, ...some: ReadonlyArray<string>) =>
  Object.fromEntries(Object.entries(files).filter(([path]) => !some.some((one) => path.startsWith(one))))

describe("mstack setup", () => {
  it.effect("notes unknown settings keys without exposing their values", () =>
    Effect.gen(function*() {
      const file = printYaml({ ...defaultMstackYaml, settings: {
        duties: { attempts: 2, rounds: "private" }, future: { private: true }, ["sk-" + "x".repeat(32)]: "private"
      } })
      const git = Layer.mock(Git)({ readFile: (_, ref) => Effect.succeed(ref === "HEAD" ? file : undefined) })
      const rows = yield* retiredRows({ name: "facturas", path: "/facturas", host: null, controller: undefined })
        .pipe(Effect.provide(Layer.merge(git, ownerText("es"))))
      expect(code(rows)).toBe(0)
      expect(rows).toHaveLength(2)
      for (const name of ["settings.future", "settings.duties.rounds"]) {
        expect(rows).toContainEqual(expect.objectContaining({ says: expect.stringContaining(name), state: "note", needed: false }))
      }
      expect(JSON.stringify(rows)).not.toMatch(/private|sk-xxx/)
    }))

  it.effect("notes each retired 2.0.3 setting without asking for a fix or changing the exit code", () =>
    Effect.gen(function*() {
      const writer = { ...defaultProject.roles.writer, after_two_failures: { model: "three" } }
      const roles = { ...defaultProject.roles, writer, "writer/web": writer }
      const files = new Map([
        ["HEAD:mstack.yaml", printYaml({ ...defaultMstackYaml, checks: { full: "npm test", timeout_minutes: 20, slots: 1 } })],
        ["refs/heads/mstack/records:project.yaml", printYaml({ ...defaultProject, roles, limits: { open_changes: "none", review_rounds: 5 } })]
      ])
      const git = Layer.mock(Git)({ readFile: (_, ref, file) => Effect.succeed(files.get(`${ref}:${file}`)) })
      const look = retiredRows({ name: "facturas", path: "/facturas", host: null, controller: undefined }).pipe(Effect.provide(Layer.merge(git, ownerText("es"))))
      const rows = yield* look
      expect(code(rows)).toBe(0)
      expect(rows.map(({ says }) => says)).toEqual([
        expect.stringMatching(/checks\.slots.*mstack\.yaml/),
        expect.stringMatching(/limits\.review_rounds.*project\.yaml/),
        expect.stringMatching(/roles\.writer\.after_two_failures.*project\.yaml/),
        expect.stringMatching(/roles\.writer\/web\.after_two_failures.*project\.yaml/)
      ])
      for (const row of rows) {
        expect(row).toMatchObject({ state: "note", needed: false })
        expect(row).not.toHaveProperty("fix")
      }
      files.set("HEAD:mstack.yaml", printYaml(defaultMstackYaml) + "# slots: 1")
      files.set("refs/heads/mstack/records:project.yaml", printYaml(defaultProject))
      expect(yield* look).toEqual([])
      files.set("refs/heads/mstack/records:project.yaml", "roles: { writer: { after_two_failures: null } }")
      expect(yield* look).toMatchObject([{ says: expect.stringContaining("roles.writer.after_two_failures") }])
    }))

  it.live("says what is missing and what it would write, and changes nothing", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner()
      const before = everything(computer.root)
      const rows = yield* computer.run()
      expect(without(everything(computer.root), "npm.log")).toEqual(before)
      expect(computer.mac.asked.filter((one) => one.includes("launchctl"))).toEqual([])
      expect(computer.isolation.homes).toEqual(["made up"])
      expect(code(rows)).toBe(1)
      expect(states(rows)).toMatchObject({
        Node: "there",
        git: "there",
        "el comando mstack": "there",
        "el aislamiento": "there",
        "las carpetas de las claves": "missing",
        "las versiones de las herramientas": "missing",
        "el servicio de avisos": "missing",
        "el servicio de facturas": "missing",
        "los hooks de Claude Code": "missing",
        "los hooks de Codex": "missing"
      })
      const [service] = of(rows, "el servicio de facturas")
      expect(service!.says).toContain(plist(computer, "facturas"))
      expect(service!.says).toContain("<string>supervise</string>")
      expect(of(rows, "Codex")[0]!.says).toContain("mstack hook start --tool codex")
      for (const { fix, state } of rows) expect(state !== "missing" || fix !== undefined).toBe(true)
    }))

  it.live("--install through npx refuses before writing either service", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      const error = yield* failure(computer.run({ install: true }, throughNpx(computer)))
      expect(error).toMatchObject({ _tag: "Misused", message: expect.stringMatching(/npm install -g.*mstack setup --install/) })
      expect(existsSync(agentsOf(computer))).toBe(false)
      expect(computer.mac.loaded.size).toBe(0)
    }))

  it.live("--install leaves all of it there, and called again it touches nothing", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner()
      mkdirSync(join(computer.mstackHome, "keys"), { mode: 0o755 })
      const rows = yield* computer.run({ install: true })
      expect(code(rows)).toBe(0)
      expect(computer.isolation.homes).toEqual(["own"])
      // Shown before it is written
      expect(computer.said).toHaveLength(1)
      for (const one of [plist(computer, "facturas"), ".codex/hooks.json", "skills/mstack/hooks/hooks.json", "<key>KeepAlive</key>"]) expect(computer.said[0]!.text).toContain(one)
      expect(computer.said[0]!.asked).toBe(computer.mac.asked.findIndex((one) => one.includes("launchctl")))
      for (const name of ["keys", "credentials"]) expect(statSync(join(computer.mstackHome, name)).mode & 0o777).toBe(0o700)
      expect(JSON.parse(computer.read(".mstack/tools.json"))).toMatchObject({ git: "git version 2.50.1", node: "v26.13.1", npm: "12.0.0" })
      expect([...computer.mac.loaded.keys()].sort()).toEqual(["com.mstack.facturas", "com.mstack.notifier"])
      expect(readFileSync(plist(computer, "facturas"), "utf8")).toContain(`<string>${computer.known[0]!.path}</string>`)
      expect(computer.read(".claude/settings.json")).toBe(ownerFiles[".claude/settings.json"])
      expect(computer.read(".claude/skills/mstack/hooks/hooks.json")).toContain("--tool claude")
      expect(statSync(join(computer.home, ".codex/hooks.json")).mode & 0o777).toBe(0o640)

      const after = yield* computer.run()
      expect(code(after)).toBe(0)
      expect(after.filter(({ state }) => state === "missing")).toEqual([])

      const files = everything(computer.home)
      const asked = computer.mac.asked.length
      const again = yield* computer.run({ install: true })
      expect(again.filter(({ state }) => state === "written")).toEqual([])
      expect(everything(computer.home)).toEqual(files)
      expect(computer.mac.asked.slice(asked).filter((one) => one.includes("launchctl"))).toEqual([])
    }))

  it.live("--remove gives back every byte of the owner", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner()
      const before = everything(computer.home)
      yield* computer.run({ install: true })
      yield* computer.run({ upgrade: true })
      const rows = yield* computer.run({ remove: true })
      expect(rows.filter(({ state }) => state === "removed")).toHaveLength(5)
      expect(cutIn(computer)).toEqual([])
      expect([...computer.mac.loaded]).toEqual([])
      // What the services wrote, and the copies of an upgrade, are not what --install wrote
      expect(without(everything(computer.home), ".mstack/machine.db", ".mstack/logs", ".mstack/upgrades")).toEqual(before)
      expect(computer.wanted(0)).toBe("run")
      const again = yield* computer.run({ remove: true })
      expect(again.filter(({ state }) => state === "removed")).toEqual([])
    }))

  it.live("--remove keeps what the owner changed after the install, and a key", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner()
      yield* computer.run({ install: true })
      const text = computer.read(".codex/hooks.json")
      computer.put(".codex/hooks.json", text.replace("[1,2]", "[1,2,3]"))
      computer.put(".claude/skills/mstack/notes.md", "mine")
      computer.put(".mstack/keys/main", "a made-up key")
      yield* computer.run({ remove: true })
      expect(JSON.parse(computer.read(".codex/hooks.json"))).toEqual({ ...JSON.parse(ownerFiles[".codex/hooks.json"]) as object, mine: [1, 2, 3] })
      expect(computer.read(".claude/skills/mstack/notes.md")).toBe("mine")
      expect(existsSync(join(computer.home, ".claude/skills/mstack/hooks"))).toBe(false)
      expect(computer.read(".mstack/keys/main")).toBe("a made-up key")
      expect(existsSync(join(computer.mstackHome, "credentials"))).toBe(false)
    }))

  it.live("--remove takes out the files and folders that were not there", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      for (const name of [".claude", ".codex"]) mkdirSync(join(computer.home, name))
      const before = everything(computer.home)
      yield* computer.run({ install: true })
      expect(existsSync(agentsOf(computer))).toBe(true)
      expect(existsSync(join(computer.home, ".codex/hooks.json"))).toBe(true)
      yield* computer.run({ remove: true })
      expect(without(everything(computer.home), ".mstack/machine.db")).toEqual(before)
    }))

  it.live("--remove takes out a service whose file somebody deleted, and the rest with it", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner()
      yield* computer.run({ install: true })
      for (const name of ["facturas", "notifier"]) rmSync(plist(computer, name))
      const rows = yield* computer.run({ remove: true })
      expect(states(rows)).toMatchObject({ "el servicio de facturas": "removed", "el servicio de avisos": "removed" })
      expect([...computer.mac.loaded]).toEqual([])
      expect(cutIn(computer)).toEqual([])
      expect(existsSync(join(computer.mstackHome, "setup.json"))).toBe(false)
    }))

  it.live("--remove in a project leaves what the others use", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner({ projects: ["facturas", "notifier"] })
      yield* computer.run({ install: true })
      yield* computer.run({ install: true }, { folder: computer.known[1]!.path })
      expect([...computer.mac.loaded.keys()].sort()).toEqual(["com.mstack.facturas", "com.mstack.notifier", "com.mstack.notifier.project"])
      const rows = yield* computer.run({ remove: true })
      expect([...computer.mac.loaded.keys()].sort()).toEqual(["com.mstack.notifier", "com.mstack.notifier.project"])
      expect(existsSync(join(computer.home, ".claude/skills/mstack"))).toBe(true)
      expect(of(rows, "lo que anotó")[0]!.says).toContain("notifier.project")
      yield* computer.run({ remove: true }, { folder: computer.home })
      expect([...computer.mac.loaded]).toEqual([])
      expect(existsSync(join(computer.home, ".claude/skills/mstack"))).toBe(false)
    }))

  it.live("--install starts a project that was stopped, and leaves a pause", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      const { path } = computer.known[0]!
      const wanted = join(path, ".mstack", "host", "wanted")
      mkdirSync(join(path, ".mstack", "host"))
      writeFileSync(wanted, "stop\n")
      yield* computer.run({ install: true })
      expect(readFileSync(wanted, "utf8")).toBe("run\n")
      writeFileSync(wanted, "stop\n")
      expect(of(yield* computer.run(), "facturas")[0]).toMatchObject({ state: "note", says: expect.stringContaining("detuvo") })
      writeFileSync(wanted, "pause\n")
      expect(of(yield* computer.run({ install: true }), "facturas")[0]!.state).toBe("written")
      expect(readFileSync(wanted, "utf8")).toBe("pause\n")
    }))

  it.live("says when a service was installed and its dsh gave no sign of life", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer({ broken: ["2.0.0"] })
      const rows = yield* computer.run({ install: true })
      expect(code(rows)).toBe(1)
      expect(of(rows, "facturas")[0]).toMatchObject({ state: "missing", fix: expect.stringContaining("facturas.log") })
    }))

  it.live("does not touch hooks that it does not understand, nor a folder that is not its own", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      computer.put(".codex/hooks.json", "{ half")
      computer.put(".claude/skills/mstack/SKILL.md", "of somebody else")
      const rows = yield* computer.run({ install: true })
      expect(of(rows, "hooks").map(({ state }) => state)).toEqual(["missing", "missing"])
      // The work goes on without them
      expect(code(rows)).toBe(0)
      expect(computer.read(".codex/hooks.json")).toBe("{ half")
      expect(Object.keys(everything(join(computer.home, ".claude/skills/mstack")))).toEqual(["SKILL.md"])
      yield* computer.run({ remove: true })
      expect(computer.read(".claude/skills/mstack/SKILL.md")).toBe("of somebody else")
    }))

  it.live("follows a link of the owner to their hooks, and leaves the link", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      computer.put("dotfiles/hooks.json", "{}\n", 0o644)
      mkdirSync(join(computer.home, ".codex"))
      symlinkSync(join(computer.home, "dotfiles/hooks.json"), join(computer.home, ".codex/hooks.json"))
      const before = everything(computer.home)
      yield* computer.run({ install: true })
      expect(computer.read("dotfiles/hooks.json")).toContain("--tool codex")
      yield* computer.run({ remove: true })
      expect(everything(computer.home)["dotfiles/hooks.json"]).toBe(before["dotfiles/hooks.json"])
      expect(everything(computer.home)[".codex/hooks.json"]).toBe(before[".codex/hooks.json"])
    }))
})

describe("another shell", () => {
  it.live("with another PATH finds nothing missing and starts nothing again, and an upgrade takes no folder away", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner()
      yield* computer.run({ install: true }, { path: `${computer.bin}:/usr/lib` })
      const files = everything(computer.home)
      const asked = computer.mac.asked.length
      // This one has another git before
      const other = join(computer.root, "other")
      mkdirSync(other)
      writeFileSync(join(other, "git"), "#!/bin/sh\necho git version 2.99.0\n", { mode: 0o755 })
      const path = `${other}:${computer.bin}:/usr/libexec:/usr/sbin`
      const rows = yield* computer.run({}, { path })
      expect(rows.filter(({ state }) => state === "missing")).toEqual([])
      expect((yield* computer.run({ install: true }, { path })).filter(({ state }) => state === "written")).toEqual([])
      expect(everything(computer.home)).toEqual(files)
      expect(computer.mac.asked.slice(asked).filter((one) => one.includes("launchctl"))).toEqual([])

      yield* computer.run({ upgrade: true }, { path, version: "2.1.0" })
      const [, folders] = /<key>PATH<\/key>\s*<string>([^<]*)</.exec(readFileSync(plist(computer, "facturas"), "utf8"))!
      expect(folders).toBe(`${computer.bin}:/usr/lib:/usr/libexec:/usr/bin:/bin:/usr/sbin:/sbin`)
      expect(code(yield* computer.run({}, { version: "2.1.0" }))).toBe(0)
    }))

  it.live("with another Node changes the services only when theirs is not there", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      const node = join(computer.root, "one", "node")
      mkdirSync(join(node, ".."))
      cpSync(join(computer.bin, "node"), node)
      yield* computer.run({ install: true }, { node })
      expect(of(yield* computer.run(), "facturas")[0]!.state).toBe("there")
      rmSync(node)
      expect(of(yield* computer.run(), "facturas")[0]!.state).toBe("missing")
      yield* computer.run({ install: true })
      expect(readFileSync(plist(computer, "facturas"), "utf8")).toContain(`<string>${join(computer.bin, "node")}</string>`)
    }))
})

describe("two of them at once", () => {
  it.live("the second waits, and each project keeps its place in what was installed", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner({ projects: ["facturas", "agenda"] })
      const lock = join(computer.mstackHome, "setup.lock")
      // The one of an install that died
      writeFileSync(lock, "")
      yield* Effect.all(computer.known.map(({ path }) => computer.run({ install: true }, { folder: path })), { concurrency: "unbounded" })
      const { services } = JSON.parse(computer.read(".mstack/setup.json")) as { readonly services: ReadonlyArray<{ readonly name: string }> }
      expect(services.map(({ name }) => name).sort()).toEqual(["agenda", "facturas", "notifier"])
      expect(computer.said.filter(({ text }) => text.includes("Este espera"))).toHaveLength(1)
      expect(existsSync(lock)).toBe(false)
      // Who only looks waits for nobody
      yield* Effect.scoped(Effect.gen(function*() {
        yield* Effect.flatMap(Locks, (locks) => locks.tryHold(lock)).pipe(Effect.provide(layerSystem))
        expect(code(yield* computer.run())).toBe(0)
      }))
    }))
})

describe("mstack setup refuses", () => {
  const refuses = (rule: string, prepare: (computer: Computer) => void, options?: Parameters<typeof makeComputer>[0]) =>
    Effect.gen(function*() {
      const computer = yield* withOwner(options)
      yield* computer.run({ install: true }).pipe(Effect.ignore)
      prepare(computer)
      const hooks = everything(join(computer.home, ".codex"))
      const loaded = [...computer.mac.loaded]
      for (const flags of [{ install: true }, { upgrade: true }] as const) {
        expect(yield* failure(computer.run(flags))).toMatchObject({ _tag: "Refused", rule })
      }
      expect(everything(join(computer.home, ".codex"))).toEqual(hooks)
      expect([...computer.mac.loaded]).toEqual(loaded)
      // By itself it says it, and does not stop there
      const rows = yield* computer.run()
      expect(code(rows)).toBe(1)
      return rows
    })

  it.live("where a role would reach a key, or its sandbox does not start", () =>
    Effect.gen(function*() {
      const rows = yield* refuses("sandbox-does-not-hold", (computer) => {
        computer.isolation.tried = { open: ["a link"], broken: undefined, writer: true }
      })
      expect(of(rows, "aislamiento")[0]!.says).toContain("a link")
      yield* refuses("sandbox-does-not-hold", (computer) => {
        computer.isolation.tried = { open: [], broken: "no sandbox-exec", writer: true }
      })
    }))

  it.live("a folder of the network, and one that the cloud keeps", () =>
    refuses("network-folder", ({ mac }) => {
      mac.df = "Filesystem 512-blocks Used Available Capacity Mounted on\n//ana@nas/share 10 5 5 50% /Volumes/share\n"
      mac.mounts = "//ana@nas/share on /Volumes/share (smbfs)\n"
    }))

  it.live("another Node, before it writes anything", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner({ nodeVersion: "26.8.1" })
      const before = everything(computer.home)
      expect(yield* failure(computer.run({ install: true }))).toMatchObject({ _tag: "Refused", rule: "other-node" })
      expect(everything(computer.home)).toEqual(before)
      expect(of(yield* computer.run(), "Node")[0]).toMatchObject({ state: "missing", needed: true })
    }))

  it.live("keeps no row of its call, that would open the stores before it copies them", () =>
    Effect.gen(function*() {
      // As at a terminal: it does not wait for what the runner of the tests has for it
      const { isTTY } = process.stdin
      process.stdin.isTTY = true
      yield* Effect.addFinalizer(() => Effect.sync(() => void (process.stdin.isTTY = isTTY)))
      let asked = 0
      const its = program(contract, { only: { run: () => Stream.empty } }, Layer.empty)
      const calls = () => {
        asked++
        return Promise.reject(new Error("nobody asks for this"))
      }
      expect(yield* command(its, { args: ["--json"], caller: { _tag: "Owner", inputIsTerminal: true }, calls })).toBe(0)
      expect(asked).toBe(0)
    }))

  it.live("a chat that is not the one of the project, and a project that is not there", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      const caller = { _tag: "Chat", chats: [{ tool: "codex", id: "x" }] } as const
      for (const flags of [{ install: true }, { upgrade: true }, { remove: true }] as const) {
        expect(yield* failure(computer.run(flags, { caller }))).toMatchObject({ _tag: "Refused" })
      }
      expect((yield* computer.run({}, { caller })).length).toBeGreaterThan(5)
      expect(yield* failure(computer.run({}, { project: "facturaz" }))).toMatchObject({ _tag: "Misused" })
      expect(of(yield* computer.run({}, { folder: computer.home }), "el proyecto")[0]).toMatchObject({ state: "note" })
    }))

  it.live("to write without the yes of the owner: nobody at a terminal, and no words of theirs", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner()
      const before = everything(computer.home)
      const controller = { _tag: "Controller", tool: "codex", chat: "x" } as const
      for (const caller of [{ _tag: "Service" }, controller, { _tag: "Owner", inputIsTerminal: false }] as const) {
        for (const flags of [{ install: true }, { upgrade: true }, { remove: true }] as const) {
          expect(yield* failure(computer.run(flags, { caller }))).toMatchObject({ _tag: "Refused", rule: "not-yours" })
        }
        expect((yield* computer.run({}, { caller })).length).toBeGreaterThan(5)
      }
      expect(everything(computer.home)).toEqual(before)
      expect(yield* failure(computer.run({ install: true }, { caller: { _tag: "Service" }, given: { words: "sí" } }))).toMatchObject({ rule: "not-yours" })
      expect(code(yield* computer.run({ install: true }, { caller: controller, given: { words: "sí, instálalo" } }))).toBe(0)
    }))

  it("the versions that dsh and the merges do not take", () => {
    expect(["24.22.3", "24.30.0", "26.13.1", "26.14.0", "27.0.0"].filter((one) => !nodeServes(one))).toEqual([])
    expect(["22.99.0", "24.22.2", "25.0.0", "26.8.1", "26.13.0"].filter(nodeServes)).toEqual([])
    expect(["2.38", "2.50.1", "3.0"].filter((one) => !gitServes(one))).toEqual([])
    expect(["2.37.9", "1.99"].filter(gitServes)).toEqual([])
  })
})

describe("what setup says", () => {
  it.live("of the isolation only what was tried", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      const said = Effect.map(computer.run(), (rows) => of(rows, "aislamiento")[0]!.says)
      expect(yield* said).toContain("ni escribir fuera de su carpeta")
      computer.isolation.tried = { ...computer.isolation.tried, writer: false }
      expect(yield* said).toContain("La regla de un rol que escribe no se probó")
    }))

  it.live("of what is not as it was: tools, settings, git, the command and a project that it does not know", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      yield* computer.run({ install: true })
      writeFileSync(join(computer.bin, "npm"), "#!/bin/sh\necho 13.0.0\n")
      computer.put(".mstack/machine.yaml", "keep_awake: perhaps\n")
      writeFileSync(join(computer.bin, "git"), "#!/bin/sh\necho git version 2.30.0\n")
      rmSync(join(computer.bin, "mstack"))
      chmodSync(join(computer.mstackHome, "keys"), 0o750)
      const other = join(computer.root, "other")
      mkdirSync(join(other, ".mstack", "state"), { recursive: true })
      const rows = yield* computer.run({}, { folder: other })
      expect(of(rows, "herramientas")[0]!.says).toContain("git, npm")
      expect(of(rows, "machine.yaml")[0]!.state).toBe("missing")
      expect(rows.find(({ what }) => what === "git")).toMatchObject({ state: "missing", needed: true })
      expect(of(rows, "comando")[0]).toMatchObject({ state: "missing", fix: expect.stringContaining("npm install -g") })
      expect(of(rows, "claves")[0]!.says).toContain("keys")
      expect(of(rows, "el proyecto")[0]!.says).toContain("projects.yaml")
      computer.put(".mstack/machine.yaml", "format: \"2.0\"\nkeep_awake: false\n")
      expect(of(yield* computer.run(), "machine.yaml")[0]).toMatchObject({ state: "there", says: expect.stringContaining("se puede dormir") })
    }))

  it.live("of all the rest when launchd does not answer, and then installs nothing", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner()
      const before = everything(computer.home)
      computer.mac.silent = "Domain does not support specified action"
      const rows = yield* computer.run()
      expect(of(rows, "facturas")[0]).toMatchObject({ state: "missing", says: expect.stringContaining("Domain does not support") })
      expect(yield* failure(computer.run({ install: true }))).toMatchObject({ _tag: "Unavailable" })
      expect(everything(computer.home)).toEqual(before)
    }))

  it.live("of a project that works on a server", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer({ projects: [] })
      computer.put(".mstack/projects.yaml", "format: \"2.0\"\nprojects:\n  - {name: lejos, path: /srv/lejos, host: casa, controller: null}\n")
      const rows = yield* computer.run({ install: true }, { project: "lejos" })
      expect(of(rows, "el proyecto")[0]).toMatchObject({ state: "note", fix: expect.stringContaining("ssh -t casa mstack setup --install") })
      expect([...computer.mac.loaded.keys()]).toEqual(["com.mstack.notifier"])
    }))
})

describe("mstack setup --upgrade", () => {
  const versionIn = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true })
    const { user_version } = db.prepare("pragma user_version").get() as { readonly user_version: number }
    db.close()
    return user_version
  }
  const stateOf = (computer: Computer, at: number) => join(computer.known[at]!.path, ".mstack", "state", "state.db")

  it.live("brings all the projects to the release that comes, with a copy of their stores", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner({ projects: ["facturas", "agenda"] })
      yield* computer.run({ install: true })
      yield* computer.run({ install: true }, { folder: computer.known[1]!.path })
      const paused = join(computer.known[1]!.path, ".mstack", "host", "wanted")
      mkdirSync(join(paused, ".."), { recursive: true })
      writeFileSync(paused, "pause\n")
      const codex = computer.read(".codex/hooks.json")
      // Their turns end the third time that somebody looks
      computer.turns.left = 4

      // The release that comes says it to who installs only one
      expect(yield* failure(computer.run({ install: true }, { version: "2.1.0" }))).toMatchObject({ _tag: "Misused", message: expect.stringContaining("--upgrade") })

      const rows = yield* computer.run({ upgrade: true }, { version: "2.1.0", folder: computer.home })
      expect(code(rows)).toBe(0)
      expect(cutIn(computer)).toEqual([])
      expect(rows[0]!.says).toContain("de la 2.0.0 a la 2.1.0")
      expect(computer.linked()).toBe(computer.releaseOf("2.1.0").program)
      for (const name of ["facturas", "agenda", "notifier"]) {
        expect(readFileSync(plist(computer, name), "utf8")).toContain(computer.releaseOf("2.1.0").program)
      }
      expect(computer.wanted(0)).toBe("run")
      expect(computer.wanted(1)).toBe("pause")
      const copies = Object.keys(everything(join(computer.mstackHome, "upgrades"))).filter((one) => one.endsWith(".db")).map((one) => one.split("/").at(-1))
      expect(copies.sort()).toEqual(expect.arrayContaining(["agenda.db", "facturas.db"]))
      expect(computer.read(".codex/hooks.json")).toBe(codex)
      expect(code(yield* computer.run({}, { version: "2.1.0" }))).toBe(0)
    }))

  it.live("goes back with all when one does not start: the release, the services and the stores", () =>
    Effect.gen(function*() {
      const computer = yield* withOwner({ projects: ["facturas", "agenda"], broken: ["2.1.0"], changesStores: true })
      yield* computer.run({ install: true })
      yield* computer.run({ install: true }, { folder: computer.known[1]!.path })
      const version = versionIn(stateOf(computer, 0))
      const files = everything(computer.home)

      // With another Node, that has another git beside it: the checks had other tools for a moment
      const other = join(computer.root, "other")
      mkdirSync(other)
      cpSync(join(computer.bin, "node"), join(other, "node"))
      writeFileSync(join(other, "git"), "#!/bin/sh\necho git version 2.99.0\n", { mode: 0o755 })
      const error = yield* failure(computer.run({ upgrade: true }, { version: "2.1.0", node: join(other, "node") }))
      expect(error).toMatchObject({ _tag: "Unavailable", message: expect.stringMatching(/facturas.*it did not start.*All went back to 2\.0\.0, and works/) })
      expect(computer.linked()).toBe(computer.releaseOf("2.0.0").program)
      expect([0, 1].map((at) => versionIn(stateOf(computer, at)))).toEqual([version, version])
      const db = new DatabaseSync(stateOf(computer, 0), { readOnly: true })
      expect(db.prepare("select name from sqlite_schema where name = 'of_the_next_one'").all()).toEqual([])
      db.close()
      const ofUpgrade = [".mstack/upgrades", ".mstack/releases/mstack-2.1.0.tgz", ".mstack/machine.db"]
      const now = without(everything(computer.home), ...ofUpgrade)
      const was = without(files, ...ofUpgrade)
      const services = (text: string) => (JSON.parse(text.slice(4)) as { readonly services: ReadonlyArray<{ readonly name: string }> }).services.map(({ name }) => name).sort()
      expect(without(now, ".mstack/setup.json")).toEqual(without(was, ".mstack/setup.json"))
      expect(services(now[".mstack/setup.json"]!)).toEqual(services(was[".mstack/setup.json"]!))
      expect(code(yield* computer.run())).toBe(0)
    }))

  it.live("stops nothing without a way back, or with nothing installed", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      expect(yield* failure(computer.run({ upgrade: true }))).toMatchObject({ _tag: "Misused", message: expect.stringContaining("--install") })
      yield* computer.run({ install: true })
      // Its tarball is not there, and the owner had npm install the next one already
      rmSync(join(computer.mstackHome, "releases"), { recursive: true })
      rmSync(join(computer.bin, "mstack"))
      symlinkSync(computer.releaseOf("2.1.0").program, join(computer.bin, "mstack"))
      const asked = computer.mac.asked.length
      expect(yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))).toMatchObject({ _tag: "Unavailable", message: expect.stringContaining("no way back to 2.0.0") })
      expect(computer.mac.asked.slice(asked).filter((one) => one.includes("launchctl"))).toEqual([])
    }))

  it.live("goes on when npm had installed it before, and comes back to the one of before if it has to", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer({ broken: ["2.1.0"] })
      yield* computer.run({ install: true })
      rmSync(join(computer.bin, "mstack"))
      symlinkSync(computer.releaseOf("2.1.0").program, join(computer.bin, "mstack"))
      expect((yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))).message).toMatch(/facturas: it did not start .*All went back to 2\.0\.0, and works/)
      expect(computer.linked()).toBe(computer.releaseOf("2.0.0").program)
      expect(computer.npm().filter((one) => one.startsWith("install"))).toHaveLength(1)
    }))

  const installBoth = Effect.fnUntraced(function*(options?: Parameters<typeof makeComputer>[0]) {
    const computer = yield* withOwner({ projects: ["facturas", "agenda"], ...options })
    for (const { path } of computer.known) yield* computer.run({ install: true }, { folder: path })
    return computer
  })
  const allLoaded = ["com.mstack.agenda", "com.mstack.facturas", "com.mstack.notifier"]
  const loadedIn = ({ mac }: Computer) => [...mac.loaded.keys()].sort()
  const receiptOf = (computer: Computer) => JSON.parse(computer.read(".mstack/setup.json")) as Record<string, unknown>

  it.live("through npx installs the new release and runs both services from the prefix", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      yield* computer.run({ install: true })
      const next = throughNpx(computer)
      expect(code(yield* computer.run({ upgrade: true }, next))).toBe(0)
      expect(computer.npm().filter((one) => one.startsWith("install --global "))).toHaveLength(1)
      expect(computer.linked()).toBe(computer.releaseOf(next.version).program)
      for (const name of ["facturas", "notifier"]) {
        const service = readFileSync(plist(computer, name), "utf8")
        expect(service).toContain(`<string>${computer.linked()}</string>`)
        expect(service).not.toContain("_npx")
      }
    }))

  it.live("through npx goes back when npm succeeds but the shell still finds the old release", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      yield* computer.run({ install: true })
      const before = everything(agentsOf(computer))
      const other = join(computer.root, "other")
      mkdirSync(other)
      symlinkSync(computer.linked(), join(other, "mstack"))
      const next = throughNpx(computer, `${other}:${computer.bin}`)
      const error = yield* failure(computer.run({ upgrade: true }, next))
      expect(error).toMatchObject({ _tag: "Unavailable", message: expect.stringMatching(/PATH is 2\.0\.0.*All went back to 2\.0\.0, and works/) })
      expect(computer.npm().filter((one) => one.startsWith("install --global "))).toHaveLength(1)
      expect(receiptOf(computer)).toMatchObject({ release: "2.0.0", stopping: [], upgrade: null })
      expect(everything(agentsOf(computer))).toEqual(before)
    }))

  it.live("when only npm and npx supply mstack, explains how to fix PATH and never falls back to the cache", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer()
      yield* computer.run({ install: true })
      const local = join(computer.root, "node_modules", ".bin")
      mkdirSync(local, { recursive: true })
      symlinkSync(computer.releaseOf("2.1.0").program, join(local, "mstack"))
      symlinkSync(join(computer.bin, "npm"), join(local, "npm"))
      const next = throughNpx(computer, local)
      const error = yield* failure(computer.run({ upgrade: true }, next))
      expect(error).toMatchObject({ _tag: "Unavailable", message: expect.stringMatching(/npm (config get )?prefix.*PATH/) })
      for (const name of ["facturas", "notifier"]) expect(readFileSync(plist(computer, name), "utf8")).not.toContain("_npx")
    }))

  it.live("when npm cannot install, starts all again as they were, and asks npm for nothing more", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth()
      mkdirSync(join(computer.wantedFile(1), ".."), { recursive: true })
      writeFileSync(computer.wantedFile(1), "pause\n")
      const installs = everything(agentsOf(computer))
      computer.onInstall("echo npm error network ENOTFOUND >&2; exit 1")
      expect((yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))).message).toMatch(/ENOTFOUND.*All went back to 2\.0\.0, and works/)
      expect(computer.npm().filter((one) => one.startsWith("install"))).toHaveLength(1)
      expect(loadedIn(computer)).toEqual(allLoaded)
      expect([0, 1].map(computer.wanted)).toEqual(["run", "pause"])
      expect(everything(agentsOf(computer))).toEqual(installs)
      expect(cutIn(computer)).toEqual([])
      expect(code(yield* computer.run())).toBe(0)
    }))

  it.live("when going back fails too, the projects run with the release that there is, and the next try ends it", () =>
    Effect.gen(function*() {
      const broken = ["2.1.0"]
      const computer = yield* installBoth({ broken, changesStores: true })
      const version = versionIn(stateOf(computer, 0))
      // It installs the first one, and not the one of before
      computer.onInstall(`if [ -f '${computer.root}/once' ]; then echo no network >&2; exit 1; fi; touch '${computer.root}/once'`)
      const { message } = yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))
      expect(message).toMatch(/Going back to 2\.0\.0 failed too: .*no network.*run with 2\.1\.0, and facturas, agenda gave no sign of life/)
      expect(message).toContain(join(computer.mstackHome, "releases", "mstack-2.0.0.tgz"))
      expect(loadedIn(computer)).toEqual(allLoaded)
      expect([0, 1].map(computer.wanted)).toEqual(["run", "run"])
      expect([0, 1].map((at) => versionIn(stateOf(computer, at)))).toEqual([version, version])

      broken.pop()
      computer.onInstall("exit 0")
      expect((yield* computer.run({ upgrade: true }, { version: "2.1.0" }))[0]!.says).toContain("de la 2.0.0 a la 2.1.0")
      expect(receiptOf(computer)).toMatchObject({ release: "2.1.0", stopping: [], upgrade: null })
    }))

  /** Runs it whole, and leaves the disk as it was when `isThen` said so: what a killed one leaves. */
  const killedWhen = Effect.fnUntraced(function*(computer: Computer, isThen: (plist: string) => boolean, version = "2.1.0") {
    const start = computer.mac.onStart
    computer.mac.onStart = (plist) => {
      if (!computer.disk.isKept() && isThen(plist)) computer.disk.keep()
      start(plist)
    }
    yield* Effect.exit(computer.run({ upgrade: true }, { version }))
    computer.mac.onStart = start
    expect(computer.disk.isKept()).toBe(true)
    computer.disk.giveBack()
    rmSync(join(computer.bin, "mstack"))
    symlinkSync(computer.releaseOf(version).program, join(computer.bin, "mstack"))
  })
  const change = (path: string, text: string) => {
    const db = new DatabaseSync(path)
    db.exec(text)
    db.close()
  }
  const tablesIn = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true })
    const names = db.prepare("select name from sqlite_schema where type = 'table'").all().map(({ name }) => name)
    db.close()
    return names
  }
  /** All the copies that there are of any store. */
  const copiesIn = (computer: Computer) =>
    Object.keys(everything(join(computer.mstackHome, "upgrades"))).filter((one) => one.endsWith(".db")).map((one) => join(computer.mstackHome, "upgrades", one))

  it.live("killed while npm installs, it leaves nobody stopped, and what comes after knows that it was cut", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth()
      const receipt = join(computer.root, "setup.json")
      computer.onInstall(`cat '${computer.wantedFile(0)}' '${computer.wantedFile(1)}' > '${computer.root}/wanted'; cp '${computer.mstackHome}/setup.json' '${receipt}'`)
      yield* computer.run({ upgrade: true }, { version: "2.1.0" })
      expect(readFileSync(join(computer.root, "wanted"), "utf8")).toBe("run\nrun\n")
      const { release, upgrade } = JSON.parse(readFileSync(receipt, "utf8"))
      expect({ release, upgrade }).toMatchObject({ release: "2.0.0", upgrade: { to: "2.1.0", runs: "2.0.0" } })
      expect(upgrade.copies.map(({ store }: { readonly store: string }) => store)).toEqual(expect.arrayContaining([0, 1].map((at) => stateOf(computer, at))))
    }))

  it.live("killed when npm had brought back the release of before, that one is still the one to go back to", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth({ broken: ["2.1.0"], changesStores: true })
      // The second time that npm installs is the way back
      const [home, ...projects] = [computer.mstackHome, ...computer.known.map(({ path }) => join(path, ".mstack"))]
      const disk = join(computer.root, "disk")
      computer.onInstall(
        `if [ -f '${computer.root}/once' ]; then mkdir -p '${disk}'; ${[home!, ...projects].map((folder, at) => `cp -R '${folder}' '${disk}/${at}'`).join("; ")}; fi; touch '${computer.root}/once'`
      )
      yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))
      computer.disk.giveBack()
      computer.onInstall("exit 0")
      const version = versionIn(stateOf(computer, 0))
      expect(version).not.toBe(99)
      // It worked with the one of before, and then the owner had npm install the one that does not start
      change(stateOf(computer, 0), "create table work_of_a_day (a integer); insert or replace into service (name, pid, pid_started_at, seen_at) values ('dsh', 1, 'now', '2099-01-01T00:00:00.000Z')")
      rmSync(join(computer.bin, "mstack"))
      symlinkSync(computer.releaseOf("2.1.0").program, join(computer.bin, "mstack"))

      const { message } = yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))
      expect(message).toContain("All went back to 2.0.0")
      expect(message).not.toContain("had worked with")
      expect(receiptOf(computer)).toMatchObject({ release: "2.0.0", upgrade: null })
      expect(versionIn(stateOf(computer, 0))).toBe(version)
      expect(tablesIn(stateOf(computer, 0))).toContain("work_of_a_day")
    }))

  it.live("killed when the stores had changed and nobody worked yet, plain setup says it, and the way back is the copy of before", () =>
    Effect.gen(function*() {
      const broken = ["2.1.0"]
      const computer = yield* installBoth({ broken, changesStores: true })
      const version = versionIn(stateOf(computer, 0))
      yield* killedWhen(computer, () => true)
      expect([0, 1].map((at) => versionIn(stateOf(computer, at)))).toEqual([99, 99])

      const rows = yield* computer.run({}, { version: "2.1.0", folder: computer.home })
      expect(of(rows, "la versión")[0]).toMatchObject({ state: "missing", needed: true, says: expect.stringMatching(/de la 2\.0\.0 a la 2\.1\.0 se cortó/), fix: expect.stringContaining("--upgrade") })
      expect(code(rows)).toBe(1)
      for (const one of ["2.0.0", "2.1.0"]) {
        expect(yield* failure(computer.run({ install: true }, { version: one }))).toMatchObject({ _tag: "Misused", message: expect.stringContaining("--upgrade") })
      }

      expect((yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))).message).toMatch(/All went back to 2\.0\.0, and works.*state\.db is again as it was at 20/)
      expect([0, 1].map((at) => versionIn(stateOf(computer, at)))).toEqual([version, version])
      expect(code(yield* computer.run())).toBe(0)

      // With the release of before it is what puts all back, and no failure
      computer.disk.giveBack()
      const back = yield* computer.run({ upgrade: true })
      expect(code(back)).toBe(0)
      expect(of(back, "las copias").filter(({ state }) => state === "note")).toHaveLength(2)
      expect([0, 1].map((at) => versionIn(stateOf(computer, at)))).toEqual([version, version])
      expect(computer.linked()).toBe(computer.releaseOf("2.0.0").program)
      expect(code(yield* computer.run())).toBe(0)
    }))

  it.live("killed while it waits for a sign of life, and the projects worked after it: that release is the one to go back to, with its data", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth({ broken: ["2.2.0"], changesStores: true })
      const started: Array<string> = []
      // The notifier is the last one, and by then the others gave their sign
      yield* killedWhen(computer, (path) => started.push(path) === 3)
      change(stateOf(computer, 0), "create table work_of_two_weeks (a integer)")
      // The owner had npm install the next one, as always
      rmSync(join(computer.bin, "mstack"))
      symlinkSync(computer.releaseOf("2.2.0").program, join(computer.bin, "mstack"))

      const { message } = yield* failure(computer.run({ upgrade: true }, { version: "2.2.0" }))
      expect(message).toMatch(/All went back to 2\.1\.0, and works.*had worked with 2\.1\.0 after an upgrade that was cut/)
      expect(computer.linked()).toBe(computer.releaseOf("2.1.0").program)
      expect([0, 1].map((at) => versionIn(stateOf(computer, at)))).toEqual([99, 99])
      expect(tablesIn(stateOf(computer, 0))).toContain("work_of_two_weeks")
      expect(receiptOf(computer)).toMatchObject({ release: "2.1.0", upgrade: null })
      expect(code(yield* computer.run({}, { version: "2.1.0" }))).toBe(0)

      // Called again with the release that was cut, it ends that one
      computer.disk.giveBack()
      change(stateOf(computer, 0), "create table work_of_two_weeks (a integer)")
      expect(code(yield* computer.run({}, { version: "2.1.0" }))).toBe(1)
      const rows = yield* computer.run({ upgrade: true }, { version: "2.1.0" })
      expect(of(rows, "la versión")[0]!.says).toContain("Se instaló de nuevo la 2.1.0")
      expect(rows.find(({ state, what }) => what === "la versión" && state === "note")!.says).toContain("facturas, agenda ya trabajaba con la 2.1.0")
      expect(tablesIn(stateOf(computer, 0))).toContain("work_of_two_weeks")
      expect(receiptOf(computer)).toMatchObject({ release: "2.1.0", upgrade: null })
    }))

  it.live("one that was used after a way back that failed is copied before it is replaced, and it says where", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth({ broken: ["2.1.0"], changesStores: true })
      const version = versionIn(stateOf(computer, 1))
      computer.onInstall(`if [ -f '${computer.root}/once' ]; then echo no network >&2; exit 1; fi; touch '${computer.root}/once'`)
      expect((yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))).message).toContain("The services run with 2.1.0")
      expect(of(yield* computer.run({}, { version: "2.1.0" }), "la versión")[0]!.state).toBe("missing")
      // Somebody wrote in it with the programs of 2.1.0, whose dsh never gave a sign of life
      change(stateOf(computer, 1), "create table work_of_a_day (a integer); pragma user_version = 99")

      computer.onInstall("exit 0")
      const { message } = yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))
      expect(message).toContain("All went back to 2.0.0, and works")
      expect(versionIn(stateOf(computer, 1))).toBe(version)
      const withWork = copiesIn(computer).filter((one) => tablesIn(one).includes("work_of_a_day"))
      // The one of before anything changed, and the one that was replaced
      expect(withWork).toHaveLength(2)
      expect(withWork.filter((one) => message.includes(`all that was written since, is ${one}`))).toHaveLength(1)
    }))

  it.live("what the release of before replaced is named, also when that one does not start either", () =>
    Effect.gen(function*() {
      const broken = ["2.1.0"]
      const computer = yield* installBoth({ broken, changesStores: true })
      yield* killedWhen(computer, () => true)
      change(stateOf(computer, 0), "create table work_a (a integer)")
      broken.push("2.0.0")
      const { message } = yield* failure(computer.run({ upgrade: true }))
      expect(message).toMatch(/All went back to 2\.0\.0, and .* gave no sign of life there either/)
      expect(tablesIn(stateOf(computer, 0))).not.toContain("work_a")
      const withWork = copiesIn(computer).filter((one) => tablesIn(one).includes("work_a"))
      expect(withWork.filter((one) => message.includes(`all that was written since, is ${one}`))).toHaveLength(1)
    }))

  it.live("what the release that came wrote before it failed is kept too", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth({ broken: ["2.1.0"], changesStores: true })
      const start = computer.mac.onStart
      computer.mac.onStart = (path) => {
        if (versionIn(stateOf(computer, 0)) === 99) change(stateOf(computer, 0), "create table if not exists an_answer (a integer)")
        start(path)
      }
      const { message } = yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))
      const [kept] = copiesIn(computer).filter((one) => tablesIn(one).includes("an_answer"))
      expect(message).toMatch(/What 2\.1\.0 wrote while it was tried is in /)
      expect(message).toContain(kept)
      expect(tablesIn(stateOf(computer, 0))).not.toContain("an_answer")
    }))

  it.live("does not take the store of a project called machine for the one of the computer", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer({ projects: ["machine"], broken: ["2.1.0"], changesStores: true })
      yield* computer.run({ install: true })
      change(stateOf(computer, 0), "create table of_the_project (a integer)")
      change(join(computer.mstackHome, "machine.db"), "create table of_the_computer (a integer)")
      yield* failure(computer.run({ upgrade: true }, { version: "2.1.0" }))
      expect(tablesIn(stateOf(computer, 0))).toContain("of_the_project")
      expect(tablesIn(join(computer.mstackHome, "machine.db"))).toContain("of_the_computer")
      const [project, ...others] = copiesIn(computer).filter((one) => one.endsWith("/projects/machine.db"))
      expect(others).toEqual([])
      expect(tablesIn(project!)).not.toContain("of_the_computer")
    }))

  it.live("a project whose folder is not there does not hold the others, and says how to take it out", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth()
      const gone = computer.known[1]!.path
      rmSync(gone, { recursive: true })
      const rows = yield* computer.run({ upgrade: true }, { version: "2.1.0" })
      expect(code(rows)).toBe(0)
      expect(of(rows, "facturas")[0]!.state).toBe("written")
      expect(of(rows, "agenda")[0]).toMatchObject({ state: "note", says: expect.stringContaining(gone), fix: expect.stringContaining("mstack setup --remove --project agenda") })
      expect(readFileSync(plist(computer, "agenda"), "utf8")).toContain(computer.releaseOf("2.1.0").program)
      yield* computer.run({ remove: true }, { version: "2.1.0", folder: computer.home, project: "agenda" })
      expect(loadedIn(computer)).toEqual(["com.mstack.facturas", "com.mstack.notifier"])
      expect(existsSync(gone)).toBe(false)
      expect(code(yield* computer.run({ upgrade: true }, { version: "2.1.0" }))).toBe(0)
    }))

  it.live("takes out the service of a folder that is not there, of a project that this computer does not know", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth()
      const gone = computer.known[1]!.path
      rmSync(gone, { recursive: true })
      const text = computer.read(".mstack/projects.yaml")
      computer.put(".mstack/projects.yaml", text.slice(0, text.indexOf("agenda")).replace(/\s*- *(\{?)(name: *)?$/, "\n"))
      const rows = yield* computer.run({ upgrade: true }, { version: "2.1.0" })
      expect(of(rows, "agenda")[0]).toMatchObject({ state: "removed", says: expect.stringContaining(gone) })
      expect(loadedIn(computer)).toEqual(["com.mstack.facturas", "com.mstack.notifier"])
      expect(existsSync(gone)).toBe(false)
    }))

  it.live("a stop that the owner asks for after a setup that was killed is of the owner", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth()
      const { path } = computer.known[0]!
      const receipt = receiptOf(computer)
      computer.put(".mstack/setup.json", JSON.stringify({ ...receipt, stopping: [{ name: "facturas", project: path, wanted: "run" }] }))
      // They started it by hand, and then `supervise --stop`
      mkdirSync(join(computer.wantedFile(0), ".."), { recursive: true })
      writeFileSync(computer.wantedFile(0), "stop\n")
      const rows = yield* computer.run()
      expect(of(rows, "facturas")[0]).toMatchObject({ state: "note", says: expect.stringContaining("alguien detuvo") })
      expect(of(rows, "la versión")).toEqual([])
      yield* computer.run({ upgrade: true }, { version: "2.1.0" })
      expect(computer.wanted(0)).toBe("stop")
    }))

  it.live("killed while the turns end, the computer starts each project as it was, and does not touch what a person stopped", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth()
      const [first, second] = computer.known.map(({ path }) => path)
      const undo = (project: string) =>
        undoLeftStop(project).pipe(Effect.provide(Layer.mergeAll(layerSystem, Layer.mock(Place)({ folder: first!, mstackHome: computer.mstackHome, env: {} }))))
      const lock = join(computer.mstackHome, "setup.lock")
      const wants = (text: string) => {
        for (const at of [0, 1]) {
          mkdirSync(join(computer.wantedFile(at), ".."), { recursive: true })
          writeFileSync(computer.wantedFile(at), text)
        }
      }
      computer.put(".mstack/setup.json", JSON.stringify({ ...receiptOf(computer), stopping: [{ name: "agenda", project: second, wanted: "pause" }] }))
      wants("stop\n")
      yield* undo(first!)
      expect(computer.wanted(0)).toBe("stop")

      wants("stop \n")
      // While a `setup` is at work that `stop` is of it
      yield* Effect.scoped(Effect.gen(function*() {
        yield* Effect.flatMap(Files, (files) => files.create(lock, ""))
        yield* Effect.flatMap(Locks, (locks) => locks.tryHold(lock))
        yield* undo(first!)
        expect(computer.wanted(0)).toBe("stop")
      })).pipe(Effect.provide(layerSystem))
      yield* Effect.all([undo(first!), undo(second!)], { concurrency: "unbounded" })
      expect([0, 1].map(computer.wanted)).toEqual(["run", "pause"])
    }))

  it.live("a pause that a killed `retire` left is still of `retire` after a setup, and after one that was killed too", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth()
      const [first] = computer.known.map(({ path }) => path)
      const read = () => readFileSync(computer.wantedFile(0), "utf8")
      mkdirSync(join(computer.wantedFile(0), ".."), { recursive: true })
      writeFileSync(computer.wantedFile(0), pauseOfRetire)
      yield* computer.run({ upgrade: true }, { version: "2.1.0" })
      expect(read()).toBe(pauseOfRetire)

      computer.put(".mstack/setup.json", JSON.stringify({ ...receiptOf(computer), stopping: [{ name: "facturas", project: first, wanted: "pause", of_retire: true }] }))
      writeFileSync(computer.wantedFile(0), "stop \n")
      yield* undoLeftStop(first!).pipe(Effect.provide(Layer.mergeAll(layerSystem, Layer.mock(Place)({ folder: first!, mstackHome: computer.mstackHome, env: {} }))))
      expect(read()).toBe(pauseOfRetire)
    }))

  it.live("killed while the turns end, the next one knows what was asked of each project, and starts all", () =>
    Effect.gen(function*() {
      const next = [
        { flags: { upgrade: true }, version: "2.1.0" },
        { flags: { install: true }, version: "2.0.0" }
      ] as const
      for (const { flags, version } of next) {
        const computer = yield* installBoth()
        mkdirSync(join(computer.wantedFile(1), ".."), { recursive: true })
        writeFileSync(computer.wantedFile(1), "pause\n")
        computer.turns.onStop = () => {
          // Both are asked to end, and neither has
          if ([0, 1].every((at) => computer.wanted(at) === "stop") && !computer.disk.isKept()) computer.disk.keep()
        }
        computer.turns.left = 4
        yield* computer.run({ upgrade: true })
        computer.disk.giveBack()
        computer.mac.loaded.clear()

        // Its lock file is there, and nobody has it
        expect(existsSync(join(computer.mstackHome, "setup.lock"))).toBe(true)
        const said = yield* computer.run()
        expect(of(said, "facturas")[0]).toMatchObject({ state: "missing", needed: true })
        expect(of(said, "la versión")[0]).toMatchObject({ state: "missing", says: expect.stringMatching(/(facturas, agenda|agenda, facturas)\. Quedaron detenidos/), fix: "mstack setup --install" })
        yield* Effect.scoped(Effect.gen(function*() {
          yield* Effect.flatMap(Locks, (locks) => locks.tryHold(join(computer.mstackHome, "setup.lock"))).pipe(Effect.provide(layerSystem))
          expect(of(yield* computer.run(), "la versión")[0]).toMatchObject({ state: "note", says: expect.stringContaining("está cambiando") })
        }))
        expect(code(yield* computer.run(flags, { version }))).toBe(0)
        expect([0, 1].map(computer.wanted)).toEqual(["run", "pause"])
        expect(loadedIn(computer)).toEqual(allLoaded)
        expect(receiptOf(computer)).toMatchObject({ stopping: [] })
      }
    }))

  it.live("asked to stop in the middle, goes back with all", () =>
    Effect.gen(function*() {
      const computer = yield* installBoth()
      computer.turns.left = 4
      const isEnding = yield* Deferred.make<void>()
      computer.turns.onStop = () => Deferred.doneUnsafe(isEnding, Effect.void)
      const running = yield* Effect.forkChild(computer.run({ upgrade: true }, { version: "2.1.0" }))
      yield* Deferred.await(isEnding)
      yield* Fiber.interrupt(running)
      expect(cutIn(computer)).toEqual([])
      expect(loadedIn(computer)).toEqual(allLoaded)
      expect([0, 1].map(computer.wanted)).toEqual(["run", "run"])
      expect(computer.linked()).toBe(computer.releaseOf("2.0.0").program)
      expect(code(yield* computer.run())).toBe(0)
    }))
})
