import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { readdirSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Commit } from "../schema/ids.ts"
import { Files, Git, Processes } from "../services/platform.ts"
import { Tree } from "../services/tree.ts"
import { inBase, layerShop, Shop } from "./fixtures/shop.ts"
import { makeSignal } from "./fixtures/signal.ts"
import type { ShopOptions } from "./fixtures/shop.ts"
import { publish } from "./publish.ts"

const world = (name: string, options: ShopOptions, test: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.provide(layerShop(options)))) as Effect.Effect<void, unknown>)

const contents = (path: string) => Effect.gen(function*() {
  return yield* (yield* Files).readIfThere(join((yield* Shop).project, path))
})
const baseNow = Effect.flatMap(Tree, (tree) => tree.base)
const statusNow = Effect.flatMap(Shop, (shop) => shop.git("status", "--porcelain"))

/** A commit over the base that changes a file, adds one and takes one out. */
const next = Effect.gen(function*() {
  const shop = yield* Shop
  return Commit.make(yield* shop.change("next", { "src/dates.txt": "new\n", "src/added.txt": "added\n", "README.md": null }))
})

/** As if it had been written a while ago. */
const old = (path: string, seconds = 120) => Effect.sync(() => {
  const then = new Date(Date.now() - seconds * 1000)
  utimesSync(path, then, then)
})
/** The last commit of a person was before the move that was cut. */
const committedBefore = Effect.flatMap(Shop, ({ project }) => old(join(project, ".git", "COMMIT_EDITMSG"), 240))

describe("the move of the base", () => {
  world("moves the folder with it when the base is checked out", {}, Effect.gen(function*() {
    const [from, to] = [yield* baseNow, yield* next]
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* baseNow).toBe(to)
    expect(yield* contents("src/added.txt")).toBe("added\n")
    expect(yield* contents("README.md")).toBeUndefined()
    expect(yield* statusNow).toBe("")
  }))

  world("moves only the branch when nobody has it checked out", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const [from, to] = [yield* baseNow, yield* next]
    yield* shop.git("checkout", "--quiet", "-b", "of-the-owner")
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* baseNow).toBe(to)
    expect(yield* contents("src/added.txt")).toBeUndefined()
  }))

  world("says where the base is when it is not where it was expected", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const [from, to] = [yield* baseNow, yield* next]
    const other = yield* shop.commit({ "other.txt": "of the owner\n" })
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "BaseMoved", base: other })
    yield* shop.git("checkout", "--quiet", "-b", "of-the-owner")
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "BaseMoved", base: other })
    expect(yield* inBase("src/added.txt")).toBeUndefined()
  }))

  world("does not move a base that went back to an older commit, though git could go forward from there", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const from = Commit.make(yield* shop.commit({ "other.txt": "of the owner\n" }))
    const to = yield* next
    yield* shop.git("reset", "--quiet", "--hard", shop.base)
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "BaseMoved", base: shop.base })
    yield* shop.git("checkout", "--quiet", "-b", "of-the-owner")
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "BaseMoved", base: shop.base })
    expect(yield* baseNow).toBe(shop.base)
  }))

  world("keeps what a person left in other files, also in the index", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const [from, to] = [yield* baseNow, yield* next]
    yield* shop.edit({ "docs/use.md": "half written", "notes.txt": "mine", "check.sh": "exit 0\n" })
    yield* shop.git("add", "check.sh")
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* contents("docs/use.md")).toBe("half written")
    expect(yield* contents("notes.txt")).toBe("mine")
    expect(yield* contents("check.sh")).toBe("exit 0\n")
    expect(yield* contents("src/dates.txt")).toBe("new\n")
  }))

  for (const [what, path, content] of [
    ["edited", "src/dates.txt", "mine\n"],
    ["wrote", "src/added.txt", "mine\n"],
    ["deleted", "src/dates.txt", null]
  ] as const) {
    world(`touches nothing when a person ${what} a file that it changes`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const [from, to] = [yield* baseNow, yield* next]
      yield* shop.edit({ [path]: content })
      const before = yield* statusNow
      expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "InTheWay", files: [path] })
      expect(yield* baseNow).toBe(from)
      expect(yield* contents(path)).toBe(content ?? undefined)
      expect(yield* contents("README.md")).toBe("# Facturas\n")
      expect(yield* statusNow).toBe(before)
    }))
  }

  for (const flag of ["--skip-worktree", "--assume-unchanged"]) {
    for (const [what, content] of [["edited", "my local settings\n"], ["deleted", null]] as const) {
      world(`touches nothing when a person ${what} a file that git was told not to look at with ${flag}`, {}, Effect.gen(function*() {
        const shop = yield* Shop
        const [from, to] = [yield* baseNow, yield* next]
        yield* shop.git("update-index", flag, "src/dates.txt")
        yield* shop.edit({ "src/dates.txt": content })
        for (const move of [(yield* Tree).publish, (yield* Tree).finishPublish]) {
          expect(yield* move(from, to)).toEqual({ _tag: "InTheWay", files: ["src/dates.txt"] })
          expect(yield* baseNow).toBe(from)
          expect(yield* contents("src/dates.txt")).toBe(content ?? undefined)
          expect(yield* contents("README.md")).toBe("# Facturas\n")
        }
      }))
    }

    world(`moves when nobody changed what git was told not to look at with ${flag}, and an edit of another one stays`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const [from, to] = [yield* baseNow, yield* next]
      yield* shop.git("update-index", flag, "src/dates.txt", "docs/use.md")
      yield* shop.edit({ "docs/use.md": "my local settings\n" })
      expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
      expect(yield* contents("src/dates.txt")).toBe("new\n")
      expect(yield* contents("docs/use.md")).toBe("my local settings\n")
    }))
  }

  world("moves when a file that git was told not to look at was written again with the same", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const [from, to] = [yield* baseNow, yield* next]
    yield* shop.git("update-index", "--skip-worktree", "src/dates.txt")
    yield* shop.edit({ "src/dates.txt": `${yield* shop.git("show", "main:src/dates.txt")}\n` })
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* contents("src/dates.txt")).toBe("new\n")
    expect(yield* statusNow).toBe("")
  }))

  world("moves a sparse checkout, and what it leaves out is not a file that a person deleted", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const [from, to] = [yield* baseNow, yield* next]
    yield* shop.git("sparse-checkout", "set", "--no-cone", "/*", "!/src/")
    expect(yield* contents("src/dates.txt")).toBeUndefined()
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* contents("src/dates.txt")).toBeUndefined()
    expect(yield* contents("README.md")).toBeUndefined()
    expect(yield* statusNow).toBe("")
  }))

  world("stops when a person deleted a file of what their sparse checkout keeps, and told git not to look at it", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const [from, to] = [yield* baseNow, yield* next]
    yield* shop.git("sparse-checkout", "set", "src")
    yield* shop.git("update-index", "--skip-worktree", "src/dates.txt")
    yield* shop.edit({ "src/dates.txt": null })
    for (const move of [(yield* Tree).publish, (yield* Tree).finishPublish]) {
      expect(yield* move(from, to)).toEqual({ _tag: "InTheWay", files: ["src/dates.txt"] })
      expect(yield* contents("src/dates.txt")).toBeUndefined()
    }
    expect(yield* baseNow).toBe(from)
  }))
})

