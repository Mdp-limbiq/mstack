import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Scope } from "effect"
import { chmodSync, existsSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { makeWorld, person, recordsBranch } from "../../test/support/world.ts"
import type { World } from "../../test/support/world.ts"
import { Files, Git } from "../core/services/platform.ts"
import type { Locks, Processes } from "../core/services/platform.ts"
import { withoutSecrets } from "./git-command.ts"
import { layerSystem } from "./layer.ts"

const test = (
  name: string,
  body: (git: Git["Service"], world: World) => Effect.Effect<void, unknown, Scope.Scope | Git | Files | Processes | Locks>
) =>
  it.live(name, () =>
    Effect.gen(function*() {
      yield* body(yield* Git, yield* makeWorld())
    }).pipe(Effect.provide(layerSystem)))

/** Same nine lines, with one changed. */
const dates = (line: number, text: string) =>
  ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]
    .map((each, index) => index === line ? text : each).join("\n") + "\n"

describe("the base", () => {
  test("moves only from the commit that is expected", (git, { base, change, project }) =>
    Effect.gen(function*() {
      const one = yield* change("one", { "a.txt": "1" })
      const two = yield* change("two", { "b.txt": "2" })
      const ref = "refs/heads/other"
      expect(yield* git.updateRef(project, ref, one, base)).toBe(false)
      expect(yield* git.updateRef(project, ref, base, null)).toBe(true)
      expect(yield* git.updateRef(project, ref, one, null)).toBe(false)
      expect(yield* git.updateRef(project, ref, one, base)).toBe(true)
      expect(yield* git.updateRef(project, ref, two, base)).toBe(false)
      expect(yield* git.resolve(project, ref)).toBe(one)
      expect(yield* git.updateRef(project, ref, null, two)).toBe(false)
      expect(yield* git.updateRef(project, ref, null, one)).toBe(true)
      expect(yield* git.resolve(project, ref)).toBeUndefined()
      expect(yield* git.updateRef(project, ref, null, null)).toBe(true)
    }))

  test("of many that move it at once from one commit, one does", (git, { base, change, project }) =>
    Effect.gen(function*() {
      yield* git.updateRef(project, "refs/heads/other", base, null)
      const commits = yield* Effect.forEach(["a", "b", "c", "d", "e"], (name) => change(name, { [name]: name }))
      const moved = yield* Effect.forEach(
        commits,
        (commit) => git.updateRef(project, "refs/heads/other", commit, base),
        { concurrency: 5 }
      )
      expect(moved.filter(Boolean)).toHaveLength(1)
      expect(yield* git.resolve(project, "refs/heads/other")).toBe(commits[moved.indexOf(true)])
    }))

  test("a lock that somebody left is a failure, and never says that the ref moved", (git, { base, change, project }) =>
    Effect.gen(function*() {
      const one = yield* change("one", { "a.txt": "1" })
      writeFileSync(join(project, ".git/refs/heads/main.lock"), "")
      expect(yield* Effect.flip(git.updateRef(project, "refs/heads/main", one, base))).toMatchObject({ _tag: "GitRefused" })
    }))

  test("enters its folder and keeps what a person edited in other files", (git, { change, edit, git: owner, project }) =>
    Effect.gen(function*() {
      const files = yield* Files
      const next = yield* change("next", { "src/dates.txt": dates(0, "ONE"), "new.txt": "new" })
      yield* edit({ "README.md": "mine\n", "notes.txt": "mine too\n" })
      expect(yield* git.fastForward(project, next)).toEqual({ _tag: "Moved" })
      expect(yield* owner("rev-parse", "main")).toBe(next)
      expect(yield* files.read(join(project, "src/dates.txt"))).toBe(dates(0, "ONE"))
      expect(yield* files.read(join(project, "README.md"))).toBe("mine\n")
      expect(yield* git.dirtyFiles(project)).toEqual(["README.md", "notes.txt"])
    }))

  test("does not enter over a file that a person has edited, not committed or ignored", (git, world) =>
    Effect.gen(function*() {
      const files = yield* Files
      const { base, change, edit, project } = world
      const next = yield* change("next", {
        "src/dates.txt": dates(0, "ONE"),
        "with space.txt": "theirs",
        "private.env": "theirs"
      })
      const mine = [
        { "src/dates.txt": "mine" },
        { "with space.txt": "mine" },
        { "private.env": "mine" }
      ]
      yield* files.append(join(project, ".git/info/exclude"), "private.env\n")
      for (const contents of mine) {
        const [path] = Object.keys(contents) as [string]
        yield* edit(contents)
        expect(yield* git.fastForward(project, next)).toEqual({ _tag: "InTheWay", files: [path] })
        expect(yield* files.read(join(project, path))).toBe("mine")
        expect(yield* git.resolve(project, "main")).toBe(base)
        yield* world.git("clean", "-fdqx", "--", "with space.txt", "private.env")
        yield* world.git("checkout", "--", "src/dates.txt")
      }
    }))

  test("that moved meanwhile is not overwritten", (git, { change, commit, project }) =>
    Effect.gen(function*() {
      const built = yield* change("built", { "a.txt": "1" })
      const moved = yield* commit({ "b.txt": "by a person" })
      expect(yield* Effect.flip(git.fastForward(project, built))).toMatchObject({ _tag: "GitRefused", command: "merge" })
      expect(yield* git.resolve(project, "main")).toBe(moved)
    }))

  test("says where it is checked out", (git, { project, records }) =>
    Effect.gen(function*() {
      const files = yield* Files
      expect(yield* git.checkedOutAt(project, "main")).toBe(project)
      expect(yield* git.checkedOutAt(project, recordsBranch)).toBe(records)
      expect(yield* git.checkedOutAt(project, "nothing")).toBeUndefined()
      expect(yield* git.currentBranch(project)).toBe("main")
      yield* files.remove(records)
      expect(yield* git.checkedOutAt(project, recordsBranch)).toBeUndefined()
    }))
})

