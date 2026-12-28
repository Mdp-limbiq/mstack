import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { bodyOf } from "../core/guidance/fixtures/texts.ts"

const main = fileURLToPath(new URL("../main.ts", import.meta.url))
let home: string
beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mstack-guide-")))
  mkdirSync(join(home, "facturas"))
  writeFileSync(join(home, "facturas", "mstack.yaml"), "")
})
afterAll(() => rmSync(home, { recursive: true, force: true }))

const mstack = (args: ReadonlyArray<string>, caller: Readonly<Record<string, string>> = { MSTACK_CALLER: "owner:terminal" }) => {
  const { status, stderr, stdout } = spawnSync(process.execPath, [main, ...args], {
    cwd: join(home, "facturas"),
    env: { PATH: process.env["PATH"], HOME: home, ...caller },
    encoding: "utf8"
  })
  return { code: status, out: stdout, err: stderr }
}

describe("mstack guide", () => {
  it("prints one of the owner's chat, with no header", () => {
    const { code, err, out } = mstack(["guide", "owner"])
    assert.deepStrictEqual({ code, err }, { code: 0, err: "" })
    assert.equal(out.trimEnd(), bodyOf("owner"))
  })

  it("refuses one of the roles, and says which there are", () => {
    const { code, err, out } = mstack(["guide", "engineering"], { CLAUDE_CODE_SESSION_ID: "one" })
    assert.strictEqual(code, 1)
    assert.strictEqual(out, "")
    assert.include(err, "refused: not-for-controller")
    assert.include(err, "Open one of these: adopt-a-project, change-level, diagrams, interview and owner")
  })

  it("refuses one that is not there in the same way", () => {
    assert.include(mstack(["guide", "nothing"]).err, "refused: not-for-controller")
  })
})