describe("what a person began with git and did not finish", () => {
  /** A branch of the owner that does not merge with the base, in a file that the change does not touch. */
  const conflicting = Effect.gen(function*() {
    const shop = yield* Shop
    yield* shop.git("branch", "up", yield* shop.change("up", { "docs/use.md": "of the branch\n" }))
    const from = Commit.make(yield* shop.commit({ "docs/use.md": "of the base\n" }))
    return { from, to: yield* next }
  })
  const fails = (...args: ReadonlyArray<string>) => Effect.flatMap(Shop, (shop) => Effect.flip(shop.git(...args)))

  for (const [command, state] of [["merge", "MERGE_HEAD"], ["cherry-pick", "CHERRY_PICK_HEAD"]] as const) {
    world(`stops the move, with and without its conflict: ${command}`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const tree = yield* Tree
      const { from, to } = yield* conflicting
      yield* fails(command, "up")
      const before = yield* statusNow
      expect(yield* tree.publish(from, to)).toEqual({ _tag: "InTheWay", files: ["docs/use.md"] })
      expect(yield* tree.finishPublish(from, to)).toEqual({ _tag: "InTheWay", files: ["docs/use.md"] })
      expect(yield* statusNow).toBe(before)
      yield* shop.edit({ "docs/use.md": "of the two\n" })
      yield* shop.git("add", "docs/use.md")
      expect(yield* tree.publish(from, to)).toEqual({ _tag: "InTheWay", files: [`.git/${state}`] })
      yield* shop.git(command, "--abort")
      expect(yield* tree.publish(from, to)).toEqual({ _tag: "Moved" })
    }))
  }

  world("stops the move when it is only a conflict", {}, Effect.gen(function*() {
    const shop = yield* Shop
    yield* shop.edit({ "docs/use.md": "kept apart\n" })
    yield* shop.git("stash")
    const { from, to } = yield* conflicting
    yield* fails("stash", "pop")
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "InTheWay", files: ["docs/use.md"] })
  }))

  for (const how of ["--merge", "--apply"]) {
    world(`a rebase of the base keeps its branch where it was until it ends: ${how}`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const tree = yield* Tree
      const { from, to } = yield* conflicting
      yield* fails("rebase", how, "up")
      expect(yield* tree.publish(from, to)).toEqual({ _tag: "InTheWay", files: ["docs/use.md"] })
      expect(yield* baseNow).toBe(from)
      yield* shop.edit({ "docs/use.md": "of the two\n" })
      yield* shop.git("add", "docs/use.md")
      expect(yield* tree.publish(from, to)).toEqual({ _tag: "InTheWay", files: [`.git/rebase-${how.slice(2)}`] })
      yield* shop.git("rebase", "--continue")
      expect(yield* shop.git("symbolic-ref", "HEAD")).toBe("refs/heads/main")
      expect(yield* tree.publish(from, to)).toEqual({ _tag: "BaseMoved", base: yield* baseNow })
      expect(yield* contents("docs/use.md")).toBe("of the two\n")
    }))
  }

  world("a rebase in another folder counts while that folder is there", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const tree = yield* Tree
    const { from, to } = yield* conflicting
    yield* shop.git("checkout", "--quiet", "-b", "of-the-owner")
    const other = join(shop.root, "other folder")
    yield* shop.git("worktree", "add", "--quiet", other, "main")
    yield* fails("-C", other, "rebase", "up")
    expect(yield* tree.publish(from, to)).toEqual({ _tag: "InTheWay", files: ["docs/use.md"] })
    yield* (yield* Files).remove(other)
    expect(yield* tree.publish(from, to)).toEqual({ _tag: "Moved" })
  }))
})

