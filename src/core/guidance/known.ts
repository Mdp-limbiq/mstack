import { DateTime, Effect, Schema } from "effect"
import type { Result } from "effect"
import { decodeWith, parseYaml } from "../schema/codec.ts"
import { Unavailable } from "../schema/errors.ts"
import type { Address } from "../schema/address.ts"
import type { Role, TeamRole } from "../schema/ids.ts"
import type { Need } from "../services/capabilities.ts"
import type { Level } from "../schema/ids.ts"
import type { Project as ProjectRecord } from "../schema/records/project.ts"
import { Place } from "../program/place.ts"
import { Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import type { KeptText } from "../services/store.ts"
import { projectInstructions } from "./instructions.ts"
import type { Fact, Slots } from "./template.ts"
import { cut, inline, mostWords } from "./words.ts"

// What every prompt of a project needs to know, read once for each prompt.

/** The project of this call. Whoever asks for a prompt gave a place that has one. */
export const theProject = Effect.gen(function*() {
  return yield* (yield* Place).project
}).pipe(Effect.catchTag("Misused", ({ says }) => new Unavailable({ needs: "a project", says })))

export const fact = (text: Fact["text"], source: string): Fact => ({ text, source })
/** A text that somebody wrote in a record, cut when it is too long. `at`: where the role finds all of it. */
export const written = (
  text: string,
  path: string,
  { at, isLast = false, most: its = mostWords }: { readonly at: string; readonly most?: number; readonly isLast?: boolean }
): Fact => ({ text: (most) => cut(text, Math.min(most, its), at), source: path, isLast })

const architecture = "A request of Low risk needs no architecture."

const levelMeans: Readonly<Record<Level, string>> = {
  experiment:
    "It has to teach something soon: the review asks whether it works, whether its proof holds and whether it stays in its scope, and the quick checks are enough to merge. " + architecture,
  pilot: "Real people use it: each change gets the whole review and the full checks, and one that touches what is dangerous or cannot be undone gets an architecture. " + architecture,
  product: "People depend on it: each change gets the whole review and the full checks, one that touches what is dangerous or cannot be undone gets an architecture, and operators look after it. " + architecture
}

export const readKnown = Effect.fnUntraced(function*(address: Address, role: Role) {
  const records = yield* Records
  const git = yield* Git
  const place = yield* theProject
  const { path: projectPath, value } = yield* records.get("project")
  const project = value.header
  const yaml = yield* records.mstackYaml()
  const base = yield* git.resolve(place.path, yaml.base)
  if (base === undefined) return yield* new Unavailable({ needs: `the branch \`${yaml.base}\``, says: "the project does not have it" })
  const now = DateTime.formatIso(yield* DateTime.now)
  /** A role works in another folder, so it needs the whole path of a record. */
  const recordAt = (path: string) => `${place.path}/.mstack/records/${path}`
  // The owner's chat may be on another computer
  const at = role === "controller" ? "mstack record get project" : recordAt(projectPath)

  const tools = toolsOf(project, role)
  /** The ones of the project, with the names that the templates use. */
  const slots = {
    "project.tools": tools.length === 0 ? undefined : fact(inline(tools), projectPath),
    "project.name": fact(project.name, projectPath),
    "project.goal": written(project.goal, projectPath, { at, isLast: true }),
    "project.reality_test": written(project.reality_test, projectPath, { at, isLast: true }),
    "project.level": fact(project.level, projectPath),
    "project.environments": project.environments === undefined ? undefined : fact(inline(project.environments), projectPath),
    "level.means": fact(levelMeans[project.level], projectPath),
    "project.where": fact(place.host === null ? "this computer" : `the server \`${place.host}\``, "projects.yaml"),
    "project.base": fact(yaml.base, "mstack.yaml"),
    "project.start": yaml.start === undefined ? undefined : written(yaml.start, "mstack.yaml", { at: `${place.path}/mstack.yaml` })
  } satisfies Slots

  return {
    address,
    role,
    place,
    project,
    projectPath,
    yaml,
    base,
    now,
    recordAt,
    slots,
    instructions: projectInstructions(place.path, base)
  }
})
export type Known = Effect.Success<ReturnType<typeof readKnown>>

const toolsOf = ({ capabilities }: ProjectRecord, role: Role): ReadonlyArray<string> =>
  (capabilities?.mcp ?? []).filter(({ roles }) => (roles as ReadonlyArray<Role>).includes(role)).map(({ name }) => name)

/**
 * What a role can be expected to have, for who reads its prompt with no session open: what every session of dsh has, and
 * what the project names. The host asks the session itself, and gives what it found.
 */
export const expectedOf = ({ capabilities = {} }: Pick<ProjectRecord, "capabilities">, role: Role): ReadonlySet<Need> => {
  if (role === "controller") return new Set<Need>(["subagents", "web", "image-input", "image-output"])
  const named = (["browser", "ios-simulator", "computer-use"] as const).filter((name) => capabilities[name]?.roles.includes(role as TeamRole))
  const connected = (capabilities.mcp ?? []).some(({ roles }) => roles.includes(role as TeamRole))
  return new Set<Need>(["subagents", "web", "image-input", ...named, ...(connected ? ["mcp" as const] : [])])
}

/** A report or a verdict, as `submit` and `review` keep it: the YAML that they were given. */
export const readKept = Effect.fnUntraced(function*<S extends Schema.Codec<unknown, unknown>>(schema: S, kept: KeptText) {
  const text = yield* (yield* Store).readText(kept)
  const read = <A>(result: Result.Result<A, { readonly says: string }>) =>
    Effect.fromResult(result).pipe(Effect.mapError(({ says }) => new Unavailable({ needs: kept.path, says })))
  return (yield* read(decodeWith(schema, "kept-text")(yield* read(parseYaml(text))))) as S["Type"]
})
