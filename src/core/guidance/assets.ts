import { Effect, Option, Schema } from "effect"
import { dirname, join, sep } from "node:path"
import { assetPath } from "../program/assets.ts"
import { Place } from "../program/place.ts"
import { decodeWith, parseYaml } from "../schema/codec.ts"
import { Unavailable } from "../schema/errors.ts"
import { Format, ProjectName, roles, Slug, Text } from "../schema/ids.ts"
import { Files } from "../services/platform.ts"
import type { FileFailed } from "../services/platform.ts"
import { parseTemplate, slotsRead } from "./template.ts"

const instruction = /^(guides\.yaml|(roles|work)\/[a-zA-Z0-9-]+\.md)$/

// By one of its files: `src/core/guidance` has the same name, and is nearer
const folder = Effect.try({
  try: () => dirname(assetPath("guidance/guides.yaml")),
  catch: (error) => new Unavailable({ needs: "guidance/guides.yaml", says: String(error) })
})

/** What a file is called in `--sources`. */
export const nameOf = (path: string): string => `guidance/${path}`

/** A portfolio without a selected project and a reader of the package have no replacements. */
const instructions = Effect.gen(function*() {
  const place = Option.getOrUndefined(yield* Effect.serviceOption(Place))
  if (place === undefined) return
  const project = yield* place.project.pipe(Effect.catchTag("Misused", () => Effect.undefined))
  if (!Schema.is(ProjectName)(project?.name)) return
  const files = yield* Files
  const root = join(place.mstackHome, "instructions", project.name)
  // A link in place of the folder itself could put the whole tree in a workspace.
  if ((yield* files.info(root))?.kind !== "folder") return
  const home = yield* files.real(place.mstackHome)
  if (home.startsWith(project.path + sep) || (yield* files.info(place.mstackHome))?.kind === "link") return
  const real = yield* files.real(root)
  return real === join(home, "instructions", project.name) ? real : undefined
})

/** Read and list only by the resolved name, and only inside this project's folder. */
const inside = Effect.fnUntraced(function*(root: string, path: string, kind = "file") {
  const files = yield* Files
  const real = yield* files.real(join(root, path)).pipe(Effect.catchIf((error) => error.reason === "NotFound", () => Effect.undefined))
  if (!real?.startsWith(root + sep)) return
  if ((yield* files.info(real))?.kind !== kind) return yield* new Unavailable({ needs: real, says: `expected a ${kind}` })
  return real
})

export const replacements = Effect.gen(function*() {
  const root = yield* instructions
  if (root === undefined) return []
  const files = yield* Files
  const paths = ["guides.yaml"]
  for (const part of ["roles", "work"]) {
    const dir = yield* inside(root, part, "folder")
    if (dir === undefined) continue
    const names = new Set(yield* files.list(join(yield* folder, part)))
    for (const name of yield* files.list(dir)) {
      if (names.has(name)) paths.push(`${part}/${name}`)
    }
  }
  return yield* Effect.filter(paths.filter((path) => instruction.test(path)), (path) => Effect.map(inside(root, path), Boolean))
})

/** Only notice the old file by name. Its contents and any link target are irrelevant. */
export const oldCatalogue = Effect.gen(function*() {
  const root = yield* instructions
  return root !== undefined && (yield* (yield* Files).info(join(root, "catalogue.yaml"))) !== undefined
})

const packaged = Effect.fnUntraced(function*(path: string) {
  return yield* (yield* Files).readIfThere(join(yield* folder, path))
})

const read = Effect.fnUntraced(function*(path: string) {
  if (!instruction.test(path)) return yield* new Unavailable({ needs: "guidance", says: "invalid instruction name" })
  const root = yield* instructions
  const file = root === undefined ? undefined : yield* inside(root, path)
  if (file !== undefined) return { text: yield* (yield* Files).read(file), source: file }
  const text = yield* packaged(path)
  if (text === undefined) return yield* new Unavailable({ needs: nameOf(path), says: "this build of mstack does not have it" })
  return { text, source: nameOf(path) }
})

const GuideRole = Schema.Literals([...roles, "architecture-reviewer", "portfolio-controller"])
export type PromptName = typeof GuideRole.Type | (string & {})

const project = ["project.name", "project.instructions"]
const team = [...project, "project.tools"]
const change = [...team, "change.name", "change.goal", "change.left_out", "change.proof", "failed.findings"]
const architecture = [...project, "architecture.slug", "architecture.problem", "architecture.must_hold", "architecture.left_out"]
const owner = ["owner.language", "owner.style"]
const cto = [...project, "project.goal", "project.level", "level.means", "since", "now", ...owner]
const chat = ["owner.style", "wait.step", "since", "now"]