describe("what git ignores in the folder", () => {
  for (const [what, mine, path] of [
    ["a file", "secrets.env", "secrets.env"],
    ["a file where a folder goes", "secrets.env", "secrets.env/one.txt"],
    ["a folder where a file goes", "secrets.env/mine.txt", "secrets.env"]
  ] as const) {
    world(`is not lost when the base brings the same name: ${what}`, { files: { ".gitignore": "*.env\n" } }, Effect.gen(function*() {
      const shop = yield* Shop
      const from = yield* baseNow
      const to = Commit.make(yield* shop.change("next", { [path]: "of the change\n" }))
      yield* shop.edit({ [mine]: "of a person\n" })
      expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "InTheWay", files: [path] })
      expect(yield* contents(mine)).toBe("of a person\n")
      expect(yield* baseNow).toBe(from)
    }))
  }

  world("does not stop a file that takes the place of a folder of the project", {}, Effect.gen(function*() {
    const from = yield* baseNow
    const to = Commit.make(yield* (yield* Shop).change("next", { "src/dates.txt": null, src: "one file\n" }))
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* contents("src")).toBe("one file\n")
  }))
})

describe("a move that was cut", () => {
  /** Kills git with no warning while it writes the files of the folder: a filter of the project tells when it is there. */
  const cut = Effect.gen(function*() {
    const shop = yield* Shop
    const files = yield* Files
    const from = yield* baseNow
    const to = Commit.make(yield* shop.change("next", { "a.txt": "a\n", "src/dates.txt": "new\n", "src/last.slow": "last\n", "README.md": null }))
    const reached = yield* makeSignal("reached")
    yield* shop.git("config", "filter.slow.smudge", `${reached.say}; sleep 1000`)
    yield* files.write(join(shop.project, ".git", "info", "attributes"), "*.slow filter=slow\n")
    yield* Effect.scoped(Effect.gen(function*() {
      const processes = yield* Processes
      const running = yield* processes.start("git", ["merge", "--ff-only", "--quiet", to], { cwd: shop.project, env: shop.env, cleanEnv: true })
      yield* reached.heard
      yield* Effect.sync(() => process.kill(-running.group, "SIGKILL"))
      yield* running.exitCode
    }))
    yield* shop.git("config", "filter.slow.smudge", "cat")
    yield* committedBefore
    return { from, to, lock: join(shop.project, ".git", "index.lock") }
  })

  for (const [left, leave] of [
    ["with the lock of git still there", old],
    ["when git could take its lock away", (lock: string) => Effect.flatMap(Files, (files) => files.remove(lock))]
  ] as const) {
    world(`is finished, and what a person has in other files stays, ${left}`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const { from, lock, to } = yield* cut
      expect(yield* baseNow).toBe(from)
      expect(yield* contents("src/dates.txt")).toBe("new\n")
      yield* shop.edit({ "docs/use.md": "half written" })
      yield* leave(lock)
      expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
      expect(yield* baseNow).toBe(to)
      expect(yield* contents("a.txt")).toBe("a\n")
      expect(yield* contents("src/last.slow")).toBe("last\n")
      expect(yield* contents("README.md")).toBeUndefined()
      expect(yield* contents("docs/use.md")).toBe("half written")
      expect(yield* statusNow).toBe("M docs/use.md")
    }))
  }

  world("is not touched when a person wrote in one of its files", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const { from, lock, to } = yield* cut
    yield* shop.edit({ "src/dates.txt": "of a person\n" })
    yield* old(lock)
    const before = yield* shop.git("ls-files", "--others", "--modified", "--deleted")
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Halfway", files: ["src/dates.txt"] })
    expect(yield* contents("src/dates.txt")).toBe("of a person\n")
    expect(yield* shop.git("ls-files", "--others", "--modified", "--deleted")).toBe(before)
    expect(yield* baseNow).toBe(from)
  }))

  world("waits while the lock of git may be of somebody who is working", {}, Effect.gen(function*() {
    const { from, lock, to } = yield* cut
    const error = yield* Effect.flip((yield* Tree).finishPublish(from, to))
    expect(error).toMatchObject({ _tag: "Unavailable", needs: lock })
    expect(yield* (yield* Files).info(lock)).toBeDefined()
    expect(yield* contents("src/dates.txt")).toBe("new\n")
  }))

  for (const [what, args] of [["all that changed", ["-a"]], ["what was staged already", ["docs/use.md"]]] as const) {
    world(`leaves the index of a commit that a person is writing, of ${what}`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const tree = yield* Tree
      const [from, to] = [yield* baseNow, yield* next]
      const [reached, go] = [yield* makeSignal("reached"), yield* makeSignal("go")]
      const lock = join(shop.project, ".git", "index.lock")
      yield* shop.edit({ "docs/use.md": "of a commit" })
      yield* shop.git("add", "docs/use.md")
      yield* (yield* Files).write(join(shop.root, "editor"), `${reached.say}; ${go.hear}; echo "Of a person" > "$1"\n`)
      const writing = yield* (yield* Processes).start("git", ["commit", "--quiet", ...args], {
        cwd: shop.project,
        env: { ...shop.env, GIT_EDITOR: `sh '${join(shop.root, "editor")}'` },
        cleanEnv: true
      })
      yield* reached.heard
      yield* old(lock)
      expect(yield* tree.finishPublish(from, to)).toEqual({ _tag: "InTheWay", files: [".git/index.lock"] })
      expect(yield* (yield* Files).info(lock)).toBeDefined()
      yield* go.said
      expect(yield* writing.exitCode).toBe(0)
      expect(yield* tree.finishPublish(from, to)).toEqual({ _tag: "BaseMoved", base: yield* baseNow })
      expect(yield* statusNow).toBe("")
    }))
  }

  /** What a person did to a file that changes, over a base where it is "one\ntwo\nthree\n" and goes on with "ten". */
  const edits = [
    ["took its tail off", "one\ntwo\n"],
    ["emptied it", ""],
    ["deleted it", null],
    ["wrote something else", "one\nDOS\n"]
  ] as const
  const longer = Effect.gen(function*() {
    const shop = yield* Shop
    const from = Commit.make(yield* shop.commit({ "src/dates.txt": "one\ntwo\nthree\n", "src/gone.txt": "gone\n" }))
    const changes = { "src/dates.txt": "one\ntwo\nthree\nten\n" }
    yield* committedBefore
    return { from, changes, one: Commit.make(yield* shop.change("one", changes)), several: Commit.make(yield* shop.change("several", { ...changes, "a.txt": "a\n", "src/gone.txt": null })) }
  })

  for (const [what, content] of edits) {
    world(`that wrote nothing touches nothing of a person who ${what}`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const { from, one, several } = yield* longer
      yield* shop.edit({ "src/dates.txt": content })
      const before = yield* statusNow
      for (const to of [one, several]) {
        expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "InTheWay", files: ["src/dates.txt"] })
        expect(yield* contents("src/dates.txt")).toBe(content ?? undefined)
        expect(yield* statusNow).toBe(before)
      }
    }))

    world(`touches nothing of a person who ${what}, when another file is as the new one`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const { from, several } = yield* longer
      yield* shop.edit({ "src/dates.txt": content, "src/gone.txt": null })
      const before = yield* statusNow
      expect(yield* (yield* Tree).finishPublish(from, several)).toEqual({ _tag: "Halfway", files: ["src/dates.txt"] })
      expect(yield* contents("src/dates.txt")).toBe(content ?? undefined)
      expect(yield* statusNow).toBe(before)
    }))

    world(`touches nothing of a person who ${what}, when the lock of the index is of another git that was cut`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const { from, several } = yield* longer
      const lock = join(shop.project, ".git", "index.lock")
      yield* shop.edit({ "src/dates.txt": content })
      const before = yield* statusNow
      writeFileSync(lock, "")
      yield* old(lock)
      expect(yield* (yield* Tree).finishPublish(from, several)).toEqual({ _tag: "InTheWay", files: ["src/dates.txt"] })
      expect(yield* contents("src/dates.txt")).toBe(content ?? undefined)
      expect(yield* statusNow).toBe(before)
    }))
  }

  for (const [what, content] of edits.slice(0, 3)) {
    world(`is finished when it was git that left a file like that: ${what}`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const { from, several } = yield* longer
      const lock = join(shop.project, ".git", "index.lock")
      yield* shop.edit({ "a.txt": "a\n", "src/dates.txt": content, "src/gone.txt": null })
      writeFileSync(lock, "")
      yield* old(lock)
      expect(yield* (yield* Tree).finishPublish(from, several)).toEqual({ _tag: "Moved" })
      expect(yield* contents("src/dates.txt")).toBe("one\ntwo\nthree\nten\n")
      expect(yield* statusNow).toBe("")
    }))
  }

  world("puts back a file with brackets in its name, and not the ones that they mean to git", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const from = Commit.make(yield* shop.commit({ "src/[id].txt": "old\n", "src/i.txt": "old\n" }))
    const to = Commit.make(yield* shop.change("next", { "src/[id].txt": "new\n", "src/z.txt": "z\n" }))
    yield* shop.edit({ "src/[id].txt": "new\n", "src/i.txt": "of a person\n" })
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* contents("src/i.txt")).toBe("of a person\n")
    expect(yield* contents("src/[id].txt")).toBe("new\n")
    expect(yield* statusNow).toBe("M src/i.txt")
  }))

  for (const flag of ["--skip-worktree", "--assume-unchanged"]) {
    world(`is finished when git wrote a file that it was told not to look at with ${flag}`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const [from, to] = [yield* baseNow, yield* next]
      yield* shop.git("update-index", flag, "src/dates.txt")
      yield* shop.edit({ "README.md": null, "src/added.txt": "added\n", "src/dates.txt": "new\n" })
      expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
      expect(yield* contents("src/dates.txt")).toBe("new\n")
      expect(yield* statusNow).toBe("")
    }))
  }

  world("does not undo what a person is merging, when it is the same change", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const [from, to] = [yield* baseNow, yield* next]
    yield* shop.git("merge", "--no-ff", "--no-commit", "--quiet", to)
    const before = yield* statusNow
    expect(yield* Effect.flip((yield* Tree).finishPublish(from, to))).toMatchObject({ _tag: "Unavailable" })
    expect(yield* statusNow).toBe(before)
    yield* shop.git("commit", "--quiet", "-m", "Of a person")
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* contents("src/dates.txt")).toBe("new\n")
  }))

  world("is finished also when a person tried to commit over the lock", {}, Effect.gen(function*() {
    const { from, lock, to } = yield* cut
    yield* old(lock)
    yield* Effect.flip((yield* Shop).git("commit", "--quiet", "--allow-empty", "-m", "Of a person"))
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
  }))

  world("only says it when the base had moved already", {}, Effect.gen(function*() {
    const tree = yield* Tree
    const [from, to] = [yield* baseNow, yield* next]
    yield* tree.publish(from, to)
    yield* (yield* Shop).commit({ "later.txt": "later\n" })
    expect(yield* tree.finishPublish(from, to)).toEqual({ _tag: "Moved" })
  }))

  world("begins again when it had written nothing", {}, Effect.gen(function*() {
    const tree = yield* Tree
    const [from, to] = [yield* baseNow, yield* next]
    expect(yield* tree.finishPublish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* baseNow).toBe(to)
  }))
})

