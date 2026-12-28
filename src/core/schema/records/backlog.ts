import { Schema } from "effect"
import { ChangeKind, Commit, DatedId, ItemId, Line, MilestoneId, NotRecorded, Text } from "../ids.ts"
import { when } from "../rule.ts"
import { base, oneOfMany, recordKind } from "./record.ts"

export const ItemState = Schema.Literals(["proposed", "open", "blocked", "done", "dropped"])
export type ItemState = typeof ItemState.Type

/** Paths, or `unknown`. Shared with the change that the item becomes. */
export const Touches = Schema.Union([Schema.Array(Text), Schema.Literal("unknown")])
export type Touches = typeof Touches.Type

export const BacklogItem = Schema.Struct({
  ...base,
  id: ItemId,
  line: Line,
  milestone: Schema.NullOr(MilestoneId),
  priority: Schema.Int,
  state: ItemState,
  /** `null` only while it is `proposed`. */
  request: Schema.NullOr(Schema.Union([DatedId, Schema.Literal("upkeep"), NotRecorded])),
  after: Schema.Array(ItemId),
  /** A decision, or a sentence. */
  blocked_by: Schema.NullOr(Text),
  serves: Schema.optionalKey(Schema.String),
  opens: Schema.Literals(["itself", "cto"]),
  kind: Schema.optionalKey(ChangeKind),
  goal: Schema.optionalKey(Text),
  left_out: Schema.optionalKey(Text),
  proof: Schema.optionalKey(Text),
  touches: Schema.optionalKey(Touches),
  marked_at: Schema.optionalKey(Schema.NullOr(Commit))
})
export type BacklogItem = typeof BacklogItem.Type

const prepared = ["goal", "touches"] as const

export const backlogRecord = recordKind({
  kind: "backlog",
  path: oneOfMany("backlog"),
  form: "markdown",
  header: BacklogItem,
  headings: [],
  rules: [
    {
      id: "backlog-opens-itself",
      satisfy: "Fill `goal` and `touches`, or write `opens: cto`",
      broken: ({ header }) => {
        const missing = prepared.filter((field) => header[field] === undefined || (field === "touches" && (header.touches === "unknown" || header.touches?.length === 0)))
        return when(header.opens === "itself" && missing.length > 0, `it opens by itself and has no ${missing.join(", ")}`)
      }
    },
    {
      id: "backlog-blocked",
      satisfy: "`blocked_by` has a decision or a sentence when the state is `blocked`, and is null in any other",
      broken: ({ header }) => when((header.state === "blocked") !== (header.blocked_by !== null), `the state is \`${header.state}\` and \`blocked_by\` does not go with it`)
    },
    {
      id: "backlog-request",
      satisfy: "Name the confirmed request that it belongs to, or `upkeep`",
      broken: ({ header }) => when(header.state !== "proposed" && header.request === null, `it is \`${header.state}\` and belongs to no request`)
    }
  ]
})
