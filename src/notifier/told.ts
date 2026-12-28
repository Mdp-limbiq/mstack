import { Effect, Schema } from "effect"
import { Unavailable } from "../core/schema/errors.ts"
import { Text } from "../core/schema/ids.ts"

/**
 * As much as mstack reads of the JSON that Claude Code and Codex give to their hooks. The two use the same names. What
 * one of them does not have is optional, and what mstack does not know passes.
 */
const Told = Schema.fromJsonString(Schema.Struct({
  session_id: Text,
  /** Only inside a subagent. In Codex `session_id` is then the one of the chat. */
  agent_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** `SessionStart`: `compact` when it goes on after a compaction. */
  source: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** `UserPromptSubmit`: what starts the turn. Nobody saw yet whether a wake calls this hook too. */
  prompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** `Stop`: the turn goes on because a hook asked for it. */
  stop_hook_active: Schema.optionalKey(Schema.Boolean),
  last_assistant_message: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** `Stop` of Claude Code: what runs in the background of this chat. Only a shell has its `command`. */
  background_tasks: Schema.optionalKey(Schema.Array(Schema.Unknown))
}))
export type Told = typeof Told.Type

/** Code 3 and never 2: with a 2, the two applications throw away what the owner wrote. */
export const readTold = (given: string | undefined) =>
  Schema.decodeUnknownEffect(Told)(given ?? "").pipe(
    Effect.mapError(() => new Unavailable({ needs: "the application of this chat", says: "it gave its hook something that mstack does not know" }))
  )

const isCommand = Schema.is(Schema.Struct({ command: Schema.String }))
/** `mstack wait`, also with the whole path of the program and in quotes. */
const wait = /(?:^|[\s;&|(/"'])mstack(?:\.mjs)?["']?\s+wait(?:$|[\s;&|)"'<>])/

export const runsWait = (tasks: ReadonlyArray<unknown>): boolean => tasks.some((one) => isCommand(one) && wait.test(one.command))
