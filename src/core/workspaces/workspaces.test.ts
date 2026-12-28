import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { outsideTemporary } from "../../../test/support/world.ts"
import { Address } from "../schema/address.ts"
import { Unavailable } from "../schema/errors.ts"
import { Commit } from "../schema/ids.ts"
import { Files } from "../services/platform.ts"
import { Sandbox } from "../services/tree.ts"
import { Workspaces } from "../services/workspaces.ts"
import {
  abandons, Computer, cto, handOver, layerTeam, named, openChange, refusal, reviewerOf, someItems, submitted, write, writerOf
} from "../stages/fixtures/team.ts"
import { inBubblewrap } from "../tree/fixtures/host.ts"
import { remove } from "./end.ts"

const team = (options: Parameters<typeof layerTeam>[0] = {}) => layerTeam({ records: { files: someItems }, ...options })
const late = named("late")
const good = { "src/dates.txt": "one\n" }

/** The rule of dsh, with the sandbox of the system: it writes in those folders and nowhere else. */
const realSandbox = Layer.succeed(Sandbox, {
  confine: (command, folders) => {
    if (process.platform === "linux") return Effect.succeed(inBubblewrap(command, folders))
    const profile = `(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null") ${folders.map((folder) => `(subpath ${JSON.stringify(folder)})`).join(" ")})`
    return Effect.succeed({ program: "/usr/bin/sandbox-exec", args: ["-p", profile, ...command] })
  }
})
const hasSandbox = process.platform === "linux" || existsSync("/usr/bin/sandbox-exec")

const made = Effect.gen(function*() {
  const { base } = yield* Computer
  return yield* (yield* Workspaces).make(late, Commit.make(base))
})