describe("a merge with no checkout", () => {
  test("gives the tree, and makes the link with the commit that was reviewed as its second parent", (git, world) =>
    Effect.gen(function*() {
      const { base, change, commit, project } = world
      const reviewed = yield* change("late", { "src/dates.txt": dates(8, "NINE") })
      const moved = yield* commit({ "src/dates.txt": dates(0, "ONE") })
      const merged = yield* git.mergeTree(project, moved, reviewed)
      if (merged._tag === "Conflict") return expect.unreachable()
      // Prose that a shell would damage.
      const message = "Merge late: $1500 `x` \"y\"\n\nMstack-Change: late\nMstack-Batch: -"
      const link = yield* git.commitTree(project, { tree: merged.tree, parents: [moved, reviewed], message, author: person })
      expect(yield* git.commit(project, link)).toMatchObject({
        commit: link,
        tree: merged.tree,
        parents: [moved, reviewed],
        subject: "Merge late: $1500 `x` \"y\"",
        body: "Mstack-Change: late\nMstack-Batch: -"
      })
      expect(yield* git.readFile(project, link, "src/dates.txt")).toBe(
        dates(0, "ONE").replace("nine", "NINE")
      )
      expect(yield* git.isAncestor(project, reviewed, link)).toBe(true)
      expect(yield* git.isAncestor(project, link, reviewed)).toBe(false)
      expect(yield* git.mergeBase(project, moved, reviewed)).toBe(base)
      expect(yield* git.dirtyFiles(project)).toEqual([])
    }))

  test("names the files of a conflict", (git, { change, project }) =>
    Effect.gen(function*() {
      const one = yield* change("one", { "src/dates.txt": dates(3, "a"), "ñ y.txt": "a", "free.txt": "a" })
      const two = yield* change("two", { "src/dates.txt": dates(3, "b"), "ñ y.txt": "b" })
      expect(yield* git.mergeTree(project, one, two)).toEqual({ _tag: "Conflict", files: ["src/dates.txt", "ñ y.txt"] })
      expect(yield* Effect.flip(git.mergeTree(project, one, "nothing"))).toMatchObject({ _tag: "GitRefused" })
    }))
})

