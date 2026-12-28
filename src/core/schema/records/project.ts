import { Schema, SchemaGetter } from "effect"
import { printAddress, roleOf } from "../address.ts"
import type { Address } from "../address.ts"
import { ChangeKind, Count, Effort, Format, Level, Line, PoolId, Positive, TeamRole, teamRoles, Text } from "../ids.ts"
import { when } from "../rule.ts"
import type { Rule } from "../rule.ts"
import { base, only, recordKind, retiredField } from "./record.ts"
import type { RecordOf } from "./record.ts"

/** A model or an effort that takes the place of the one of the row, and only what it names. */
export const RoleChoice = Schema.Struct({ model: Schema.optionalKey(Text), effort: Schema.optionalKey(Effort) })
export type RoleChoice = typeof RoleChoice.Type

export const RoleRow = Schema.Struct({
  model: Text,
  effort: Effort,
  pool: PoolId,
  by_kind: Schema.optionalKey(Schema.Record(ChangeKind, Schema.optionalKey(RoleChoice))),
  by_danger: Schema.optionalKey(RoleChoice),
  after_two_failures: retiredField
})
export type RoleRow = typeof RoleRow.Type

const rowKey = new RegExp(`^(${teamRoles.join("|")})(/[a-z0-9]+(-[a-z0-9]+)*)?$`)
/** `writer`, or `writer/web` for the one of a line. */
export const RoleKey = Schema.String.pipe(
  Schema.check(Schema.isPattern(rowKey, { expected: "a role, or a role and a line, such as writer or line-cto/web" })),
  Schema.brand("RoleKey")
)
export type RoleKey = typeof RoleKey.Type

// A retired role in an old tool list grants no session access.
const ToolRoles = Schema.NonEmptyArray(Schema.Literals([...teamRoles, "swarm-lead"])).pipe(Schema.decodeTo(Schema.Array(TeamRole), {
  decode: SchemaGetter.transform((roles) => roles.filter((role) => role !== "swarm-lead")),
  encode: SchemaGetter.transform(([first, ...rest]) => [first ?? "swarm-lead", ...rest])
}))

const Tool = Schema.Struct({
  command: Schema.NonEmptyArray(Text),
  roles: ToolRoles,
  slots: Schema.optionalKey(Positive)
})

export const Capabilities = Schema.Struct({
  browser: Schema.optionalKey(Tool),
  "ios-simulator": Schema.optionalKey(Tool),
  "computer-use": Schema.optionalKey(Tool),
  mcp: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Text,
        command: Schema.NonEmptyArray(Text),
        roles: ToolRoles,
        writes: Schema.Boolean
      })
    )
  )
})
export type Capabilities = typeof Capabilities.Type

export const Project = Schema.Struct({
  ...base,
  name: Text,
  goal: Text,
  reality_test: Text,
  level: Level,
  /** Where the product is meant to run, by the names the owner uses. */
  environments: Schema.optionalKey(Schema.Array(Text)),
  owner_language: Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-z]{2}$/, { expected: "a language in two letters, such as es" }))),
  lines: Schema.NonEmptyArray(Line),
  // Ignore the unused model rows of 2.0.3, including overrides for a line.
  roles: Schema.Record(Schema.String, Schema.toEncoded(RoleRow)).pipe(Schema.decodeTo(Schema.Record(RoleKey, RoleRow), {
    decode: SchemaGetter.transform((rows) => Object.fromEntries(Object.entries(rows).filter(([key]) => key.split("/")[0] !== "swarm-lead"))),
    encode: SchemaGetter.passthrough()
  })),
  capabilities: Schema.optionalKey(Capabilities),
  limits: Schema.Struct({
    open_changes: Schema.Union([Schema.Literal("none"), Positive]),
    review_rounds: retiredField
  }),
  retention_days: Count,
  /** Only `init` writes it, and it never changes. Its presence says that the project has a product sheet. */
  started_on: Schema.optionalKey(Format)
})
export type Project = typeof Project.Type

// ---------------------------------------------------------------- the lines

/** In every project. Its CTO is `infrastructure-cto`. */
export const infrastructureLine = Line.make("infrastructure")

type WithLines = Pick<Project, "lines">
export const productLines = ({ lines }: WithLines): ReadonlyArray<Line> => lines.filter((line) => line !== infrastructureLine)

/** Where what is of no line goes. */
export const firstLine = (project: WithLines): Line => productLines(project)[0] ?? project.lines[0]!

export const ctoOfLine = (_project: WithLines, line: Line): Address =>
  printAddress(line === infrastructureLine ? { role: "infrastructure-cto" } : { role: "line-cto", line })

/** What the documenter writes is of no line, so it is of the general CTO. With no `writer`, it is the one of the line. */
export const ctoOfChange = (project: WithLines, { line, writer }: { readonly line: Line; readonly writer?: Address | undefined }): Address =>
  writer !== undefined && roleOf(writer) === "documenter" ? printAddress({ role: "general-cto" }) : ctoOfLine(project, line)

/** The row of a role in a line: its own, or the one of the role. */
export const roleRow = (project: Project, role: TeamRole, line?: Line): RoleRow | undefined => {
  const rows: Readonly<Record<string, RoleRow>> = project.roles
  return (line === undefined ? undefined : rows[`${role}/${line}`]) ?? rows[role]
}

const modelsOf = (row: RoleRow | undefined): ReadonlySet<string> =>
  new Set(
    row === undefined
      ? []
      : [row, ...Object.values(row.by_kind ?? {}), row.by_danger].flatMap((choice) => choice?.model ?? [])
  )

/** The table checks skip this rule when the pools of the project have only one model. */
export const reviewerHasOtherModel: Rule<Project> = {
  id: "reviewer-other-model",
  satisfy: "Give the reviewer another model: a second look by the same one finds less",
  broken: (project) =>
    [undefined, ...project.lines].flatMap((line) => {
      const writer = modelsOf(roleRow(project, "writer", line))
      const shared = [...modelsOf(roleRow(project, "reviewer", line))].filter((model) => writer.has(model))
      return when(shared.length > 0, `the reviewer${line === undefined ? "" : ` of ${line}`} has a model of the writer: ${shared.join(", ")}`)
    })
}

const rowsNameLines: Rule<RecordOf<Project>> = {
  id: "project-role-line",
  satisfy: "Add the line to `lines`, or take the row out",
  broken: ({ header }) =>
    Object.keys(header.roles).flatMap((key) => {
      const line = key.split("/")[1]
      return when(line !== undefined && !header.lines.some((one) => one === line), `the row \`${key}\` names a line that the project does not have`)
    })
}

export const projectRecord = recordKind({
  kind: "project",
  path: only("project.yaml"),
  form: "yaml",
  header: Project,
  headings: [],
  rules: [rowsNameLines]
})
