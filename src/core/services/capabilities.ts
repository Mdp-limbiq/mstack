import { Context, Schema } from "effect"
import type { Effect } from "effect"
import type { Unavailable } from "../schema/errors.ts"
import type { ChangeKind, Day, TeamRole, Time } from "../schema/ids.ts"
import type { FileFailed } from "./platform.ts"

export const Need = Schema.Literals(["subagents", "web", "browser", "ios-simulator", "computer-use", "mcp", "image-input", "image-output"])
export type Need = typeof Need.Type

/** What a role, or the owner's chat, can really do. It is asked and never read from a document. */
export interface Capability {
  /** `null`: of the computer, for everybody. */
  readonly role: TeamRole | null
  readonly name: Need
  readonly there: boolean
  /** Of the program that has it. When it changes, it is asked again. */
  readonly version: string | undefined
  /** How it was tried, or why it is not there. */
  readonly says: string
  readonly asked_at: Time
}

export interface UsedCapability {
  readonly role: TeamRole
  /** Of the change of those sessions, and `null` when they had none. */
  readonly kind: ChangeKind | null
  /** A skill, a tool, or `researcher`. */
  readonly name: string
  readonly sessions: number
  /** How many sessions of that role and that kind did anything, so that a 0 says something. */
  readonly of: number
  readonly times: number
}

/** Implemented by B12, `src/core/capabilities`. */
export class Capabilities extends Context.Service<Capabilities, {
  readonly known: Effect.Effect<ReadonlyArray<Capability>, Unavailable | FileFailed>
  /** Asks again, opening each tool that the project names. */
  readonly probe: Effect.Effect<ReadonlyArray<Capability>, Unavailable | FileFailed>
  /** Counted from dsh's own log. */
  readonly used: (since?: Day) => Effect.Effect<ReadonlyArray<UsedCapability>, Unavailable | FileFailed>
}>()("mstack/Capabilities") {}