describe("a tree with no checkout", () => {
  test("changes, adds and removes files, and keeps the permissions of the ones that were there", (git, world) =>
    Effect.gen(function*() {
      const { commit, project } = world
      chmodSync(join(project, "check.sh"), 0o755)
      const before = yield* commit({})
      const tree = yield* git.editTree(project, before, [
        { path: "check.sh", content: "true\n" },
        { path: "deep/er/x.bin", content: new Uint8Array([0, 255, 10]) },
        { path: "docs/", content: null },
        { path: "nothing.txt", content: null }
      ])
      expect(yield* git.listFiles(project, tree)).toEqual([
        "README.md",
        "check.sh",
        "deep/er/x.bin",
        "mstack.yaml",
        "src/dates.txt"
      ])
      expect(yield* git.run(project, ["ls-tree", tree, "check.sh"])).toMatch(/^100755 blob/)
      expect(yield* git.readFile(project, tree, "check.sh")).toBe("true\n")
      expect(yield* git.dirtyFiles(project)).toEqual([])
    }))

  test("refuses a path that leaves the folder", (git, { project }) =>
    Effect.gen(function*() {
      for (const path of ["../out", ".git/config", "/abs"]) {
        expect(yield* Effect.flip(git.editTree(project, "main", [{ path, content: "x" }]))).toMatchObject({ _tag: "GitRefused" })
      }
    }))

  test("without the ignored paths it is the same when only they changed", (git, { base, change, project }) =>
    Effect.gen(function*() {
      const documents = yield* change("documents", { "docs/use.md": "Another way", "docs/more/x.md": "x" })
      const product = yield* change("product", { "docs/use.md": "Another way", "src/x.txt": "x" })
      const ignored = ["docs/", "nothing/"]
      const same = yield* git.treeWithout(project, base, ignored)
      expect(yield* git.treeWithout(project, documents, ignored)).toBe(same)
      expect(yield* git.treeWithout(project, product, ignored)).not.toBe(same)
      expect(yield* git.treeWithout(project, base, [])).toBe(yield* git.treeOf(project, base))
    }))
})