/** What each prompt can ask for even when the builder has no value for it today. */
export const promptSlots: Readonly<Record<typeof GuideRole.Type, ReadonlyArray<string>>> = {
  writer: [
    ...change, "project.base", "change.cto", "change.tried_before", "change.kind", "change.base", "item.id", "item.title", "workspace.path",
    "architecture.path", "failed.round", "failed.report", "overlaps", "overlaps.name", "overlaps.paths", "overlaps.order", "now"
  ],
  reviewer: [
    ...change, "project.start", "round", "report", "commit", "workspace.base", "workspace.branch",
    "directed", "round.blocks", "patch.judges", "patch.callers", "patch.models", "patch.pictures", "review.danger", "review.short"
  ],
  "general-cto": [...cto, "project.reality_test", "project.environments", "lines", "product.sheet", "milestones", "decisions.open"],
  "line-cto": [...cto, "line", "milestone.title"],
  "infrastructure-cto": [...cto, "project.environments", "target.line", "stage.line", "infrastructure.state", "credentials.line", "infrastructure.events"],
  controller: [...chat, "project.name", "project.goal", "project.environments", "project.where", "controller.folder", "product.sheet"],
  "portfolio-controller": [...chat, "projects"],
  researcher: [...team, "research.question", "research.known", "asked_by", "workspace.path"],
  architect: [
    ...architecture, ...owner, "architecture.asked_by", "architecture.decided_by", "architecture.target", "architecture.stage", "architecture.change",
    "architecture.exists", "target.line", "stage.line", "architecture.items", "architecture.decisions", "product.sheet", "now"
  ],
  "architecture-reviewer": [
    ...architecture, "decision.text", "architecture.path", "architecture.points", "mode.fresh", "mode.point",
    "mode.whole", "project.tools", "workspace.base"
  ],
  documenter: [...project, "changes", "pages", "now"],
  operator: ["project.name", "project.tools", "runbooks", "runbooks.name", "runbooks.cto", "runbooks.text", "now"],
  product: [
    ...team, ...owner, "project.goal", "project.reality_test", "asked_by", "product.ask", "product.path", "product.unread",
    "product.reply", "product.trial", "milestone.title", "serve.how", "now"
  ]
}

export const readPrompt = Effect.fnUntraced(function*(name: PromptName) {
  const path = `roles/${name}.md`
  const { text, source } = yield* read(path)
  yield* Effect.try({
    try: () => slotsRead(parseTemplate(text), Schema.is(GuideRole)(name) ? promptSlots[name] : []),
    catch: (error) => new Unavailable({ needs: source, says: error instanceof Error ? error.message : String(error) })
  })
  return { path: nameOf(path), text }
})

const GuideList = Schema.Struct({ format: Format, guides: Schema.Record(GuideRole, Schema.Array(Slug)) })

/** A replacement names only guides shipped with mstack. Check even the roles nobody has opened yet. */
export const readGuides = Effect.fnUntraced(function*() {
  const { text, source } = yield* read("guides.yaml")
  const damaged = ({ says }: { readonly says: string }) => new Unavailable({ needs: source, says })
  const yaml = yield* Effect.fromResult(parseYaml(text)).pipe(Effect.mapError(damaged))
  const { guides } = yield* Effect.fromResult(decodeWith(GuideList, "guides")(yaml)).pipe(Effect.mapError(damaged))
  const files = yield* Files
  const work = join(yield* folder, "work")
  for (const id of new Set(Object.values(guides).flat())) {
    if (!instruction.test(`work/${id}.md`) || (yield* files.info(join(work, `${id}.md`)))?.kind !== "file") {
      return yield* damaged({ says: `there is no guide at guidance/work/${id}.md` })
    }
  }
  return guides
})

const Header = Schema.Struct({ says: Text })

/** A guide: when it is opened, in one line, and its text. */
export interface Guide {
  readonly id: Slug
  readonly says: string
  readonly text: string
}

export const readGuide = Effect.fnUntraced(function*(id: Slug): Effect.fn.Return<Guide, Unavailable | FileFailed, Files> {
  const path = `work/${id}.md`
  const { text, source } = yield* read(path)
  const damaged = (says: string) => new Unavailable({ needs: source, says })
  const [, header, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? []
  if (header === undefined || body === undefined) return yield* damaged("it has no header")
  const value = yield* Effect.fromResult(parseYaml(header)).pipe(Effect.mapError((refused) => damaged(refused.says)))
  const { says } = yield* Effect.fromResult(decodeWith(Header, "guide-header")(value)).pipe(Effect.mapError((refused) => damaged(refused.says)))
  return { id, says, text: body.trim() }
})