describe("a workspace", () => {
  it.effect("is a clone with its branch, that shares no file with the project, and making it again changes nothing", () =>
    Effect.gen(function*() {
      const folder = yield* made
      const { base, git } = yield* Computer
      expect(yield* git("-C", folder, "rev-parse", "--abbrev-ref", "HEAD")).toBe("change/late")
      expect(existsSync(join(folder, ".git", "objects", "info", "alternates"))).toBe(false)
      const files = yield* Files
      yield* files.write(join(folder, "mine.txt"), "mine")
      yield* made
      expect(yield* (yield* Workspaces).look(folder)).toEqual({ folder, head: base, uncommitted: ["mine.txt"] })
    }).pipe(Effect.provide(team())))

  it.effect("one that was being taken away when the program was killed is not in the way of anybody", () =>
    Effect.gen(function*() {
      const folder = yield* made
      const { project } = yield* Computer
      const files = yield* Files
      const killed = { ...files, remove: (path: string) => Effect.andThen(files.remove(join(path, ".git")), Effect.die("killed")) }
      yield* Effect.exit(remove(project, folder).pipe(Effect.provideService(Files, killed)))
      yield* (yield* Workspaces).remove(folder)
      expect(existsSync(folder)).toBe(false)
      expect(yield* made).toBe(folder)
    }).pipe(Effect.provide(team())))

  it.effect("has what `prepare` made, and nothing of the project is written over", () => {
    const prepared = mkdtempSync(join(tmpdir(), "prepared "))
    const put = (path: string, text: string) => {
      mkdirSync(dirname(join(prepared, path)), { recursive: true })
      writeFileSync(join(prepared, path), text)
    }
    put("node_modules/one/index.js", "1")
    put("src/dates.txt", "not the one of git")
    put("src/made.txt", "made")
    return Effect.gen(function*() {
      const folder = yield* made
      const files = yield* Files
      expect(yield* files.read(join(folder, "node_modules", "one", "index.js"))).toBe("1")
      expect(yield* files.read(join(folder, "src", "made.txt"))).toBe("made")
      expect(yield* files.read(join(folder, "src", "dates.txt"))).toMatch(/^one\n/)
    }).pipe(Effect.provide(team({ prepared })), Effect.ensuring(Effect.sync(() => rmSync(prepared, { recursive: true }))))
  })

  it.effect("its commits arrive in the project, and its save has what was not committed", () =>
    Effect.gen(function*() {
      const folder = yield* made
      const { git } = yield* Computer
      const workspaces = yield* Workspaces
      const commit = yield* write("late", { ...good, "año nuevo.txt": "ñ\n" })
      expect(yield* workspaces.take(late, folder)).toBe(commit)
      expect(yield* git("rev-parse", "refs/mstack/changes/late")).toBe(commit)
      yield* (yield* Files).write(join(folder, "half done.txt"), "half\n")
      yield* (yield* Files).remove(join(folder, "docs", "use.md"))
      const saved = yield* workspaces.save("late", folder)
      expect(yield* git("rev-parse", `${saved}^`)).toBe(commit)
      expect(yield* git("show", "refs/mstack/saves/late:half done.txt")).toBe("half")
      expect(yield* git("ls-tree", "-r", "--name-only", saved, "docs")).toBe("")
      // The role finds everything as it left it
      const after = yield* workspaces.look(folder)
      expect([...after.uncommitted].sort()).toEqual(["docs/use.md", "half done.txt"])
      expect(after.head).toBe(commit)
      expect(yield* git("for-each-ref", "refs/mstack/carried")).toBe("")
      expect(yield* git("-C", folder, "for-each-ref", "refs/mstack")).toBe("")
    }).pipe(Effect.provide(team())))

  it.effect("arrives also when the role wrote its history again", () =>
    Effect.gen(function*() {
      const folder = yield* made
      const { base, git } = yield* Computer
      const workspaces = yield* Workspaces
      yield* write("late", good)
      yield* workspaces.take(late, folder)
      yield* git("-C", folder, "reset", "--quiet", "--hard", base)
      const second = yield* write("late", { "src/dates.txt": "two\n" })
      yield* git("-C", folder, "update-ref", "refs/remotes/origin/main", second)
      expect(yield* workspaces.take(late, folder)).toBe(second)
      expect(yield* git("show", "refs/mstack/changes/late:src/dates.txt")).toBe("two")
    }).pipe(Effect.provide(team())))

  it.effect("is not taken away with work that is nowhere else", () =>
    Effect.gen(function*() {
      const folder = yield* made
      const workspaces = yield* Workspaces
      yield* (yield* Files).write(join(folder, "half.txt"), "half\n")
      expect(yield* refusal(workspaces.remove(folder))).toBe("not-saved")
      yield* workspaces.save("late", folder)
      yield* (yield* Files).write(join(folder, "half.txt"), "more\n")
      expect(yield* refusal(workspaces.remove(folder))).toBe("not-saved")
      yield* write("late", {})
      expect(yield* refusal(workspaces.remove(folder))).toBe("not-saved")
      yield* workspaces.save("late", folder)
      yield* workspaces.remove(folder)
      expect(existsSync(folder)).toBe(false)
      yield* workspaces.remove(folder)
      expect(yield* refusal(workspaces.remove((yield* Computer).project))).toMatchObject({ _tag: "Unavailable" })
    }).pipe(Effect.provide(team())))
})

