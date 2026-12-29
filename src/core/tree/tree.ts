import { Clock, Effect, Layer } from "effect"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { Refused, Unavailable } from "../schema/errors.ts"
import { canonical, sha256 } from "../schema/hash.ts"
import { Commit, TreeKey } from "../schema/ids.ts"
import type { Suite } from "../schema/ids.ts"
import { nextExpiry } from "../schema/records/rules-yaml.ts"
import { Files, Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Tree } from "../services/tree.ts"
import type { CheckYaml, MergeWithBase } from "../services/tree.ts"
import { checksFor } from "./check-yaml.ts"
import { finishPublish } from "./finish-publish.ts"
import { baseNow, publish } from "./publish.ts"

/** The versions of the tools that `setup` recorded, in `~/.mstack`. A change in it makes every result an old one. */
export const toolsFile = "tools.json"

/** What the result of `prepare` and of the checks depends on, besides the tree. Null when `setup` recorded nothing. */
export const toolVersions = Effect.gen(function*() {
  const path = join((yield* Place).mstackHome, toolsFile)
  const text = yield* (yield* Files).readIfThere(path)
  if (text === undefined) return null
  return yield* Effect.try({
    try: (): unknown => JSON.parse(text),
    catch: () => new Unavailable({ needs: path, says: "it is not JSON. `mstack setup` writes it" })
  })
})

const make = Effect.gen(function*() {
  const place = yield* Place
  const git = yield* Git
  const files = yield* Files
  const records = yield* Records
  const project = (yield* place.project).path
  const where = { git, files, project }
  const branch = Effect.map(records.mstackYaml(), ({ base }) => base)
  const base = Effect.flatMap(branch, (name) => baseNow(where, name))
  const tools = toolVersions.pipe(Effect.provideService(Place, place), Effect.provideService(Files, files))

  const withBase = Effect.fnUntraced(function*(commit: Commit) {
    const now = yield* base
    const merged = yield* git.mergeTree(project, now, commit)
    return (merged._tag === "Clean"
      ? { _tag: "Clean", base: now, tree: Commit.make(merged.tree) }
      : { _tag: "Conflict", base: now, files: merged.files }) satisfies MergeWithBase
  })

  const key = Effect.fnUntraced(function*(tree: Commit, suite: Suite, selected?: CheckYaml) {
    const { source, yaml } = selected ?? (yield* checksFor({ ...where, records }, tree))
    const command = yaml.checks[suite]
    if (command === undefined) {
      return yield* new Refused({
        rule: "no-quick-checks",
        says: "mstack.yaml has no quick checks",
        satisfy: "Run the full ones, or add `checks.quick` to it"
      })
    }
    const today = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 10)
    const rules = (yield* records.find("rules"))?.value.header
    const until = rules === undefined ? undefined : nextExpiry(rules, today)
    return TreeKey.make(sha256(canonical({
      // Keep ordinary keys compatible. A first check or a trial must include even an ignored mstack.yaml.
      tree: yield* git.treeWithout(project, tree, source === "base" ? yaml.ignore_paths ?? [] : []),
      ...(source === "base" ? {} : { source, prepare: yaml.prepare, inputs: yaml.prepare_inputs, checks: yaml.checks }),
      command,
      tools: yield* tools,
      until: until ?? null
    })))
  })

  return Tree.of({
    base,
    withBase,
    meet: (a, b) =>
      Effect.map(git.mergeTree(project, a, b), (merged) => merged._tag === "Conflict" ? merged.files : []),
    key,
    publish: (from, to, beforeAdvance) => Effect.flatMap(branch, (name) => publish(where, name, from, to, beforeAdvance)),
    finishPublish: (from, to, beforeAdvance) => Effect.flatMap(branch, (name) => finishPublish(where, name, from, to, beforeAdvance))
  })
})

/** `Tree`, over the repository of the project of this call. */
export const layerTree = Layer.effect(Tree, make)