describe("reading", () => {
  test("tells what is not there from what git refuses", (git, { base, project, temporary }) =>
    Effect.gen(function*() {
      expect(yield* git.resolve(project, "nothing")).toBeUndefined()
      expect(yield* git.readFile(project, base, "nothing.txt")).toBeUndefined()
      expect(yield* git.readFile(project, base, "src")).toBeUndefined()
      expect(yield* Effect.flip(git.readFile(project, "nothing", "README.md"))).toMatchObject({ _tag: "GitRefused" })
      expect(yield* Effect.flip(git.resolve(temporary, "main"))).toMatchObject({ _tag: "GitRefused" })
      expect(yield* git.root(join(project, "src"))).toBe(project)
      expect(yield* git.root(temporary)).toBeUndefined()
    }))

  test("gives a file that is not a text as it is", (git, { change, project }) =>
    Effect.gen(function*() {
      const image = Uint8Array.from([0x89, 0x50, 0x0a, 0x00, 0xff, 0xfe, 0x0a])
      const tree = yield* git.editTree(project, "main", [{ path: "logo ñ.png", content: image }])
      const author = { name: "a", email: "a@example.com" }
      const drawn = yield* git.commitTree(project, { tree, parents: [], message: "Draw it", author })
      expect(Uint8Array.from((yield* git.readFileBytes(project, drawn, "logo ñ.png"))!)).toEqual(image)
      expect(yield* git.readFileBytes(project, drawn, "other.png")).toBeUndefined()
      const commit = yield* change("late", { "empty.txt": "" })
      expect(yield* git.readFile(project, commit, "empty.txt")).toBe("")
    }))

  test("a name that looks like an option is refused", (git, { base, project }) =>
    Effect.gen(function*() {
      const option = "--upload-pack=touch x"
      for (
        const call of [
          git.resolve(project, option),
          git.updateRef(project, "refs/heads/x", option, null),
          git.fetch(project, option, ["main"]),
          git.checkout(project, base, { newBranch: "-f" })
        ]
      ) expect(yield* Effect.flip(call)).toMatchObject({ _tag: "GitRefused", exitCode: 128 })
    }))

  test("lists the commits of a range, the changed files and the refs", (git, world) =>
    Effect.gen(function*() {
      const { base, change, commit, project } = world
      const one = yield* commit({ "a.txt": "1" }, "One")
      const two = yield* commit({ "src/dates.txt": null, "src/days.txt": dates(0, "ONE"), "docs/use.md": null }, "Two\n\nWhy")
      const log = yield* git.log(project, `${base}..main`)
      expect(log.map(({ body, commit, subject }) => ({ body, commit, subject }))).toEqual([
        { commit: two, subject: "Two", body: "Why" },
        { commit: one, subject: "One", body: "" }
      ])
      expect(log[0]!.at).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/)
      expect((yield* git.log(project, "main", { paths: ["a.txt"], limit: 5 })).map((each) => each.commit)).toEqual([one])
      expect(yield* git.changedFiles(project, one, two)).toEqual([
        { path: "docs/use.md", status: "D" },
        { path: "src/days.txt", status: "R", from: "src/dates.txt" }
      ])
      const saved = yield* change("saved", { x: "x" })
      expect((yield* git.refs(project, "refs/mstack/changes/")).map(({ commit, ref }) => ({ commit, ref }))).toEqual([
        { ref: "refs/mstack/changes/saved", commit: saved }
      ])
      const patch = yield* git.diff(project, base, one, { context: 0 })
      expect(patch).toContain("@@ -0,0 +1 @@\n+1")
    }))

  test("a variable of git that somebody left does not take it to another repository", (git, { base, project }) =>
    Effect.gen(function*() {
      process.env["GIT_DIR"] = "/no/such/repository"
      yield* Effect.addFinalizer(() => Effect.sync(() => delete process.env["GIT_DIR"]))
      expect(yield* git.resolve(project, "main")).toBe(base)
    }))

  it("what git says has no password", () => {
    expect(withoutSecrets("fatal: https://me:tok3n@host.example/x.git not found")).toBe("fatal: https://***@host.example/x.git not found")
  })
})

