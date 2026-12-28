import { Effect, Result } from "effect"
import { editYaml, parseYaml, printYaml } from "../../schema/codec.ts"
import { Refused } from "../../schema/errors.ts"
import { Slug } from "../../schema/ids.ts"
import { acceptRecord, printRecord, projectRecord } from "../../schema/records/index.ts"
import type { Milestones, Project } from "../../schema/records/index.ts"
import { refuseSecrets } from "../../schema/secrets.ts"
import { withInfrastructure } from "../../infrastructure/set-up.ts"
import { anyKind } from "../kinds.ts"
import { together } from "../refusals.ts"
import { today } from "../write.ts"
import { defaults as packaged } from "../../settings.ts"

// `project.yaml` as the controller wrote it, and the one milestone with which a project starts.

/** What the controller asks the owner is the rest. `started_on` is of every new project, whatever the text says. */
const defaults = {
  format: "2.0",
  rev: 1,
  lines: ["all"],
  roles: {},
  limits: { open_changes: "none" },
  retention_days: packaged.kept.retention_days
}

/** Only the owner's choice of a remote goes to `mstack.yaml`. It is never part of the project record. */
export const readFirstProject = Effect.fnUntraced(function*(text: string, remotes: ReadonlyArray<string>) {
  const secret = refuseSecrets(text)
  if (secret !== undefined) return yield* secret
  const given = yield* Effect.fromResult(parseYaml(text))
  const isHeader = given !== null && typeof given === "object" && !Array.isArray(given)
  const push = isHeader && "push" in given ? given.push : "none"
  if (typeof push !== "string" || (push !== "none" && !remotes.includes(push))) {
    return yield* new Refused({
      rule: "record-schema",
      says: "`push` must be `none` or the name of a remote of this repository",
      satisfy: remotes.length === 0 ? "There are no remotes. Leave out `push`" : `Leave out \`push\` or name one of these remotes: ${remotes.join(", ")}`
    })
  }
  const absent = isHeader ? Object.fromEntries(Object.entries(defaults).filter(([key]) => !(key in given))) : {}
  const { lines = defaults.lines } = (given ?? {}) as { readonly lines?: unknown }
  // The one of infrastructure is of every project, also when nobody named it
  const withLines = Array.isArray(lines) ? { lines: withInfrastructure(lines as unknown as Project["lines"]) } : {}
  const whole = isHeader ? yield* Effect.fromResult(editYaml(text, { ...absent, ...withLines, rev: 1, started_on: "2.0" }, ["push"])) : text
  const accepted = acceptRecord(anyKind("project"), whole, yield* today)
  if (Result.isFailure(accepted)) return yield* together(accepted.failure)
  return { project: accepted.success.header as Project, push }
})

/** The name by which the other programs know it: the one that the owner gave, with no spaces and no accents. */
export const slugOf = (name: string): Slug | undefined => {
  const slug = name.normalize("NFD").replaceAll(/\p{M}/gu, "").toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replaceAll(/^-+|-+$/g, "")
  return slug === "" ? undefined : Slug.make(slug)
}

/** The general CTO divides it. Until then what is left to do is the goal. */
const firstMilestone = ({ goal, reality_test }: Project): Milestones => ({
  format: "2.0",
  rev: 1,
  milestones: [{ id: "m1", title: goal, state: "open", done_when: [reality_test], evidence: null, lesson: null }]
}) as unknown as Milestones

export const firstRecords = (project: Project) => [
  { path: projectRecord.path(""), content: Result.getOrThrow(printRecord(projectRecord, { header: project, before: "", sections: [] })) },
  { path: "milestones.yaml", content: printYaml(firstMilestone(project)) }
]