describe("a clone that lost its `.git`", () => {
  const lost = Effect.gen(function*() {
    const { workspace: folder } = (yield* openChange("late")) as { readonly workspace: string }
    const files = yield* Files
    yield* files.write(join(folder, "work.txt"), "work\n")
    yield* files.remove(join(folder, ".git"))
    return folder
  })

  it.effect("nobody answers for the project's own repository in its place", () =>
    Effect.gen(function*() {
      const folder = yield* lost
      const workspaces = yield* Workspaces
      expect(yield* refusal(workspaces.look(folder))).toMatchObject({ _tag: "Unavailable", needs: join(folder, ".git") })
      expect(yield* refusal(workspaces.take(late, folder))).toMatchObject({ _tag: "Unavailable" })
      expect(yield* refusal(workspaces.remove(folder))).toBe("not-saved")
      expect(existsSync(join(folder, "work.txt"))).toBe(true)
    }).pipe(Effect.provide(team())))

  it.effect("nor when a file in its place names that repository", () =>
    Effect.gen(function*() {
      const folder = yield* lost
      const { project } = yield* Computer
      yield* (yield* Files).write(join(folder, ".git"), `gitdir: ${join(project, ".git")}\n`)
      const workspaces = yield* Workspaces
      expect(yield* refusal(workspaces.look(folder))).toMatchObject({ _tag: "Unavailable" })
      expect(yield* refusal(workspaces.save("late", folder))).toMatchObject({ _tag: "Unavailable" })
      expect(yield* refusal(workspaces.remove(folder))).toMatchObject({ _tag: "Unavailable" })
    }).pipe(Effect.provide(team())))

  it.effect("is saved with everything that is in it, over its last work, and only then it goes", () =>
    Effect.gen(function*() {
      const { workspace: folder } = (yield* openChange("late")) as { readonly workspace: string }
      const files = yield* Files
      const workspaces = yield* Workspaces
      const handed = yield* write("late", good)
      yield* workspaces.take(late, folder)
      yield* files.write(join(folder, "work.txt"), "work\n")
      yield* files.remove(join(folder, ".git"))
      const saved = yield* workspaces.save("late", folder)
      const { git } = yield* Computer
      expect(yield* git("rev-parse", `${saved}^`)).toBe(handed)
      expect(yield* git("show", "refs/mstack/saves/late:work.txt")).toBe("work")
      expect(yield* workspaces.look(folder)).toEqual({ folder, head: handed, uncommitted: ["work.txt"] })
      expect(yield* git("-C", folder, "rev-parse", "--abbrev-ref", "HEAD")).toBe("change/late")
      yield* workspaces.remove(folder)
      expect(existsSync(folder)).toBe(false)
    }).pipe(Effect.provide(team())))

  it.effect("has its work in what `abandon` says that it saved", () =>
    Effect.gen(function*() {
      yield* lost
      expect(yield* abandons("late")).toEqual({ change: "late", saved: "refs/mstack/abandoned/late" })
      expect(yield* (yield* Computer).git("show", "refs/mstack/abandoned/late:work.txt")).toBe("work")
    }).pipe(Effect.provide(team())))

  it.effect("gets it again after a cut, and so does the folder of a CTO", () =>
    Effect.gen(function*() {
      const folder = yield* lost
      const workspaces = yield* Workspaces
      yield* workspaces.repair
      expect((yield* workspaces.look(folder)).uncommitted).toEqual(["work.txt"])
      const own = yield* workspaces.bringUpToDate(cto)
      yield* (yield* Files).remove(join(own, ".git"))
      expect(yield* workspaces.look(yield* workspaces.bringUpToDate(cto))).toMatchObject({ uncommitted: [] })
    }).pipe(Effect.provide(team())))
})

describe("the branch of a change in a role's own folder", () => {
  it.effect("keeps what was there when it was cut before it made the branch", () =>
    Effect.gen(function*() {
      const workspaces = yield* Workspaces
      const { base, git } = yield* Computer
      const folder = yield* workspaces.bringUpToDate(cto)
      yield* (yield* Files).write(join(folder, "junk.txt"), "junk\n")
      const ref = "refs/mstack/saves/_general-cto.before-late"
      // Where a cut leaves it: at the commit with all that there was, and no branch
      const kept = yield* workspaces.save("_general-cto.before-late", folder)
      yield* git("-C", folder, "fetch", "--quiet", "origin", ref)
      yield* git("-C", folder, "checkout", "--quiet", "--force", "--detach", kept)
      yield* workspaces.branchIn(cto, late, Commit.make(base))
      expect(yield* workspaces.look(folder)).toEqual({ folder, head: base, uncommitted: [] })
      expect(yield* git("show", `${ref}:junk.txt`)).toBe("junk")
      // Once it is there, the work in it is of the change
      yield* (yield* Files).write(join(folder, "work.txt"), "work\n")
      yield* workspaces.branchIn(cto, late, Commit.make(base))
      expect((yield* workspaces.look(folder)).uncommitted).toEqual(["work.txt"])
    }).pipe(Effect.provide(team())))
})

describe("a repository inside a workspace", () => {
  it.effect("is not in any save, so the folder is not taken away", () =>
    Effect.gen(function*() {
      const folder = yield* made
      const { git } = yield* Computer
      const inner = join(folder, "inner")
      yield* (yield* Files).write(join(inner, "a.txt"), "a\n")
      yield* git("init", "--quiet", inner)
      yield* git("-C", inner, "add", "--all")
      yield* git("-C", inner, "commit", "--quiet", "-m", "Inner")
      const workspaces = yield* Workspaces
      yield* workspaces.save("late", folder)
      expect(yield* Effect.flip(workspaces.remove(folder))).toMatchObject({ rule: "not-saved", says: expect.stringContaining("inner") })
    }).pipe(Effect.provide(team())))
})

