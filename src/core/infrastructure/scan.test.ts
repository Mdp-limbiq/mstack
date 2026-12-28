import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { Files } from "../services/platform.ts"
import { Tree } from "../services/tree.ts"
import { Workspaces } from "../services/workspaces.ts"
import { Computer, handOver, itemFile, layerTeam, openChange, submitted, write, writerOf } from "../stages/fixtures/team.ts"
import { printYaml } from "../schema/codec.ts"
import { addedLines, secretsOfCommit, secretsOfFolder } from "./scan.ts"

// Keys that are planted in the folder of a writer, in a real clone. Each is made up, and put together here.

const token = `${"ghp"}_${"aB3d".repeat(9)}`
const line = `HOST_TOKEN=${token}`
const inventory = printYaml({ format: "2.0", rev: 1, credentials: [], tools: [], test_keys: "config/test.env" })
const team = (more: Readonly<Record<string, string>> = {}, records: Readonly<Record<string, string>> = {}) =>
  layerTeam({ realRecords: true, world: { files: { ".gitignore": ".env\nkept/\nmany/\n", ...more }, records: { ...itemFile({ id: "WEB-001" }), ...records } } })
const withInventory = { "infrastructure/credentials.yaml": inventory }

const refused = (run: Effect.Effect<unknown, unknown, any>) =>
  Effect.map(Effect.flip(run), (error) => {
    expect(JSON.stringify(error)).not.toContain(token)
    return error as { readonly rule: string; readonly says: string; readonly satisfy: string }
  })
const folderOf = Effect.map(Workspaces, ({ folderOf }) => folderOf(writerOf("late")))
const plant = (path: string, text: string) => Effect.flatMap(folderOf, (folder) => Effect.flatMap(Files, (files) => files.write(`${folder}/${path}`, text)))

