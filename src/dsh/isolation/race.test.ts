import { Context } from "@deepseek-ai/cordis"
import type { SandboxExecutionPolicy } from "@deepseek-ai/dsh-sandbox"
import { resolveRgPath } from "@deepseek-ai/dsh-util-ripgrep"
import { describe, expect, it } from "@effect/vitest"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, vi } from "vitest"
import { outsideTemporary } from "../../../test/support/world.ts"
import ClosedFiles from "./files.ts"
import ClosedPrograms from "./programs.ts"

// A role that puts a link to a closed folder in the place of one of its own, after the path was looked at.

let root = ""
const secret = "MADE-UP-SECRET"
const work = () => join(root, "work")
const closed = () => join(root, "home/.ssh")
const swap = () => {
  if (existsSync(join(work(), "kept"))) return
  renameSync(join(work(), "d"), join(work(), "kept"))
  symlinkSync(closed(), join(work(), "d"))
}

/** A signal that dsh asks for in the middle of its work, after the look and before it opens the file. */
const swapping = (at = 1): AbortSignal => {
  const { signal } = new AbortController()
  let asked = 0
  Object.defineProperty(signal, "aborted", {
    get: () => {
      if (++asked >= at) swap()
      return false
    }
  })
  return signal
}

const makeFiles = () => {
  const ctx = new Context()
  ctx.provide("sandboxPolicy", { defaultMode: "workspace-write" })
  return new ClosedFiles(ctx, ClosedFiles.Config({ cwd: work() }))
}
const policy = (): SandboxExecutionPolicy => ({ mode: "workspace-write", workspaceRoot: work() })
const textOf = async (parts: AsyncIterable<string>) => {
  let text = ""
  for await (const part of parts) text += part
  return text
}
/** Whatever comes, with what an error says. */
const told = (work: Promise<unknown>) => work.then((value) => JSON.stringify(value), String)

beforeAll(() => {
  mkdirSync(outsideTemporary, { recursive: true })
  root = realpathSync.native(mkdtempSync(join(outsideTemporary, "race ")))
  vi.stubEnv("HOME", join(root, "home"))
  vi.stubEnv("DSH_HOME", join(root, "host"))
})
beforeEach(() => {
  for (const folder of ["work", "home"]) rmSync(join(root, folder), { recursive: true, force: true })
  mkdirSync(join(work(), "d"), { recursive: true })
  mkdirSync(closed(), { recursive: true })
  writeFileSync(join(work(), "d/id"), "first\nmine\n")
  writeFileSync(join(closed(), "id"), `first\n${secret}\n`)
  writeFileSync(join(closed(), "only-there"), `${secret}\n`)
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe("the files", () => {
  const reads: Record<string, (files: ClosedFiles, signal?: AbortSignal) => Promise<string>> = {
    readText: async (files, signal) => files.readText(await files.resolve("d/id"), signal),
    streamText: async (files, signal) => textOf(await files.streamText(await files.resolve("d/id"), signal)),
    readBytes: async (files, signal) => Buffer.from(await files.readBytes(await files.resolve("d/id"), signal, 100)).toString(),
    readByteRange: async (files, signal) =>
      Buffer.from(await files.readByteRange(await files.resolve("d/id"), { offset: 6, length: 90 }, signal)).toString(),
    listDir: async (files, signal) => (await files.listDir(await files.resolve("d"), signal)).map(({ name }) => name).join()
  }
  for (const [name, read] of Object.entries(reads)) {
    it(`${name} gives the file that was looked at, or nothing`, async () => {
      expect(await read(makeFiles())).toMatch(/mine|^id$/)
      const got = await told(read(makeFiles(), swapping()))
      expect(readFileSync(join(work(), "d/id"), "utf8")).toContain(secret)
      expect(got).not.toMatch(/MADE-UP|only-there/)
    })
  }

  it("a file has the same version for who reads it and for who changes it", async () => {
    const files = makeFiles()
    const target = await files.resolve("d/id")
    const { version } = (await files.stat(target))!
    const edited = await files.editText(target, { oldString: "mine", newString: "yours", replaceAll: false }, { version }, undefined, policy())
    expect(edited.version).toBe((await files.stat(target))?.version)
    expect(await files.readText(target)).toBe("first\nyours\n")
    await files.writeText(await files.resolve("new/one"), "1", { kind: "createIfAbsent" }, undefined, policy())
    await files.moveFile(await files.resolve("new/one"), await files.resolve("new/two"), {}, undefined, policy())
    expect(await files.readText(await files.resolve("new/two"))).toBe("1")
    expect(await files.stat(await files.resolve("new/one"))).toBeUndefined()
    expect(await files.stat(await files.resolve("d/nothing"))).toBeUndefined()
  })

  it("what is refused is told with the path as everybody writes it", async () => {
    const files = makeFiles()
    const edit = { oldString: "nothing like this", newString: "", replaceAll: false }
    expect(await told(files.editText(await files.resolve("d/id"), edit, undefined, undefined, policy()))).toContain(`"${work()}/d/id"`)
    const outside = files.writeText(await files.resolve(join(root, "home/x")), "x", undefined, undefined, policy())
    await expect(outside).rejects.toMatchObject({ code: "FS_SANDBOX_DENIED", message: expect.stringContaining(`"${root}/home/x"`) })
  })

  // Linux has no name of this kind to write with, so there a change is as dsh makes it
  it.runIf(process.platform === "darwin")("a change does not read a secret, and does not write over it", async () => {
    const edit = { oldString: "first", newString: "second", replaceAll: false }
    const changes: Record<string, (files: ClosedFiles, signal: AbortSignal) => Promise<unknown>> = {
      edit: async (files, signal) => files.editText(await files.resolve("d/id"), edit, undefined, signal, policy()),
      write: async (files, signal) => files.writeText(await files.resolve("d/id"), "x", undefined, signal, policy()),
      delete: async (files, signal) => files.deleteFile(await files.resolve("d/id"), undefined, signal, policy())
    }
    for (const [name, change] of Object.entries(changes)) {
      expect(await told(change(makeFiles(), swapping())), name).not.toContain("MADE-UP")
      expect(readdirSync(closed()), name).toEqual(["id", "only-there"])
      expect(readFileSync(join(closed(), "id"), "utf8"), name).toContain(`first\n${secret}`)
      rmSync(join(work(), "d"))
      renameSync(join(work(), "kept"), join(work(), "d"))
    }
  })
})

describe.runIf(process.platform === "darwin" || spawnSync("bwrap", ["--version"]).status === 0)("the search", () => {
  const search = async (...args: ReadonlyArray<string>) => {
    const programs = new ClosedPrograms(new Context())
    const run = programs.spawn({
      argv: [await resolveRgPath(), "--no-config", ...args],
      cwd: work(),
      stdio: { stdin: "ignore", stdout: { maxBytes: 100_000 }, stderr: { maxBytes: 100_000 } },
      graceMs: 1000
    })
    await run.done
    return run.collected.stdout?.readFrom(0).text ?? ""
  }

  it("finds what there is in a folder, and nothing when it became a link to a closed one", async () => {
    expect(await search("-n", "mine|MADE", "d")).toContain("2:mine")
    expect(await search("--files", "d")).toContain("d/id")
    swap()
    expect(await search("-n", "mine|MADE", "d")).toBe("")
    expect(await search("--files", "--hidden", "d/")).not.toMatch(/id|only-there/)
    expect(await search("-n", "--follow", "MADE", ".")).toBe("")
  })
})
