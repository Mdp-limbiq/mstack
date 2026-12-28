import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { makeWorld } from "../../../test/support/world.ts"
import { Git } from "../services/platform.ts"
import { layerSystem } from "./fixtures/world.ts"
import { keysAdded } from "./keys-added.ts"

const key = ["AKIA", "ABCDEFGHIJKLMNOP"].join("")

it.live("each key that the commits add is named by its file and its line, also when it was taken out or came in a merge", () =>
  Effect.gen(function*() {
    const { base, git: run, project } = yield* makeWorld()
    // Settings of a person, that change how a patch is printed
    yield* run("config", "diff.noprefix", "true")
    yield* run("config", "color.ui", "always")
    const git = yield* Git
    const commit = Effect.fnUntraced(function*(files: Readonly<Record<string, string>>, ...parents: ReadonlyArray<string>) {
      const tree = yield* git.editTree(project, parents[0]!, Object.entries(files).map(([path, content]) => ({ path, content })))
      return yield* git.commitTree(project, { tree, parents: parents as never, message: "One more", author: { name: "w", email: "w@w" } })
    })
    const added = (at: string, ...without: ReadonlyArray<string>) => Effect.map(keysAdded(project, at, [base, ...without]), (all) => all.map(({ line, path }) => `${path}:${line}`))

    const first = yield* commit({ "a b.txt": `one\n++ two\n${key}\n` }, base)
    const out = yield* commit({ "a b.txt": "one\n++ two\n" }, first)
    expect(yield* added(out)).toEqual(["a b.txt:3"])
    expect(yield* added(out, first)).toEqual([])
    expect(JSON.stringify(yield* keysAdded(project, first, [base]))).not.toContain(key)

    const [left, right] = [yield* commit({ "c.txt": "one\ntwo\n" }, base), yield* commit({ "c.txt": "one\nother\n" }, base)]
    // Only the merge has it: neither of its sides did
    expect(yield* added(yield* commit({ "c.txt": `one\n${key}\n` }, left, right))).toEqual(["c.txt:2"])
  }).pipe(Effect.provide(layerSystem)))
