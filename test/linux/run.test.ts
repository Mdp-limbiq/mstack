import { spawnSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { outsideTemporary } from "../support/world.ts"

// The words and the verdict of run.sh, with programs that say what a Linux would say. What it runs there is not run here.

let root = ""
const repo = () => join(root, "repo")
const program = (name: string, text: string) => {
  const path = join(root, "bin", name)
  writeFileSync(path, `#!/bin/sh\n${text}\n`)
  chmodSync(path, 0o755)
}
const linux = {
  uname: "case \"$1\" in -s) echo Linux ;; *) echo 6.12.48 ;; esac",
  node: "case \"$1\" in --version) echo v26.13.1 ;; esac",
  git: "echo git version 2.47.3",
  npm: `echo "npm $*" >> '@/ran'`,
  npx: `echo "npx $* $MSTACK_TRY_SYSTEMD" >> '@/ran'`,
  id: "case \"$1\" in -u) echo 1000 ;; *) echo ana ;; esac",
  systemctl: "echo running",
  python3: "",
  openssl: ""
}
const setUp = (other: Partial<Record<keyof typeof linux, string>> = {}) => {
  for (const [name, text] of Object.entries({ ...linux, ...other })) program(name, text.replaceAll("@", root))
}
/** The ones of this computer that say nothing of it. */
const usual = ["sh", "bash", "awk", "sed", "head", "dirname", "tar", "env", "printf"]
const run = (env: Readonly<Record<string, string>> = {}) => {
  const { status, stderr, stdout } = spawnSync("/bin/sh", [join(repo(), "test/linux/run.sh")], {
    encoding: "utf8",
    env: { PATH: join(root, "bin"), HOME: join(root, "home"), ...env }
  })
  const ran = existsSync(join(root, "ran")) ? readFileSync(join(root, "ran"), "utf8").trim().split("\n").map((line) => line.trim()) : []
  return { code: status, said: stdout + stderr, last: stdout.trimEnd().split("\n").at(-1), ran }
}

beforeEach(() => {
  // In a temporary folder it says that it is in one
  mkdirSync(outsideTemporary, { recursive: true })
  root = realpathSync(mkdtempSync(join(outsideTemporary, "run-")))
  for (const folder of ["bin", "home", "repo/test/linux", "repo/node_modules/.bin"]) mkdirSync(join(root, folder), { recursive: true })
  cpSync(join(import.meta.dirname, "run.sh"), join(repo(), "test/linux/run.sh"))
  writeFileSync(join(repo(), "node_modules/.bin/esbuild"), "#!/bin/sh\necho 0.28.2\n", { mode: 0o755 })
  for (const name of usual) {
    const at = (process.env["PATH"] ?? "").split(delimiter).map((folder) => join(folder, name)).find(existsSync)
    if (at !== undefined) symlinkSync(at, join(root, "bin", name))
  }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const all = ["npm run check", "npm run build", "npm test", "npx vitest run test/linux/systemd.test.ts 1"]

describe("run.sh", () => {
  it("runs all of it and ends in GOOD when nothing is missing and nothing failed", () => {
    setUp()
    expect(run()).toMatchObject({ code: 0, last: "GOOD", ran: all })
  })

  it("on another system runs nothing", () => {
    setUp({ uname: "echo Darwin" })
    const { said, ...rest } = run()
    expect(rest).toEqual({ code: 1, last: "NOT GOOD", ran: [] })
    expect(said).toContain("LACKS   a Linux")
  })

  it("runs nothing with a Node or a git that do not serve, and says which it has", () => {
    for (const [other, says] of [
      [{ node: "echo v26.8.1" }, "It has v26.8.1"],
      [{ node: "echo v24.22.2" }, "It has v24.22.2"],
      [{ node: "echo v25.9.0" }, "It has v25.9.0"],
      [{ node: "exit 1" }, "It has none"],
      [{ git: "echo git version 2.34.1" }, "It has git version 2.34.1"]
    ] as const) {
      setUp(other)
      const { said, ...rest } = run()
      expect(rest, says).toEqual({ code: 1, last: "NOT GOOD", ran: [] })
      expect(said).toContain(says)
    }
    for (const version of ["v24.22.3", "v24.23.0", "v27.0.0"]) {
      setUp({ node: `case "$1" in --version) echo ${version} ;; esac` })
      expect(run().last, version).toBe("GOOD")
    }
  })

  it("says what the sandbox and systemd lack, runs the rest, and is not good", () => {
    setUp({
      node: "case \"$1\" in --version) echo v26.13.1 ;; *) echo 'bubblewrap is not installed'; echo 'sudo apt-get install bubblewrap' ;; esac",
      systemctl: "echo offline; exit 1"
    })
    const { said, ...rest } = run()
    expect(rest).toEqual({ code: 1, last: "NOT GOOD", ran: all.slice(0, 3) })
    for (const one of ["LACKS   the sandbox of the roles", "sudo apt-get install bubblewrap", "LACKS   systemd"]) expect(said).toContain(one)
  })

  it("does not touch the systemd of somebody who works with mstack, and says it of root", () => {
    setUp({ id: "case \"$1\" in -u) echo 0 ;; *) echo root ;; esac" })
    mkdirSync(join(root, "home", ".mstack"))
    const { ran, said } = run()
    expect(ran).toEqual(all.slice(0, 3))
    for (const one of ["LACKS   a home where mstack is not", "LACKS   a user that is not root"]) expect(said).toContain(one)
  })

  it("is not good when a test fails, and goes on with the others", () => {
    setUp({ npm: `${linux.npm}; [ "$1" != test ]` })
    const { said, ...rest } = run()
    expect(rest).toEqual({ code: 1, last: "NOT GOOD", ran: all })
    expect(said).toContain("- All the tests, with the real bubblewrap: it failed")
  })

  it("brings the packages when they are not there, and does not use the ones of another system", () => {
    setUp()
    writeFileSync(join(repo(), "node_modules/.bin/esbuild"), "#!/bin/sh\nexit 126\n")
    expect(run()).toMatchObject({ last: "NOT GOOD", ran: [] })
    rmSync(join(repo(), "node_modules"), { recursive: true })
    expect(run()).toMatchObject({ last: "NOT GOOD", ran: ["npm ci --no-audit --no-fund"] })
  })
})

it.runIf(process.platform !== "linux")("the repository's own says that this is not a Linux", () => {
  const { status, stdout } = spawnSync("/bin/sh", [join(import.meta.dirname, "run.sh")], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: homedir() } })
  expect([status, stdout.trimEnd().split("\n").at(-1)]).toEqual([1, "NOT GOOD"])
})