describe("a key in the folder of a writer", () => {
  it.effect("stops `submit`, in a commit, in one that a later one took out, and in a file that git ignores", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", { "src/dates.txt": "one\n", "src/host.ts": `// 1\nconst it = "${token}"\n` })
      expect(yield* refused(handOver("late"))).toMatchObject({ rule: "secret", says: "line 2 of src/host.ts has what looks like a token of GitHub" })
      // It is in the history that would enter
      yield* write("late", { "src/host.ts": null })
      expect(yield* refused(handOver("late"))).toMatchObject({ rule: "secret" })
      const { git } = yield* Computer
      const folder = yield* folderOf
      yield* git("-C", folder, "reset", "--quiet", "--soft", "origin/main")
      yield* git("-C", folder, "commit", "--quiet", "-m", "Work")

      yield* plant(".env", `# Mine\n${line}\n`)
      expect(yield* refused(handOver("late"))).toMatchObject({ rule: "secret", says: "line 2 of .env has what looks like a token of GitHub" })
      yield* (yield* Files).remove(`${folder}/.env`)
      yield* plant("kept/deep/one.txt", line)
      expect(yield* refused(handOver("late"))).toMatchObject({ rule: "secret", says: expect.stringContaining("kept/deep/one.txt") })
      yield* (yield* Files).remove(`${folder}/kept`)
      expect(yield* submitted("late")).toMatchObject({ checks: "passed" })
    }).pipe(Effect.provide(team())), 60_000)

  it.effect("does not stop it in the one file that the inventory declares, or when the base has that line", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", { "config/test.env": `${line}\n`, "src/moved.ts": "const password = \"abc12345\"\n" })
      expect(yield* submitted("late")).toMatchObject({ checks: "passed" })
      yield* plant("config/other.env", line)
      const found = yield* secretsOfFolder(yield* folderOf, { base: "main", testKeys: "./config/test.env" })
      expect(found).toMatchObject([{ path: "config/other.env", line: 1 }])
      expect(JSON.stringify(found)).not.toContain(token)
      expect(yield* secretsOfFolder(yield* folderOf, { base: "main", testKeys: null })).toHaveLength(2)
      // What the base has is said for the base
      const { project } = yield* Computer
      expect(yield* secretsOfCommit(project, yield* (yield* Tree).base, null)).toMatchObject([{ path: "src/old.ts", line: 1, looksLike: "a password or a key with its name" }])
    }).pipe(Effect.provide(team({ "src/old.ts": "const password = \"abc12345\"\n" }, withInventory))), 60_000)

  it.effect("is found in what the attributes of the project call a binary file, and in a real one", () =>
    Effect.gen(function*() {
      const { git } = yield* Computer
      yield* openChange("late")
      yield* write("late", { "deploy.lock": `one\n${line}\n` })
      expect(yield* refused(handOver("late"))).toMatchObject({ rule: "secret", says: "line 2 of deploy.lock has what looks like a token of GitHub" })
      const folder = yield* folderOf
      const commit = yield* git("-C", folder, "rev-parse", "HEAD")
      expect(yield* secretsOfCommit(folder, commit, null)).toMatchObject([{ path: "deploy.lock", line: 2 }])
      yield* git("-C", folder, "reset", "--quiet", "--mixed", "origin/main")
      expect(yield* secretsOfFolder(folder, { base: "main", testKeys: null })).toMatchObject([{ path: "deploy.lock", line: 2 }])
      yield* (yield* Files).remove(`${folder}/deploy.lock`)
      yield* plant("kept/data.db", `\0\u0001\n\0${line}\0\0`)
      expect(yield* secretsOfFolder(folder, { base: "main", testKeys: null })).toMatchObject([{ path: "kept/data.db", line: 2 }])
    }).pipe(Effect.provide(team({ ".gitattributes": "*.lock -diff\n*.db binary\n" }))), 60_000)

  it.effect("is found when the base has it only in the declared file", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", { "src/deploy.env": `${line}\n` })
      const refusal = yield* refused(handOver("late"))
      expect(refusal).toMatchObject({ rule: "secret", says: "line 1 of src/deploy.env has what looks like a token of GitHub" })
      expect(refusal.satisfy).toContain("config/test.env, and nowhere else")
      const { git } = yield* Computer
      const folder = yield* folderOf
      yield* git("-C", folder, "reset", "--quiet", "--hard", "origin/main")
      yield* write("late", { "src/dates.txt": "one\n" })
      yield* plant(".env", `${line}\n`)
      expect(yield* refused(handOver("late"))).toMatchObject({ rule: "secret", says: "line 1 of .env has what looks like a token of GitHub" })
    }).pipe(Effect.provide(team({ "config/test.env": `${line}\n` }, withInventory))), 60_000)

  it.effect("is found in a repository that a role made or cloned inside of its folder, also when it was added", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      const { git } = yield* Computer
      const folder = yield* folderOf
      const found = Effect.map(secretsOfFolder(folder, { base: "main", testKeys: "config/test.env" }), (all) => all.map(({ line, path }) => `${path}:${line}`).sort())
      yield* git("init", "--quiet", `${folder}/other`)
      yield* git("init", "--quiet", `${folder}/other/deep`)
      yield* git("init", "--quiet", `${folder}/kept/tool`)
      yield* plant("other/.gitignore", ".env\nmodules/\n")
      yield* plant("other/.env", `# one\n${line}`)
      // Another repository has another declared file, or none
      yield* plant("other/config/test.env", line)
      yield* plant("other/deep/a.txt", line)
      yield* plant("kept/tool/.env.production", line)
      const all = ["kept/tool/.env.production:1", "other/.env:2", "other/config/test.env:1", "other/deep/a.txt:1"]
      expect(yield* found).toEqual(all)
      yield* git("-C", `${folder}/other`, "add", "config/test.env")
      yield* git("-C", `${folder}/other`, "commit", "--quiet", "-m", "One")
      yield* git("-C", folder, "add", "other")
      expect(yield* found).toEqual(all)
      yield* git("-C", folder, "commit", "--quiet", "-m", "With another one inside")
      expect(yield* found).toEqual(all)
      // What was installed there is left out, as in the folder itself
      const files = yield* Files
      yield* Effect.forEach(Array.from({ length: 2001 }, (_, at) => at), (at) => files.write(`${folder}/other/modules/${at}.txt`, line), { concurrency: 20, discard: true })
      expect(yield* found).toEqual(all)
    }).pipe(Effect.provide(team())), 60_000)

  it.effect("is found in what waits to be committed, and in another branch", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      const { git } = yield* Computer
      const folder = yield* folderOf
      const found = Effect.map(secretsOfFolder(folder, { base: "main", testKeys: null }), (all) => all.map(({ path }) => path).sort())
      yield* plant("staged.txt", line)
      yield* git("-C", folder, "add", "staged.txt")
      expect(yield* found).toEqual(["staged.txt"])
      yield* git("-C", folder, "reset", "--quiet", "--hard")
      yield* git("-C", folder, "checkout", "--quiet", "-b", "another")
      yield* plant("branch.txt", line)
      yield* git("-C", folder, "add", "branch.txt")
      yield* git("-C", folder, "commit", "--quiet", "-m", "Apart")
      yield* git("-C", folder, "checkout", "--quiet", "-")
      expect(yield* found).toEqual(["branch.txt"])
    }).pipe(Effect.provide(team())), 60_000)

  it.effect("is found beside a file of which git would print too much", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      const { git } = yield* Computer
      const folder = yield* folderOf
      const found = Effect.map(secretsOfFolder(folder, { base: "main", testKeys: null }), (all) => all.map(({ path }) => path).sort())
      yield* plant("big.txt", `the token of nobody ${"and ".repeat(250_000)}\n`.repeat(68))
      yield* plant("small.txt", line)
      expect(yield* found).toEqual(["small.txt"])
      yield* git("-C", folder, "add", ".")
      yield* git("-C", folder, "commit", "--quiet", "-m", "Big")
      expect(yield* found).toEqual(["small.txt"])
      const commit = yield* git("-C", folder, "rev-parse", "HEAD")
      expect(yield* secretsOfCommit(folder, commit, null)).toMatchObject([{ path: "small.txt" }])
    }).pipe(Effect.provide(team())), 60_000)

  it.effect("is found in a line as long as a file, without taking the square of its length", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      const long = "aB3dEfGh-Zz_".repeat(80_000)
      yield* plant("made.js", `the token ${long} ${token} ${long}`)
      expect(yield* secretsOfFolder(yield* folderOf, { base: "main", testKeys: null })).toMatchObject([{ path: "made.js", line: 1, looksLike: "a token of GitHub" }])
    }).pipe(Effect.provide(team())), 60_000)

  it.effect("is not looked for among what a tool brought", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      const folder = yield* folderOf
      const { git } = yield* Computer
      expect(yield* git("-C", folder, "status", "--porcelain")).toBe("")
      const files = yield* Files
      yield* Effect.forEach(Array.from({ length: 2001 }, (_, at) => at), (at) => files.write(`${folder}/many/${at}.txt`, line), { concurrency: 20, discard: true })
      expect(yield* secretsOfFolder(folder, { base: "main", testKeys: null })).toEqual([])
    }).pipe(Effect.provide(team())), 60_000)

  it("is read from a patch where the text of a file looks like a header", () => {
    const patch = [
      "diff --git a/one.txt b/one.txt", "--- a/one.txt", "+++ b/one.txt", "@@ -1,0 +5,3 @@", "--- a/x", "+++ b/config/test.env", "+five", "+six",
      "diff --cc two.txt", "index 1,2..3", "--- a/two.txt", "+++ b/two.txt", "@@@ -1,1 -1,1 +1,2 @@@", "++both", "+ one side", "- gone"
    ].join("\n")
    expect(addedLines(patch)).toEqual([
      { path: "one.txt", line: 5, content: "++ b/config/test.env" },
      { path: "one.txt", line: 6, content: "five" },
      { path: "one.txt", line: 7, content: "six" },
      { path: "two.txt", line: 1, content: "both" },
      { path: "two.txt", line: 2, content: "one side" }
    ])
  })
})
