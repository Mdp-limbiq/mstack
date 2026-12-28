import { Context } from "effect"
import type { Effect } from "effect"
import type { Address, MethodRole } from "../schema/address.ts"
import type { Unavailable } from "../schema/errors.ts"
import type { ChangeName, Sha256, Slug } from "../schema/ids.ts"
import type { Need } from "./capabilities.ts"
import type { ChatTool } from "../program/caller.ts"
import type { RecordsError } from "./records.ts"

export type GuidanceError = RecordsError | Unavailable

export interface BriefLine {
  readonly text: string
  /** The file, record or row that it comes from. */
  readonly source: string
}

export interface Brief {
  /** With both ends trimmed, as dsh gives it to the model. */
  readonly text: string
  readonly sha256: Sha256
  readonly words: number
  readonly lines: ReadonlyArray<BriefLine>
  /** The two parts of `text`: what stays the same while the conversation lasts, and what goes in the message of a turn. */
  readonly system: string
  readonly turn: string
  /** What the session needs to try this project or review this patch. */
  readonly missing: ReadonlyArray<Missing>
}

export interface Missing {
  readonly need: Need
  readonly says: string
}

/** The prompts and the guides in `guidance/`. */
export class Guidance extends Context.Service<Guidance, {
  /**
   * Built from the records of now. Whoever opens a session keeps the text in a file, and gives that same file each time
   * that it is resumed. Refuses with `no-such-address`. `asking`: the registered chat, when it is the one that asks.
   */
  readonly brief: (address: Address, has: ReadonlySet<Need>, asking?: { readonly tool: ChatTool }) => Effect.Effect<Brief, GuidanceError>
  /** Whether passing this submission requires the two safety answers. */
  readonly danger: (change: ChangeName) => Effect.Effect<boolean, GuidanceError>
  /** The guides of a role, for the provider of skills. */
  readonly guides: (role: MethodRole) => Effect.Effect<ReadonlyArray<{ readonly id: Slug; readonly says: string }>, GuidanceError>
  /** The text of one. Refuses with `not-for-controller` when the chat asks for one of the roles. */
  readonly guide: (id: Slug, role: MethodRole) => Effect.Effect<string, GuidanceError>
}>()("mstack/Guidance") {}
