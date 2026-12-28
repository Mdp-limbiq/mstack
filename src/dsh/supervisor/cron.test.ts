import { parseCronInput } from "@deepseek-ai/dsh-schedule"
import { expect, it } from "@effect/vitest"
import { Schema } from "effect"
import { Cron } from "../../core/schema/records/documents.ts"

const reads = (expression: string, time_zone = "UTC") => {
  try {
    return parseCronInput({ expression, time_zone }) !== undefined
  } catch {
    return false
  }
}

const good = ["* * * * *", "0 9 * * 1", "0 03 * * *", "00 09 * * 1-5", "0 9,8 * * *", "*/1 * * * *", "*/15,7 0-23/2 1-31 1,6-12 0,7", "59 23 31 12 7"]
const bad = [
  "0 9 * * MON", "0 9 1 JAN *", "99 * * * *", "0 24 * * *", "0 9 0 * *", "0 9 * 13 *", "0 9 * * 8", "5-1 * * * *", "*/0 * * * *", "1-9/0 * * * *",
  "5/2 * * * *", "1,,2 * * * *", ", * * * *", "- * * * *", "** * * * *", "*/ * * * *", "-1 * * * *", "0 9 * *", "0 9 * * 1 1", "0  9 * * 1", ""
]

it("a runbook has the hours that dsh reads, and no other ones", () => {
  for (const one of good) expect([one, Schema.is(Cron)(one), reads(one)]).toEqual([one, true, true])
  for (const one of bad) expect([one, Schema.is(Cron)(one)]).toEqual([one, false])
  // dsh reads two spaces as one, and a runbook has one
  for (const one of bad.filter((it) => !it.includes("  "))) expect([one, reads(one)]).toEqual([one, false])
})
