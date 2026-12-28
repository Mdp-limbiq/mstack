import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { afterAll, beforeAll } from "vitest"
import { callerVariable } from "../../src/core/program/caller.ts"
import { Processes } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { inBase, layerShop, recordFiles, recordsOf, Shop, submitted } from "../../src/core/tree/fixtures/shop.ts"

// `check` and `merge` as they are built, from a shell, in a project with its real repository.

const repo = join(import.meta.dirname, "../..")
let dist: string

beforeAll(() => {
  dist = realpathSync(mkdtempSync(join(tmpdir(), "mstack-queue-")))
  execFileSync(process.execPath, ["build.mjs"], { cwd: repo, env: { ...process.env, MSTACK_DIST: dist }, stdio: "pipe" })
})
afterAll(() => rmSync(dist, { recursive: true, force: true }))

/** A line that a shell runs in the folder of the project. */
const shell = Effect.fnUntraced(function*(line: string, caller: string) {
  const { env, project } = yield* Shop
  const { exitCode, stderr, stdout } = yield* (yield* Processes).run("/bin/sh", ["-c", line], {
    cwd: project,
    cleanEnv: true,
    env: { ...env, [callerVariable]: caller, MSTACK: `"${process.execPath}" "${join(dist, "mstack.mjs")}"` }
  })
  return { code: exitCode, out: stdout, err: stderr }
})

it.live("a change is checked and goes in from a shell, with what was built", () =>
  Effect.gen(function*() {
    const shop = yield* Shop
    const store = yield* Store
    const { change, commit } = yield* submitted("dates", { "a.txt": "a\n" }, { approved: "2026-12-21T10:00:00.000Z" })

    for (const [suite, says] of [["quick", "passed in"], ["full", "passed in"], ["full", "Nothing ran"]] as const) {
      const checked = yield* shell(`eval "$MSTACK" check ${commit} --suite ${suite}`, "supervisor")
      expect(checked).toMatchObject({ code: 0, err: "" })
      expect(checked.out).toContain(says)
    }
    expect(yield* shell(`eval "$MSTACK" merge --run`, "owner")).toMatchObject({ code: 1, out: "" })
    expect(yield* inBase("a.txt")).toBeUndefined()

    expect(yield* shell(`eval "$MSTACK" merge --run`, "supervisor")).toMatchObject({ code: 0, err: "" })
    expect(yield* inBase("a.txt")).toBe("a\n")
    expect(yield* shop.git("log", "-1", "--format=%s%n%P", "main")).toBe(`Merge dates\n${shop.base} ${commit}`)
    expect(yield* shop.git("status", "--porcelain")).toBe("")
    expect(yield* store.row("change", { name: change })).toMatchObject({ state: "merged" })
    expect(yield* store.rows("outbox")).toMatchObject([{ kind: "change.merged", subject: "dates" }])
    expect((yield* recordFiles).files.get("changes/dates.md")).toContain("outcome: merged")
    expect(yield* store.rows("intent", { done_at: null })).toEqual([])
  }).pipe(Effect.provide(layerShop({ recordFiles: recordsOf("dates") }))), 120_000)
