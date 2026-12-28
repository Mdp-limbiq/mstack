import { Schema } from "effect"
import { Address, Sender } from "./address.ts"
import { Subject, Uuid } from "./ids.ts"
import type { ChangeName } from "./ids.ts"
import { longestBody, MessageKind, Wakes } from "./messages.ts"

// A message as it is on the board. What the board does not have a field for is a label, and a label is a short text.

/** `change/<name>`, `project`, or `owner` for what goes to and from the controller. */
export const Channel = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^(project|owner|change\/[a-z0-9]+(-[a-z0-9]+)*)$/, { expected: "project, owner or change/<name>" })),
  Schema.brand("Channel")
)
export type Channel = typeof Channel.Type
export const changeChannel = (change: ChangeName): Channel => Channel.make(`change/${change}`)

export { Subject }

export const BoardLabels = Schema.Struct({
  from: Sender,
  to: Address,
  kind: MessageKind,
  subject: Subject,
  copy_to: Schema.optionalKey(Address),
  wakes: Wakes
})
export type BoardLabels = typeof BoardLabels.Type

/** `channel` or `re`: the package takes a reply by what it answers. */
export const BoardPost = Schema.Struct({
  id: Uuid,
  channel: Channel,
  /** The message that this one answers. */
  re: Schema.optionalKey(Uuid),
  text: Schema.String.pipe(Schema.check(Schema.isMaxLength(longestBody))),
  labels: BoardLabels
})
export type BoardPost = typeof BoardPost.Type
