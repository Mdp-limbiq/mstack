import { Context, Schema } from "effect"
import type { Effect } from "effect"
import type { Misused, Unavailable } from "../schema/errors.ts"
import type { ChatTool } from "./caller.ts"

/** A project of this computer, or of a server. */
export interface Project {
  readonly name: string
  /** Its folder, on the computer where the team runs. */
  readonly path: string
  /** The name of a server in `~/.ssh/config`, or null when the team runs here. */
  readonly host: string | null
  /** The folder of its controller, when it is known. */
  readonly controller: string | undefined
}

/** `~/.mstack/projects.yaml`, as much as finding a project needs. Unknown keys are for its own reader. */
export const KnownProjects = Schema.Struct({
  projects: Schema.Array(Schema.Struct({
    name: Schema.String,
    path: Schema.String,
    host: Schema.optionalKey(Schema.NullOr(Schema.String)),
    controller: Schema.optionalKey(Schema.NullOr(Schema.String))
  }))
})

/** `controller.yaml`, as much as finding the project and the registered chat needs. */
export const ControllerFile = Schema.Struct({
  project: Schema.optionalKey(Schema.NullOr(Schema.String)),
  projects: Schema.optionalKey(Schema.Array(Schema.String)),
  host: Schema.optionalKey(Schema.NullOr(Schema.String)),
  chat: Schema.optionalKey(Schema.NullOr(Schema.Struct({ tool: Schema.Literals(["claude", "codex"]), id: Schema.String })))
})

export interface ControllerFolder {
  readonly folder: string
  readonly chat: { readonly tool: ChatTool; readonly id: string } | undefined
  /** One, or several for a portfolio. */
  readonly projects: ReadonlyArray<Project>
  readonly isPortfolio: boolean
}

/** Where a program runs. The command line and the host each provide theirs. */
export class Place extends Context.Service<Place, {
  /** Fails with code 2 when there is none, or when a portfolio has several and none was named. */
  readonly project: Effect.Effect<Project, Misused | Unavailable>
  /** The ones of `projects.yaml`. */
  readonly projects: Effect.Effect<ReadonlyArray<Project>, Unavailable>
  /** Undefined outside of the folder of a controller. */
  readonly controller: Effect.Effect<ControllerFolder | undefined, Unavailable>
  /** The folder where the command was given. */
  readonly folder: string
  /** `~/.mstack`. */
  readonly mstackHome: string
  readonly env: Readonly<Record<string, string | undefined>>
}>()("mstack/Place") {}