describe("a move that was cut once its files were written", () => {
  /** Kills git while it holds the locks of a ref: everything is written, and the branch did not move. */
  const cutAt = Effect.fnUntraced(function*(ref: string, contents: Readonly<Record<string, string | null>>) {
    const shop = yield* Shop
    const files = yield* Files
    const from = yield* baseNow
    const to = Commit.make(yield* shop.change("next", contents))
    const reached = yield* makeSignal("reached")
    const hook = join(shop.project, ".git", "hooks", "reference-transaction")
    yield* files.write(hook, `#!/bin/sh\nif [ "$1" = prepared ] && grep -q '${ref}'; then ${reached.say}; sleep 1000; fi\n`, 0o755)
    yield* Effect.scoped(Effect.gen(function*() {
      const running = yield* (yield* Processes).start("git", ["merge", "--ff-only", "--quiet", to], { cwd: shop.project, env: shop.env, cleanEnv: true })
      yield* reached.heard
      yield* Effect.sync(() => process.kill(-running.group, "SIGKILL"))
      yield* running.exitCode
    }))
    yield* files.remove(hook)
    yield* committedBefore
    return { from, to }
  })
  const contentsOfNext = { "a.txt": "a\n", "src/dates.txt": "new\n", "README.md": null }
  const locks = Effect.map(Shop, ({ project }) =>
    readdirSync(join(project, ".git"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".lock")).sort())
  const all = Effect.gen(function*() {
    const { project } = yield* Shop
    for (const one of yield* locks) yield* old(join(project, ".git", one))
  })

  for (const [what, changes] of [
    ["files that change, come and go", contentsOfNext],
    ["a file where a folder was", { "src/dates.txt": null, src: "one file\n" }],
    ["a folder where a file was", { "README.md": null, "README.md/one.txt": "one\n" }]
  ] as const) {
    world(`is finished, with ${what}`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const { from, to } = yield* cutAt("refs/heads/main", changes)
      expect(yield* baseNow).toBe(from)
      expect(yield* locks).toEqual(["HEAD.lock", "refs/heads/main.lock"])
      yield* shop.edit({ "docs/use.md": "half written", "check.sh": "exit 0\n" })
      yield* shop.git("add", "check.sh")
      yield* all
      expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
      expect(yield* baseNow).toBe(to)
      expect(yield* locks).toEqual([])
      expect(yield* shop.git("diff", "--name-only", "--cached")).toBe("check.sh")
      expect(yield* shop.git("diff", "--name-only")).toBe("docs/use.md")
      expect(yield* shop.git("ls-files", "--others", "--exclude-standard")).toBe("")
    }))
  }

  world("is finished when somebody took the locks away", {}, Effect.gen(function*() {
    const { project } = yield* Shop
    const { from, to } = yield* cutAt("refs/heads/main", contentsOfNext)
    for (const one of yield* locks) yield* (yield* Files).remove(join(project, ".git", one))
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* statusNow).toBe("")
  }))

  world("is finished when it was cut before that, with the lock of ORIG_HEAD", {}, Effect.gen(function*() {
    const { from, to } = yield* cutAt("ORIG_HEAD", contentsOfNext)
    expect(yield* locks).toEqual(["ORIG_HEAD.lock"])
    expect(yield* Effect.flip((yield* Tree).finishPublish(from, to))).toMatchObject({ _tag: "Unavailable" })
    expect(yield* locks).toEqual(["ORIG_HEAD.lock"])
    yield* all
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* locks).toEqual([])
    expect(yield* statusNow).toBe("")
  }))

  world("leaves no lock behind when the branch had moved", {}, Effect.gen(function*() {
    const { project } = yield* Shop
    const tree = yield* Tree
    const [from, to] = [yield* baseNow, yield* next]
    yield* tree.publish(from, to)
    writeFileSync(join(project, ".git", "HEAD.lock"), "")
    yield* all
    expect(yield* tree.finishPublish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* locks).toEqual([])
  }))

  world("is finished also with the base checked out nowhere", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const [from, to] = [yield* baseNow, yield* next]
    yield* shop.git("checkout", "--quiet", "-b", "of-the-owner")
    writeFileSync(join(shop.project, ".git", "refs", "heads", "main.lock"), `${to}\n`)
    yield* all
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* locks).toEqual([])
  }))

  world("leaves the lock of a ref that says something else", {}, Effect.gen(function*() {
    const { project } = yield* Shop
    const [from, to] = [yield* baseNow, yield* next]
    writeFileSync(join(project, ".git", "ORIG_HEAD.lock"), `${"1".repeat(40)}\n`)
    yield* all
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "InTheWay", files: [".git/ORIG_HEAD.lock"] })
    expect(yield* locks).toEqual(["ORIG_HEAD.lock"])
    expect(yield* baseNow).toBe(from)
  }))

  world("and again while it was put back: the lock of an index that is almost the one of now", {}, Effect.gen(function*() {
    const { project } = yield* Shop
    const files = yield* Files
    const index = join(project, ".git", "index")
    const before = yield* files.readBytes(index)
    const { from, to } = yield* cutAt("refs/heads/main", contentsOfNext)
    for (const one of yield* locks) yield* files.remove(join(project, ".git", one))
    writeFileSync(`${index}.lock`, before)
    yield* all
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* statusNow).toBe("")
  }))

  for (const [what, staged] of [["wrote in one of its files", false], ["staged one of its files", true]] as const) {
    world(`is not touched when a person ${what}`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const { from, to } = yield* cutAt("refs/heads/main", contentsOfNext)
      yield* all
      yield* shop.edit({ "src/dates.txt": "of a person\n" })
      if (staged) {
        yield* shop.git("add", "src/dates.txt")
        yield* shop.edit({ "src/dates.txt": "new\n" })
      }
      const before = yield* statusNow
      expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Halfway", files: ["src/dates.txt"] })
      expect(yield* statusNow).toBe(before)
      expect(yield* contents("src/dates.txt")).toBe(staged ? "new\n" : "of a person\n")
      expect(yield* baseNow).toBe(from)
    }))
  }

  world("is finished in a sparse checkout", {}, Effect.gen(function*() {
    yield* (yield* Shop).git("sparse-checkout", "set", "--no-cone", "/*", "!/src/")
    const { from, to } = yield* cutAt("refs/heads/main", contentsOfNext)
    yield* all
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* contents("a.txt")).toBe("a\n")
    expect(yield* contents("src/dates.txt")).toBeUndefined()
    expect(yield* statusNow).toBe("")
  }))

  world("leaves nothing of it in the folder when the base went elsewhere since then", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const { from, to } = yield* cutAt("refs/heads/main", contentsOfNext)
    yield* all
    for (const one of yield* locks) yield* (yield* Files).remove(join(shop.project, ".git", one))
    const other = yield* shop.git("commit-tree", `${from}^{tree}`, "-p", from, "-m", "Of a person")
    yield* shop.git("update-ref", "refs/heads/main", other)
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "BaseMoved", base: other })
    expect(yield* statusNow).toBe("")
    expect(yield* contents("a.txt")).toBeUndefined()
    expect(yield* contents("README.md")).toBe("# Facturas\n")
  }))
})

