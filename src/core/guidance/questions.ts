import { Effect } from "effect"
import { Unavailable } from "../schema/errors.ts"
import type { MstackYaml } from "../schema/records/mstack-yaml.ts"
import { Git } from "../services/platform.ts"
import type { ChangeNow } from "../services/stages.ts"
import { modelsOf } from "./models.ts"
import { factsOfPatch } from "./patch.ts"

/** What the last submission of a change changes: all of it, or only what is new since a review passed. */
export const factsOfReview = Effect.fnUntraced(function*(repo: string, yaml: MstackYaml, { facts, passed, scope }: ChangeNow) {
  const git = yield* Git
  const { change, last, level, reviewResolution } = facts
  const highRisk = facts.highRisk === true
  if (last === undefined) return { danger: highRisk, level, judges: [], callers: [], pictures: [], models: [] }
  const { commit } = last
  const failed = reviewResolution?.state === "confirming" ? reviewResolution.ruling.failed.commit : undefined
  // The branch may have the base of a later day in it, and what came with it is not of this change
  const from = scope === "difference" && passed !== undefined ? passed : yield* git.mergeBase(repo, yaml.base, commit)
  if (from === undefined) return yield* new Unavailable({ needs: `the commit ${commit}`, says: `it has nothing in common with ${yaml.base}` })
  const start = failed ?? from
  const patch = yield* factsOfPatch(repo, { from: start, commit }, yaml)
  const danger = failed === undefined ? patch.danger : [...new Set([
    ...patch.danger,
    ...(yield* factsOfPatch(repo, { from, commit }, yaml)).danger,
    ...(yield* factsOfPatch(repo, { from: (yield* git.mergeBase(repo, yaml.base, failed)) ?? from, commit: failed }, yaml)).danger
  ])]
  const models = yield* modelsOf(repo, { change: change.name, commit, files: patch.files, from: start })
  return { ...patch, models, level, danger: highRisk || danger.length > 0 }
})
