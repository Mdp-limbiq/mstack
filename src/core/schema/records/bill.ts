import { Schema } from "effect"
import { Amount, Text, Time } from "../ids.ts"
import { rowsFile } from "./rows.ts"

/** `2027-01`. */
export const Month = Schema.String.pipe(Schema.check(Schema.isPattern(/^\d{4}-(0[1-9]|1[0-2])$/, { expected: "a month, such as 2027-01" })))

/** What a provider asks for one month. While the month goes on, each reading of it is another row, and the last one counts. */
export const Bill = Schema.Struct({
  at: Time,
  /** As the cost of the stage names it. */
  provider: Text,
  month: Month,
  amount: Schema.FiniteFromString.pipe(Schema.decodeTo(Amount)),
  currency: Text
})
export type Bill = typeof Bill.Type

export const billRows = rowsFile({
  path: "infrastructure/bills.tsv",
  columns: ["at", "provider", "month", "amount", "currency"],
  row: Bill,
  cells: ({ amount, ...rest }) => ({ ...rest, amount: String(amount) })
})