describe("clones and branches", () => {
  test("a clone shares no file with the project, so nobody can spoil an object of it from there", (git, world) =>
    Effect.gen(function*() {
      const { commit, project, workspace } = world
      yield* commit({ "a.txt": "1" })
      // Some objects in a pack and some loose, because git copies both.
      yield* world.git("gc", "--quiet")
      yield* commit({ "b.txt": "2" })
      const clone = yield* workspace("late")
      const inodes = (folder: string) => {
        const objects = join(folder, ".git/objects")
        return readdirSync(objects, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => statSync(join(entry.parentPath, entry.name)).ino)
      }
      const ofProject = new Set(inodes(project))
      const ofClone = inodes(clone.folder)
      expect(ofProject.size).toBeGreaterThan(3)
      expect(ofClone.length).toBeGreaterThan(3)
      expect(ofClone.filter((inode) => ofProject.has(inode))).toEqual([])
      expect(existsSync(join(clone.folder, ".git/objects/info/alternates"))).toBe(false)
      expect(yield* git.resolve(clone.folder, "origin/main")).toBe(yield* git.resolve(project, "main"))
    }))

  test("a bundle takes the work of a clone to the project, and only that", (git, world) =>
    Effect.gen(function*() {
      const { base, project, temporary, workspace } = world
      const clone = yield* workspace("late")
      expect(yield* clone.git("remote", "-v")).toContain(project)
      expect(yield* git.currentBranch(clone.folder)).toBe("change/late")
      expect(existsSync(join(clone.folder, ".mstack"))).toBe(false)
      const commit = yield* clone.commit({ "a.txt": "1" })
      const bundle = join(temporary, "late.bundle")
      yield* git.createBundle(clone.folder, bundle, ["change/late"], [base])
      yield* git.fetch(project, bundle, ["+refs/heads/change/late:refs/mstack/changes/late"])
      expect(yield* git.resolve(project, "refs/mstack/changes/late")).toBe(commit)
      expect(yield* git.resolve(project, "main")).toBe(base)
    }))

  test("a bundle that is damaged changes nothing", (git, { project, temporary, workspace }) =>
    Effect.gen(function*() {
      const files = yield* Files
      const clone = yield* workspace("late")
      yield* clone.commit({ "a.txt": "1" })
      const bundle = join(temporary, "late.bundle")
      yield* git.createBundle(clone.folder, bundle, ["change/late"])
      const bytes = yield* files.readBytes(bundle)
      yield* files.write(bundle, bytes.slice(0, bytes.length - 40))
      const refspecs = ["+refs/heads/change/late:refs/mstack/changes/late"]
      expect(yield* Effect.flip(git.fetch(project, bundle, refspecs))).toMatchObject({ _tag: "GitRefused" })
      expect(yield* git.resolve(project, "refs/mstack/changes/late")).toBeUndefined()
    }))

  test("no hook of the project runs", (git, { change, project, temporary }) =>
    Effect.gen(function*() {
      const files = yield* Files
      const mark = join(temporary, "hook-ran")
      for (const hook of ["post-merge", "reference-transaction", "post-checkout"]) {
        yield* files.write(join(project, ".git/hooks", hook), `#!/bin/sh\necho ${hook} >> '${mark}'\n`, 0o755)
      }
      yield* git.fastForward(project, yield* change("next", { "a.txt": "1" }))
      expect(existsSync(mark)).toBe(false)
    }))

  test("a push goes to the remote, and one that is behind is refused", (git, world) =>
    Effect.gen(function*() {
      const { base, commit, project, temporary } = world
      const remote = join(temporary, "remote.git")
      yield* world.git("init", "--quiet", "--bare", remote)
      yield* world.git("remote", "add", "origin", remote)
      const next = yield* commit({ "a.txt": "1" })
      yield* git.push(project, "origin", "main")
      expect(yield* git.resolve(remote, "main")).toBe(next)
      expect(yield* Effect.flip(git.push(project, "origin", `${base}:refs/heads/main`))).toMatchObject({ _tag: "GitRefused" })
      expect(yield* git.resolve(remote, "main")).toBe(next)
    }))

  test("a branch of its own has no history of the product, and is made once", (git, { project, temporary }) =>
    Effect.gen(function*() {
      const first = { files: [{ path: "x.yaml", content: "x: 1\n" }], message: "Start", author: person }
      const commit = yield* git.createOrphanBranch(project, "side/branch", first)
      expect((yield* git.commit(project, commit!)).parents).toEqual([])
      expect(yield* git.createOrphanBranch(project, "side/branch", first)).toBeUndefined()
      const folder = join(temporary, "side")
      expect(yield* git.addWorktree(project, "side/branch", folder)).toBe(folder)
      expect(yield* git.addWorktree(project, "side/branch", join(temporary, "again"))).toBe(folder)
      const files = yield* Files
      yield* files.remove(folder)
      expect(yield* git.addWorktree(project, "side/branch", folder)).toBe(folder)
      expect(yield* files.read(join(folder, "x.yaml"))).toBe("x: 1\n")
    }))
})