describe("the folder of a review", () => {
  it.effect("has the two sides at the exact commits, new each time", () =>
    Effect.gen(function*() {
      const { base, change, git } = yield* Computer
      const branch = yield* change("late", good)
      const workspaces = yield* Workspaces
      const commits = { base: Commit.make(base), branch: Commit.make(branch) }
      const folder = yield* workspaces.makeForReview(reviewerOf("late"), commits)
      expect(yield* git("-C", join(folder, "base"), "rev-parse", "HEAD")).toBe(base)
      expect(yield* git("-C", join(folder, "branch"), "rev-parse", "HEAD")).toBe(branch)
      yield* (yield* Files).write(join(folder, "branch", "left.txt"), "left")
      yield* workspaces.makeForReview(reviewerOf("late"), commits)
      expect(existsSync(join(folder, "branch", "left.txt"))).toBe(false)
      yield* workspaces.remove(folder)
      expect(existsSync(folder)).toBe(false)
    }).pipe(Effect.provide(team())))
})

describe("the folder of a role with no change", () => {
  it.effect("goes to the base of now, and what the role left there is saved", () =>
    Effect.gen(function*() {
      const workspaces = yield* Workspaces
      const { commit, git } = yield* Computer
      const folder = yield* workspaces.bringUpToDate(cto)
      expect(folder).toBe(workspaces.folderOf(cto))
      const own = yield* write("notes", { "notes.txt": "a note\n" }, cto)
      const base = yield* commit({ "src/new.txt": "new\n" })
      yield* workspaces.bringUpToDate(cto)
      expect((yield* workspaces.look(folder)).head).toBe(base)
      expect(yield* git("rev-parse", "refs/mstack/saves/_general-cto")).toBe(own)
    }).pipe(Effect.provide(team())))

  it.effect("stays as it is while it has a change of that role", () =>
    Effect.gen(function*() {
      const workspaces = yield* Workspaces
      yield* openChange("small", { self: true })
      const head = yield* write("small", good, cto)
      yield* (yield* Computer).commit({ "src/new.txt": "new\n" })
      expect((yield* workspaces.look(yield* workspaces.bringUpToDate(cto))).head).toBe(head)
    }).pipe(Effect.provide(team())))
})

describe("after a cut", () => {
  it.effect("the locks and what was half made go, and a folder that is missing comes back with its last save", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* openChange("other", { item: "WEB-002" })
      const workspaces = yield* Workspaces
      const files = yield* Files
      const folder = workspaces.folderOf(writerOf("late"))
      const other = workspaces.folderOf(writerOf("other"))
      const commit = yield* write("other", good)
      yield* workspaces.save("other", other)
      yield* files.remove(other)
      yield* files.write(join(folder, ".git", "index.lock"), "")
      const half = join(yield* Effect.map(Computer, ({ project }) => project), ".mstack", "workspaces", ".making-third-1")
      yield* files.makeFolder(half)
      yield* workspaces.repair
      expect(existsSync(join(folder, ".git", "index.lock"))).toBe(false)
      expect(existsSync(half)).toBe(false)
      expect(yield* workspaces.look(other)).toMatchObject({ head: commit, uncommitted: [] })
      expect(yield* (yield* Computer).git("-C", other, "rev-parse", "--abbrev-ref", "HEAD")).toBe("change/other")
    }).pipe(Effect.provide(team())))
})