describe("a repository of its own inside the project's folder", () => {
  /** A commit that has another repository, of the person, where these paths say. The base has it at `was`. */
  const withLib = Effect.fnUntraced(function*(was: string | undefined, goes: string) {
    const shop = yield* Shop
    const from = yield* baseNow
    const link = (path: string) => shop.git("update-index", "--add", "--cacheinfo", `160000,${from},${path}`)
    const commit = Effect.fnUntraced(function*(parent: string) {
      return Commit.make(yield* shop.git("commit-tree", yield* shop.git("write-tree"), "-p", parent, "-m", "The library"))
    })
    if (was !== undefined) {
      yield* link(was)
      yield* shop.git("commit", "--quiet", "-m", "The library")
      yield* shop.git("rm", "--quiet", "--cached", was)
    }
    const base = yield* baseNow
    yield* link(goes)
    const to = yield* commit(base)
    yield* shop.git("read-tree", base)
    const lib = was ?? goes
    yield* shop.edit({ [`${lib}/mine.txt`]: "mine\n" })
    yield* shop.git("init", "--quiet", lib)
    return { from: base, to, mine: `${lib}/mine.txt` }
  })

  for (const [what, was, goes] of [
    ["that git did not track", undefined, "lib"],
    ["whose name changes only in a capital with an accent", "ñlib", "Ñlib"]
  ] as const) {
    world(`is not taken away, one ${what}`, {}, Effect.gen(function*() {
      const { from, mine, to } = yield* withLib(was, goes)
      for (const move of [(yield* Tree).publish, (yield* Tree).finishPublish]) {
        yield* Effect.exit(move(from, to))
        expect(yield* contents(mine)).toBe("mine\n")
      }
    }))
  }
})

