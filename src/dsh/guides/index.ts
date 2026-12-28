import type { Context } from "@deepseek-ai/cordis"
import { BUNDLED_SKILL_RANK } from "@deepseek-ai/dsh-skill"
import type { SkillCandidate, SkillDefinition, SkillProvider } from "@deepseek-ai/dsh-skill"
import { Effect, Layer, Schema } from "effect"
import { basename } from "node:path"
import { readGuide } from "../../core/guidance/assets.ts"
import type { Guide } from "../../core/guidance/assets.ts"
import { guidesOf } from "../../core/guidance/guides.ts"
import { Slug, TeamRole } from "../../core/schema/ids.ts"
import { Files } from "../../core/services/platform.ts"
import { isOfArchitectureReader } from "../../core/workspaces/names.ts"
import { layer as layerFiles } from "../../platform/files.ts"
import type { PluginConfig } from "../profile/write.ts"
import { layerPlace } from "../supervisor/plugin.ts"

// The guides of `guidance/work/` as skills of dsh. A row of this plugin goes inside the preset of each role: dsh then
// registers it for the sessions of that preset alone. dsh keeps the text out of the conversation until the role opens it.

export const name = "mstack-guides"
export const inject = ["skills"]

export interface Config {
  readonly role: TeamRole
  readonly place?: PluginConfig
}

const provider = "mstack"

const run = <A, E>(place: Config["place"], effect: Effect.Effect<A, E, Files>, signal: AbortSignal | undefined) => {
  const layer = place === undefined ? layerFiles : Layer.merge(layerFiles, layerPlace(place))
  return Effect.runPromise(Effect.provide(effect, layer), signal === undefined ? {} : { signal })
}

const summaryOf = ({ id, says }: Guide) => ({
  name: id,
  description: says,
  invocation: { modelInvocable: true, userInvocable: false },
  source: "bundled",
  provider
})

export const guideProvider = ({ role, place }: Config): SkillProvider => ({
  name: provider,
  list: ({ cwd, signal }) =>
    run(place,
      Effect.gen(function*() {
        // The preset of a reviewer is one, and who reads an architecture has other guides than who reads a patch
        const reads = role === "reviewer" && cwd !== undefined && isOfArchitectureReader(basename(cwd)) ? "architecture-reviewer" : role
        const guides = yield* guidesOf(reads)
        return guides.map((guide): SkillCandidate => ({ ...summaryOf(guide), rank: BUNDLED_SKILL_RANK, locator: guide.id }))
      }),
      signal
    ),
  get: (candidate, { signal }) =>
    run(place, Effect.map(readGuide(Slug.make(candidate.name)), (guide): SkillDefinition => ({ ...summaryOf(guide), content: guide.text })), signal)
})

export const apply = (ctx: Context, config: Config): void => {
  const role = Schema.decodeUnknownSync(TeamRole)(config.role)
  ctx.skills.registerProvider(() => guideProvider({ ...config, role }))
}