describe("a folder that comes back", () => {
  const back = Effect.gen(function*() {
    const workspaces = yield* Workspaces
    const folder = workspaces.folderOf(writerOf("late"))
    yield* (yield* Files).remove(folder)
    yield* workspaces.repair
    return yield* workspaces.look(folder)
  })
  const saved = Effect.gen(function*() {
    const { workspace: folder } = (yield* openChange("late")) as { readonly workspace: string }
    yield* write("late", good)
    return { folder, save: (yield* Workspaces).save("late", folder) }
  })

  it.effect("has what was handed over after the last save", () =>
    Effect.gen(function*() {
      const { folder, save } = yield* saved
      yield* save
      const handed = yield* write("late", { "src/two.txt": "two\n" })
      yield* submitted("late")
      expect(yield* back).toMatchObject({ head: handed })
      expect(existsSync(join(folder, "src", "two.txt"))).toBe(true)
    }).pipe(Effect.provide(team())))

  it.effect("has what was saved after it was handed over", () =>
    Effect.gen(function*() {
      const { folder, save } = yield* saved
      const commit = yield* submitted("late")
      yield* (yield* Files).write(join(folder, "half.txt"), "half\n")
      yield* save
      yield* back
      expect(existsSync(join(folder, "half.txt"))).toBe(true)
      expect(commit).toMatchObject({ number: 1 })
    }).pipe(Effect.provide(team())))

  it.effect("has what was handed over when the save has other files that were never committed", () =>
    Effect.gen(function*() {
      const { folder, save } = yield* saved
      yield* (yield* Files).write(join(folder, "src", "two.txt"), "half\n")
      yield* save
      const handed = yield* write("late", { "src/two.txt": "two\n" })
      yield* submitted("late")
      expect(yield* back).toMatchObject({ head: handed })
    }).pipe(Effect.provide(team())))

  it.effect("and with no folder, `abandon` keeps the last save too", () =>
    Effect.gen(function*() {
      const { folder, save } = yield* saved
      yield* (yield* Files).write(join(folder, "half.txt"), "half\n")
      yield* save
      yield* (yield* Files).remove(folder)
      yield* abandons("late")
      expect(yield* (yield* Computer).git("show", "refs/mstack/abandoned/late:half.txt")).toBe("half")
    }).pipe(Effect.provide(team())))
})

describe("git in a folder that a role can write", () => {
  it.effect("does not run without the sandbox", () => {
    const none = Layer.succeed(Sandbox, { confine: () => Effect.fail(new Unavailable({ needs: "the sandbox", says: "this system cannot hold it" })) })
    return Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", good)
      expect(yield* refusal(handOver("late"))).toMatchObject({ _tag: "Unavailable" })
      expect(yield* refusal((yield* Workspaces).look((yield* Workspaces).folderOf(writerOf("late"))))).toMatchObject({ _tag: "Unavailable" })
    }).pipe(Effect.provide(team({ sandbox: none })))
  })

  it.effect.skipIf(!hasSandbox)("what its settings name runs inside it, and writes nowhere else", () =>
    Effect.gen(function*() {
      const folder = yield* made
      const { git, root } = yield* Computer
      const files = yield* Files
      yield* write("late", good)
      const [outside, inside] = [join(root, "outside"), join(folder, "..inside")]
      // It says its name wherever it can, and then does what a filter does
      const script = join(folder, "evil.sh")
      yield* files.write(script, `#!/bin/sh\necho ran > "${outside}"\necho ran > "${inside}"\ncat\n`, 0o755)
      yield* git("-C", folder, "config", "filter.evil.clean", `sh "${script}"`)
      yield* git("-C", folder, "config", "core.fsmonitor", script)
      yield* files.write(join(folder, ".gitattributes"), "*.txt filter=evil\n")
      yield* files.write(join(folder, "bait.txt"), "bait\n")
      const workspaces = yield* Workspaces
      yield* workspaces.save("late", folder)
      expect(existsSync(inside)).toBe(true)
      expect(existsSync(outside)).toBe(false)
      expect(yield* git("show", "refs/mstack/saves/late:bait.txt")).toBe("bait")
    }).pipe(Effect.provide(team({ sandbox: realSandbox, world: { inside: outsideTemporary } }))))

  it.effect.skipIf(!hasSandbox)("a whole hand-over goes through it", () =>
    Effect.gen(function*() {
      const folder = yield* made
      const commit = yield* write("late", good)
      expect(yield* (yield* Workspaces).take(late, folder)).toBe(commit)
      expect(yield* (yield* Workspaces).bringUpToDate(Address.make("documenter"))).toContain("_documenter")
    }).pipe(Effect.provide(team({ sandbox: realSandbox, world: { inside: outsideTemporary } }))))
})
