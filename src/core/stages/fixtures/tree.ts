import { Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../program/place.ts"
import { Unavailable } from "../../schema/errors.ts"
import { canonical, sha256 } from "../../schema/hash.ts"
import { Commit, Slug, Time, TreeKey } from "../../schema/ids.ts"
import type { ChangeName, Suite } from "../../schema/ids.ts"
import { Files, Git, Processes } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import { Stages } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import { Checks, Tree } from "../../services/tree.ts"
import { now, pass } from "../../../../test/support/clock.ts"

// The least of A6 that the stages need: the base, the merge with it, and the project's command on a real commit.

export const layerTree = Layer.effect(Tree, Effect.gen(function*() {
  const git = yield* Git
  const records = yield* Records
  const { path: project } = yield* (yield* Place).project
  const base = Effect.gen(function*() {
    const { base: branch } = yield* records.mstackYaml()
    const commit = yield* git.resolve(project, `refs/heads/${branch}`)
    return commit === undefined ? yield* new Unavailable({ needs: branch, says: "there is no such branch" }) : Commit.make(commit)
  })
  const notHere = Effect.fail(new Unavailable({ needs: "the merge queue", says: "it is of another piece" }))
  return {
    base,
    withBase: (commit) =>
      Effect.gen(function*() {
        const at = yield* base
        const merged = yield* git.mergeTree(project, at, commit)
        return merged._tag === "Clean" ? { _tag: "Clean" as const, base: at, tree: Commit.make(merged.tree) } : { ...merged, base: at }
      }),
    meet: (a, b) => Effect.map(git.mergeTree(project, a, b), (merged) => (merged._tag === "Clean" ? [] : merged.files)),
    key: (tree, suite) => Effect.map(git.treeOf(project, tree), (one) => TreeKey.make(sha256(canonical([one, suite])))),
    publish: () => notHere,
    finishPublish: () => notHere
  }
}))

/** `prepared`: the folder that every clone gets a copy of. */
export const layerChecks = (prepared?: string) =>
  Layer.succeed(Checks, {
    run: () => Effect.die("the checks are run by `runChecks`"),
    last: () => Effect.succeed(undefined),
    prepared: () => Effect.succeed(prepared)
  })

/** Merges the commit with the base, as the full checks do before they run. */
const treeToCheck = Effect.fnUntraced(function*(commit: Commit, suite: Suite) {
  const { path: project } = yield* (yield* Place).project
  const git = yield* Git
  if (suite === "quick") return { _tag: "Clean" as const, on: commit, tree: Commit.make(yield* git.treeOf(project, commit)) }
  const merged = yield* (yield* Tree).withBase(commit)
  if (merged._tag === "Conflict") return merged
  const on = Commit.make(yield* git.commitTree(project, {
    tree: merged.tree,
    parents: [merged.base, commit],
    message: "For the checks",
    author: { name: "mstack", email: "mstack@localhost" }
  }))
  return { _tag: "Clean" as const, on, tree: merged.tree }
})

/** One run of the project's command in a clone, with its log. */
export const runOnce = Effect.fnUntraced(function*(commit: Commit, suite: Suite) {
  const { path: project } = yield* (yield* Place).project
  const files = yield* Files
  const git = yield* Git
  const folder = join(project, ".mstack", "state", "checks", randomUUID())
  yield* git.cloneLocal(project, folder)
  yield* git.checkout(folder, commit)
  const { exitCode, stderr, stdout } = yield* (yield* Processes).run("/bin/sh", ["check.sh", suite], { cwd: folder })
  yield* files.remove(folder)
  const log = join(project, ".mstack", "state", "logs", `${randomUUID()}.log`)
  yield* files.write(log, stdout + stderr)
  return { exitCode, log }
})

/** What `check` does for the last submission of a change: it runs, once more if it fails, and each end goes through `announce`. */
export const runChecks = Effect.fnUntraced(function*(change: ChangeName, suite: Suite) {
  const store = yield* Store
  const stages = yield* Stages
  const { facts: { last } } = yield* stages.of(change)
  if (last === undefined) return yield* Effect.die(`${change} handed nothing over`)
  const target = yield* treeToCheck(last.commit, suite)
  const row = { change, number: last.number }
  if (target._tag === "Conflict") {
    const [first = "", ...rest] = target.files
    const conflict = { base: target.base, files: [first, ...rest] as const }
    yield* store.transaction((tx) => stages.announce(tx, change, tx.update("submission", row, { conflict })))
    return undefined
  }
  const tree_key = yield* (yield* Tree).key(target.tree, suite)
  if (suite === "full") yield* store.transaction((tx) => stages.announce(tx, change, tx.update("submission", row, { full_key: tree_key })))
  for (const attempt of [1, 2]) {
    const started_at = Time.make(yield* now)
    const own = { tree_key, suite, attempt, asked_by: Slug.make("supervisor"), started_at } as const
    yield* store.transaction((tx) =>
      stages.announce(tx, change, tx.insert("check_result", { ...own, state: "running", exit_code: null, log_path: null, seconds: null, ended_at: null })))
    const { exitCode, log } = yield* runOnce(target.on, suite)
    const ended_at = Time.make(yield* pass("1 second"))
    const state = exitCode === 0 ? "passed" as const : "failed" as const
    yield* store.transaction((tx) =>
      stages.announce(tx, change, tx.put("check_result", { ...own, state, exit_code: exitCode, log_path: log, seconds: 1, ended_at })))
    if (state === "passed") return state
  }
  return "failed" as const
})
