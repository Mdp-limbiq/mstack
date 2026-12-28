import { Context } from "@deepseek-ai/cordis"
import type { SandboxInternals } from "@deepseek-ai/dsh-sandbox-local"
import { describe, expect, it } from "@effect/vitest"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, vi } from "vitest"
import { secretPlaces } from "./denied.ts"
import ClosedSandbox, { searchCommand } from "./sandbox.ts"
import { closedCommand } from "./server.ts"

// What each system would run. That it closes what it says is seen in isolation.test.ts, in the system of this computer.

let root = ""
const home = () => join(root, "a \"home\"")
const work = () => join(root, "work")

const sandbox = (internals: SandboxInternals, config: ConstructorParameters<typeof ClosedSandbox>[1] = {}) => {
  const made = new ClosedSandbox(new Context(), ClosedSandbox.Config(config))
  made.internals = internals
  return made
}
const linux: SandboxInternals = { platform: "linux", probeBwrap: () => true }

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "mstack-sandbox-")))
  for (const folder of [work(), join(home(), ".ssh"), join(home(), ".mstack", "keys")]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(home(), ".netrc"), "MADE-UP\n")
  vi.stubEnv("HOME", home())
  vi.stubEnv("DSH_HOME", join(root, "host"))
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe("on Linux", () => {
  it("bubblewrap hides each folder and each file that exists, after the folders where the role writes", async () => {
    const { argv, enforcement } = await sandbox(linux).confine(["cat", "--", "x"], { mode: "workspace-write", workspaceRoot: work() })
    expect(enforcement).toBe("full")
    expect(argv).toEqual([
      ...["bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--unshare-pid", "--proc", "/proc", "--die-with-parent"],
      ...["--tmpfs", "/tmp", "--bind", work(), work()],
      ...["--tmpfs", join(home(), ".mstack/keys")],
      ...["--tmpfs", join(home(), ".ssh")],
      ...["--ro-bind", "/dev/null", join(home(), ".netrc")],
      ...["--", "cat", "--", "x"]
    ])
  })

  it("bubblewrap hides where a link leads, and never the link, that it cannot cover", async () => {
    const dot = join(root, "dot")
    mkdirSync(join(dot, "aws"), { recursive: true })
    for (const name of ["aws/credentials", "auth.json"]) writeFileSync(join(dot, name), "MADE-UP\n")
    mkdirSync(join(home(), ".codex"))
    symlinkSync(join(dot, "aws"), join(home(), ".aws"))
    symlinkSync(join(dot, "auth.json"), join(home(), ".codex/auth.json"))
    writeFileSync(join(home(), ".netrc.old"), "MADE-UP\n")
    const { argv } = await sandbox(linux).confine(["true"], { mode: "read-only", workspaceRoot: work() })
    for (const path of [join(home(), ".aws"), join(home(), ".codex"), join(dot, "aws"), join(dot, "auth.json"), join(home(), ".netrc.old")]) rmSync(path, { recursive: true })
    expect(argv.slice(argv.indexOf("--tmpfs"), -2)).toEqual([
      ...["--tmpfs", join(home(), ".mstack/keys")],
      ...["--tmpfs", join(home(), ".ssh")],
      ...["--tmpfs", join(dot, "aws")],
      ...["--tmpfs", join(home(), ".codex")],
      ...["--ro-bind", "/dev/null", join(home(), ".netrc")],
      ...["--ro-bind", "/dev/null", join(home(), ".netrc.old")],
      ...["--ro-bind", "/dev/null", join(dot, "auth.json")]
    ])
  })

  it("the search of dsh gets the same, and writes nowhere", async () => {
    const { argv } = await sandbox(linux).confine(["/x/rg", "--no-config", "d"], { mode: "read-only", workspaceRoot: work() })
    expect(argv).toContain(join(home(), ".ssh"))
    expect(searchCommand(["/x/rg", "--no-config", "d"], secretPlaces(), "linux")).toEqual(argv)
  })

  it("is refused without bubblewrap, that dsh would change for Landlock", async () => {
    const landlock = sandbox({ ...linux, probeBwrap: () => false, probeLandlock: () => "full", landlockLauncher: "/landlock-run" })
    await expect(landlock.confine(["true"], { mode: "read-only", workspaceRoot: work() })).rejects.toThrow(/landlock cannot close/)
  })

  it("is refused with a runner that somebody set, because nobody knows what it takes", async () => {
    const other = sandbox(linux, { runnerCommand: ["other"], runnerFailureSignatures: ["other:"] })
    await expect(other.confine(["true"], { mode: "read-only", workspaceRoot: work() })).rejects.toThrow(/cannot close/)
  })
})

describe("on a Mac", () => {
  it("Seatbelt gets the places, the server of the keychain and what starts other programs", async () => {
    const { argv } = await sandbox({ platform: "darwin" }).confine(["cat", "x"], { mode: "read-only", workspaceRoot: work() })
    expect(argv.slice(0, 2)).toEqual(["sandbox-exec", "-p"])
    expect(argv.slice(3)).toEqual(["--", "cat", "x"])
    const rule = argv[2]!
    expect(rule).toMatch(/^\(version 1\) \(allow default\) \(deny file-write\*\) /)
    const inHome = (path: string) => join(home(), path).replaceAll("\"", "\\\"")
    expect(rule).toContain(`(subpath "${inHome(".ssh")}")`)
    expect(rule).toContain(`(subpath "${inHome(".aws")}")`)
    expect(rule).toContain(`(prefix "${inHome(".netrc")}")`)
    expect(rule).toContain("com.apple.SecurityServer")
    expect(rule).toContain("(deny lsopen)")
  })

  it("the search of dsh gets the same, and writes nowhere", async () => {
    const { argv } = await sandbox({ platform: "darwin" }).confine(["/x/rg", "d"], { mode: "read-only", workspaceRoot: work() })
    // dsh lets a command write in /dev/null, and ripgrep does not need it
    const asked = argv.map((each) => each.replace(` (allow file-write* (literal "/dev/null"))`, ""))
    expect(searchCommand(["/x/rg", "d"], secretPlaces(), "darwin")).toEqual(asked)
  })
})

it("a program that dsh starts with no sandbox gets the same command", async () => {
  const same = sandbox(linux)
  const { args, command } = await closedCommand(same, ["npx", "browser"], work())
  const { argv } = await same.confine(["npx", "browser"], { mode: "workspace-write", workspaceRoot: work() })
  expect([command, ...args]).toEqual(argv)
})
