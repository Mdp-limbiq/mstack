import { Schema } from "effect"
import { Hour, ItemId, Text, Time, TimeZone } from "../ids.ts"
import { when } from "../rule.ts"
import { base, fromOldSystem, oneOfMany, recordKind, under } from "./record.ts"

/** A limit that the owner put in this request, and that holds for nothing else. */
export const RequestLimit = Schema.Struct({
  /** As the owner said it. */
  words: Text,
  not_between: Schema.NullOr(Schema.Tuple([Hour, Hour])),
  time_zone: TimeZone,
  until_used_percent: Schema.NullOr(Schema.Finite.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 100 }))))
})
export type RequestLimit = typeof RequestLimit.Type

export const RequestState = Schema.Literals(["draft", "confirmed", "taken", "done", "accepted", "withdrawn"])
export type RequestState = typeof RequestState.Type

export const RequestRisk = Schema.Literals(["Low", "Medium", "High"])

export const Request = Schema.Struct({
  ...base,
  state: RequestState,
  risk: Schema.optionalKey(RequestRisk),
  items: Schema.Array(ItemId),
  limit: Schema.NullOr(RequestLimit),
  /** A limit that the owner did not confirm yet. The one above holds until then. */
  limit_draft: Schema.NullOr(RequestLimit),
  /** What was run and what it showed, if the general CTO said it. */
  evidence: Schema.NullOr(Schema.Array(Text)),
  /** What the controller opened or ran, and what it saw, if it said it. */
  tried: Schema.NullOr(Text),
  /** The owner's words, when they asked for the product role. */
  product_asked: Schema.optionalKey(Schema.NullOr(Text)),
  /** Only in the ones from before 2026-12-24. */
  product: Schema.optionalKey(Schema.NullOr(Schema.Struct({ way: Schema.String, why: Text, at: Time })))
})
export type Request = typeof Request.Type

export const requestRecord = recordKind({
  kind: "request",
  path: oneOfMany("requests"),
  form: "markdown",
  header: Request,
  headings: ["Pedido"],
  rules: [
    {
      id: "request-text",
      satisfy: "Write under `## Pedido` the text that the owner confirms",
      broken: (record) => when(!fromOldSystem(record) && under(record, "Pedido") === "", "it does not say what is asked")
    },
    {
      id: "request-limit",
      satisfy: "Say hours in `not_between` or a share of the plan in `until_used_percent`. Nothing else can be held",
      broken: ({ header }) =>
        (["limit", "limit_draft"] as const).flatMap((field) => {
          const limit = header[field]
          if (limit === null) return []
          return [
            ...when(limit.not_between === null && limit.until_used_percent === null, `\`${field}\` holds nothing`),
            ...when(limit.not_between !== null && limit.not_between[0] === limit.not_between[1], `the two hours of \`${field}\` are the same`)
          ]
        })
    },
    {
      id: "request-items",
      satisfy: "Tie it to the items that do it",
      broken: (record) =>
        when(!fromOldSystem(record) && ["taken", "done", "accepted"].includes(record.header.state) && record.header.items.length === 0, `it is \`${record.header.state}\` and has no item`)
    }
  ]
})
