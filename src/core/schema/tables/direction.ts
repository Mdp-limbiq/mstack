import { Schema } from "effect"
import { Sender } from "../address.ts"
import { ChangeName, Positive, Sha256, Text, Time } from "../ids.ts"
import { table, words, YesNo } from "./table.ts"

export const DirectionTo = Schema.Literals(["writer", "reviewer"])
export type DirectionTo = typeof DirectionTo.Type

/** A CTO direction or the supervisor returning an old records folder. */
export const directionTable = table(
  "direction",
  {
    change: ChangeName,
    /** `null` when the duty that passed up was of a writer that had submitted nothing. */
    submission: Schema.NullOr(Positive),
    to: DirectionTo,
    text_path: Text,
    text_sha256: Sha256,
    /** True for a ruling after the review stop. Its text must still bind the exact failed review. A store of before can also have true. */
    one_more: YesNo,
    by: Sender,
    at: Time
  },
  `create table direction (
    change text not null,
    submission integer,
    "to" text not null check ("to" in (${words(DirectionTo)})),
    text_path text not null,
    text_sha256 text not null,
    one_more integer not null check (one_more in (0, 1)),
    "by" text not null,
    at text not null,
    primary key (change, at)
  ) strict`
)
export type DirectionRow = typeof directionTable.row.Type