describe("a name that changes only in its capitals", () => {
  const dates = "one\ntwo\nthree\nfour\nfive\n"
  /** The base has `src/dates.txt`, and what goes in has it as `src/Dates.txt`. */
  const renamed = Effect.fnUntraced(function*(content = dates, more: Readonly<Record<string, string>> = {}) {
    const shop = yield* Shop
    const from = Commit.make(yield* shop.commit({ "src/dates.txt": dates }))
    yield* committedBefore
    return { from, to: Commit.make(yield* shop.change("next", { "src/dates.txt": null, "src/Dates.txt": content, ...more })) }
  })
  const namesIn = Effect.map(Shop, ({ project }) => readdirSync(join(project, "src")).filter((name) => /dates/i.test(name)))

  for (const [what, content] of [["the same content", dates], ["more content", `${dates}six\n`]] as const) {
    world(`stops nothing in a clean folder: with ${what}`, {}, Effect.gen(function*() {
      const { from, to } = yield* renamed(content)
      expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
      expect(yield* namesIn).toEqual(["Dates.txt"])
      expect(yield* contents("src/Dates.txt")).toBe(content)
      expect(yield* statusNow).toBe("")
    }))

    world(`is finished when the move was cut, wherever it was: with ${what}`, {}, Effect.gen(function*() {
      const shop = yield* Shop
      const { from, to } = yield* renamed(content)
      const lock = join(shop.project, ".git", "index.lock")
      const tree = yield* Tree
      // Before it began, between the two names, and with all written
      for (const leave of [
        Effect.void,
        Effect.andThen(shop.edit({ "src/dates.txt": null }), Effect.andThen(Effect.sync(() => writeFileSync(lock, "")), old(lock))),
        Effect.andThen(shop.git("merge", "--ff-only", "--quiet", to), shop.git("update-ref", "refs/heads/main", from))
      ]) {
        yield* leave
        expect(yield* tree.finishPublish(from, to)).toEqual({ _tag: "Moved" })
        expect(yield* contents("src/Dates.txt")).toBe(content)
        expect(yield* statusNow).toBe("")
        yield* shop.git("reset", "--hard", "--quiet", from)
      }
    }))
  }

  world("stops nothing when git itself does not know that it is the same file: a letter with an accent", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const from = Commit.make(yield* shop.commit({ "src/ñandú.txt": "one\n", "Índice/a.txt": "a\n" }))
    const to = Commit.make(yield* shop.change("next", { "src/ñandú.txt": null, "src/Ñandú.txt": "one\n", "Índice/a.txt": null, "índice/a.txt": "a\n" }))
    yield* shop.edit({ "docs/use.md": "half written" })
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* contents("src/Ñandú.txt")).toBe("one\n")
    expect(yield* contents("índice/a.txt")).toBe("a\n")
    expect(yield* contents("docs/use.md")).toBe("half written")
    expect(yield* statusNow).toBe("M docs/use.md")
  }))

  const accent = Effect.fnUntraced(function*(more: Readonly<Record<string, string>> = {}) {
    const shop = yield* Shop
    const from = Commit.make(yield* shop.commit({ "src/ñandú.txt": "one\n" }))
    yield* committedBefore
    return { from, to: Commit.make(yield* shop.change("next", { "src/ñandú.txt": null, "src/Ñandú.txt": "one\n", ...more })) }
  })

  world("still stops with what a person wrote there, when git was told not to look at it", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const { from, to } = yield* accent()
    yield* shop.git("update-index", "--skip-worktree", "src/ñandú.txt")
    yield* shop.edit({ "src/ñandú.txt": "mine\n" })
    for (const move of [(yield* Tree).publish, (yield* Tree).finishPublish]) {
      expect(yield* move(from, to)).toEqual({ _tag: "InTheWay", files: ["src/ñandú.txt"] })
      expect(yield* contents("src/ñandú.txt")).toBe("mine\n")
    }
  }))

  /** `publish` killed with no warning after it took the old file away, which is when it calls git for the second time. */
  const cutWithoutIt = Effect.fnUntraced(function*(from: Commit, to: Commit) {
    const shop = yield* Shop
    const place = { git: yield* Git, files: yield* Files, project: shop.project }
    let calls = 0
    const git: typeof place.git = {
      ...place.git,
      fastForward: (repo, commit) => ++calls === 1 ? place.git.fastForward(repo, commit) : Effect.die("killed")
    }
    yield* Effect.exit(publish({ ...place, git }, "main", from, to))
    return calls === 2
  })

  world("still stops with what a person writes there just before git is called, though git status does not say it", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const place = { git: yield* Git, files: yield* Files, project: shop.project }
    const { from, to } = yield* accent({ "src/dates.txt": "new\n" })
    for (const path of ["src/dates.txt", "src/ñandú.txt"]) {
      yield* shop.git("update-index", "--skip-worktree", path)
      const git: typeof place.git = {
        ...place.git,
        fastForward: (repo, commit) => shop.edit({ [path]: "mine\n" }).pipe(Effect.andThen(place.git.fastForward(repo, commit)), Effect.orDie)
      }
      expect(yield* publish({ ...place, git }, "main", from, to)).toMatchObject({ _tag: "InTheWay" })
      expect(yield* contents(path)).toBe("mine\n")
      expect(yield* baseNow).toBe(from)
      yield* shop.git("update-index", "--no-skip-worktree", path)
      yield* shop.git("checkout", "--", path)
    }
  }))

  world("comes back when a person wrote in another file between the two calls of git", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const place = { git: yield* Git, files: yield* Files, project: shop.project }
    const { from, to } = yield* accent({ "src/dates.txt": "new\n" })
    let calls = 0
    const git: typeof place.git = {
      ...place.git,
      fastForward: (repo, commit) =>
        (++calls === 2 ? Effect.orDie(shop.edit({ "src/dates.txt": "mine\n" })) : Effect.void).pipe(Effect.andThen(place.git.fastForward(repo, commit)))
    }
    const published = yield* publish({ ...place, git }, "main", from, to)
    if (calls < 2) return
    expect(published).toEqual({ _tag: "InTheWay", files: ["src/dates.txt"] })
    expect(yield* contents("src/dates.txt")).toBe("mine\n")
    expect(yield* contents("src/ñandú.txt")).toBe("one\n")
    expect(yield* contents(".mstack/state/taken-away.json")).toBeUndefined()
  }))

  world("is finished when it was cut with the index written and the base not moved", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const { from, to } = yield* accent()
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
    yield* shop.git("update-ref", "refs/heads/main", from)
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
    expect(readdirSync(join(shop.project, "src")).map((name) => name.normalize("NFC"))).toContain("Ñandú.txt")
    expect(yield* contents("src/Ñandú.txt")).toBe("one\n")
    expect(yield* statusNow).toBe("")
  }))

  world("is finished when it was cut while git wrote one of several", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const names = ["1", "2", "3"]
    const of = (letter: string, text: string | null) => Object.fromEntries(names.map((one) => [`src/${letter}${one}.txt`, text]))
    const from = Commit.make(yield* shop.commit(of("ñ", "the same\n")))
    yield* committedBefore
    const to = Commit.make(yield* shop.change("next", { ...of("ñ", null), ...of("Ñ", "the same\n") }))
    if (!(yield* cutWithoutIt(from, to))) return
    const lock = join(shop.project, ".git", "index.lock")
    yield* shop.edit({ "src/Ñ1.txt": "the same\n", "src/Ñ2.txt": "the" })
    writeFileSync(lock, "")
    yield* old(lock)
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
    for (const name of names) expect(yield* contents(`src/Ñ${name}.txt`)).toBe("the same\n")
    expect(yield* statusNow).toBe("")
  }))

  for (const [what, more, leave] of [
    ["before git began", {}, Effect.void],
    ["while git wrote another one", { "a.txt": "a\n" }, Effect.gen(function*() {
      const lock = join((yield* Shop).project, ".git", "index.lock")
      yield* (yield* Shop).edit({ "a.txt": "" })
      writeFileSync(lock, "")
      yield* old(lock)
    })]
  ] as const) {
    world(`is finished when it was cut with the old file already taken away, ${what}`, {}, Effect.gen(function*() {
      const { from, to } = yield* accent(more)
      // Where capitals count git goes forward the first time
      if (!(yield* cutWithoutIt(from, to))) return
      expect(yield* contents("src/ñandú.txt")).toBeUndefined()
      yield* leave
      expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "Moved" })
      expect(yield* contents("src/Ñandú.txt")).toBe("one\n")
      expect(yield* statusNow).toBe("")
      expect(yield* contents(".mstack/state/taken-away.json")).toBeUndefined()
    }))
  }

  world("comes back when it was taken away and a person then wrote in another file that changes", {}, Effect.gen(function*() {
    const { from, to } = yield* accent({ "src/dates.txt": "new\n" })
    if (!(yield* cutWithoutIt(from, to))) return
    yield* (yield* Shop).edit({ "src/dates.txt": "mine\n" })
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "InTheWay", files: ["src/dates.txt"] })
    expect(yield* contents("src/ñandú.txt")).toBe("one\n")
    expect(yield* contents("src/dates.txt")).toBe("mine\n")
    // From here on, whoever takes it away is a person
    yield* (yield* Shop).edit({ "src/ñandú.txt": null, "src/dates.txt": null })
    yield* (yield* Shop).git("checkout", "--", "src/dates.txt")
    expect(yield* (yield* Tree).finishPublish(from, to)).toEqual({ _tag: "InTheWay", files: ["src/ñandú.txt"] })
  }))

  world("still stops with what a person wrote there", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const { from, to } = yield* renamed()
    yield* shop.edit({ "src/dates.txt": "mine\n" })
    for (const move of [(yield* Tree).publish, (yield* Tree).finishPublish]) {
      expect(yield* move(from, to)).toEqual({ _tag: "InTheWay", files: ["src/dates.txt"] })
      expect(yield* contents("src/dates.txt")).toBe("mine\n")
    }
  }))

  world("stops with a file of a person that git does not track, once", {}, Effect.gen(function*() {
    const shop = yield* Shop
    // Where capitals count they are two files, and nothing stops it
    if ((yield* (yield* Files).info(join(shop.project, ".GIT"))) === undefined) return
    const from = yield* baseNow
    const to = Commit.make(yield* shop.change("next", { "src/Notes.txt": "of the change\n" }))
    yield* shop.edit({ "src/notes.txt": "mine\n" })
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "InTheWay", files: ["src/notes.txt"] })
    expect(yield* contents("src/notes.txt")).toBe("mine\n")
  }))

  world("stops nothing when it is the name of a folder", {}, Effect.gen(function*() {
    const from = yield* baseNow
    const to = Commit.make(yield* (yield* Shop).change("next", { "docs/use.md": null, "Docs/use.md": "of the change\n" }))
    expect(yield* (yield* Tree).publish(from, to)).toEqual({ _tag: "Moved" })
    expect(yield* contents("Docs/use.md")).toBe("of the change\n")
    expect(yield* statusNow).toBe("")
  }))
})

