import { Schema } from "effect"
import { Format, ProjectName, Text, Time } from "../ids.ts"
import { when } from "../rule.ts"
import type { Rule } from "../rule.ts"

// The small files of the owner's computer.

/** `~/.mstack/machine.yaml`. */
export const Machine = Schema.Struct({ format: Format, keep_awake: Schema.optionalKey(Schema.Boolean) })
export type Machine = typeof Machine.Type

/** On, if nobody changed it or there is no file. */
export const keepAwake = (machine: Machine | undefined): boolean => machine?.keep_awake ?? true

/** `~/.mstack/projects.yaml`. */
export const ProjectEntry = Schema.Struct({
  name: ProjectName,
  /** On the computer where the team runs. */
  path: Text,
  /** A name of `~/.ssh/config`. `null`: this computer. */
  host: Schema.NullOr(Text),
  /** The folder of its controller, on the owner's computer. */
  controller: Schema.NullOr(Text)
})
export type ProjectEntry = typeof ProjectEntry.Type

export const Projects = Schema.Struct({ format: Format, projects: Schema.Array(ProjectEntry) })
export type Projects = typeof Projects.Type

export const projectsRules: ReadonlyArray<Rule<Projects>> = [
  {
    id: "project-once",
    satisfy: "Give each project its own name",
    broken: ({ projects }) => projects.flatMap(({ name }, at) => when(projects.findIndex((one) => one.name === name) !== at, `${name} is there twice`))
  }
]

export const ChatTool = Schema.Literals(["claude", "codex"])
export type ChatTool = typeof ChatTool.Type

export const Chat = Schema.Struct({ tool: ChatTool, id: Text, registered_at: Time })
export type Chat = typeof Chat.Type

const chat = Schema.optionalKey(Schema.NullOr(Chat))

/** `controller.yaml` of the folder of a chat: of one project, or of several by their names. */
export const OneProjectController = Schema.Struct({ format: Format, project: Text, host: Schema.optionalKey(Schema.NullOr(Text)), chat })
export const PortfolioController = Schema.Struct({ format: Format, projects: Schema.NonEmptyArray(ProjectName), chat })
export const Controller = Schema.Union([OneProjectController, PortfolioController])
export type Controller = typeof Controller.Type