describe("the merge with the base", () => {
  world("gives a tree, or the files where it does not merge", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const tree = yield* Tree
    const change = Commit.make(yield* shop.change("mine", { "src/dates.txt": "mine\n" }))
    const clean = yield* tree.withBase(change)
    expect(clean).toMatchObject({ _tag: "Clean", base: shop.base })
    const base = yield* shop.commit({ "src/dates.txt": "theirs\n" })
    expect(yield* tree.withBase(change)).toEqual({ _tag: "Conflict", base, files: ["src/dates.txt"] })
    expect(yield* tree.meet(change, Commit.make(base))).toEqual(["src/dates.txt"])
    expect(yield* tree.meet(change, Commit.make(shop.base))).toEqual([])
  }))
})

describe("the key of a tree", () => {
  world("is the same for the same files, whoever wrote them and whatever the ignored ones say", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const tree = yield* Tree
    const keyOf = (name: string, files: Record<string, string>) =>
      Effect.flatMap(shop.change(name, files), (commit) => tree.key(Commit.make(commit), "full"))
    const one = yield* keyOf("one", { "a.txt": "a" })
    expect(yield* keyOf("two", { "a.txt": "a" })).toBe(one)
    expect(yield* keyOf("three", { "a.txt": "a", "docs/use.md": "another" })).toBe(one)
    expect(yield* keyOf("four", { "a.txt": "b" })).not.toBe(one)
    expect(yield* tree.key(Commit.make(yield* shop.change("five", { "a.txt": "a" })), "quick")).not.toBe(one)
  }))

  world("is another one when the tools changed", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const tree = yield* Tree
    const files = yield* Files
    const base = Commit.make(shop.base)
    const none = yield* tree.key(base, "full")
    yield* files.write(join(shop.mstackHome, "tools.json"), `{"node":"26.13.1"}`)
    const first = yield* tree.key(base, "full")
    yield* files.write(join(shop.mstackHome, "tools.json"), `{"node":"26.14.0"}`)
    expect(new Set([none, first, yield* tree.key(base, "full")]).size).toBe(3)
    yield* files.write(join(shop.mstackHome, "tools.json"), "node 26")
    expect(yield* Effect.flip(tree.key(base, "full"))).toMatchObject({ _tag: "Unavailable" })
  }))

  world("is refused for quick checks that the project does not have", { noQuick: true }, Effect.gen(function*() {
    expect(yield* Effect.flip((yield* Tree).key(yield* baseNow, "quick"))).toMatchObject({ rule: "no-quick-checks" })
  }))
})

world("says so when the branch of the base is not there", { mstackYaml: { base: "trunk" } }, Effect.gen(function*() {
  expect(yield* Effect.flip(baseNow)).toMatchObject({ rule: "mstack-yaml", says: expect.stringContaining("trunk") })
  expect(yield* (yield* Git).resolve((yield* Shop).project, "refs/heads/trunk")).toBeUndefined()
}))
