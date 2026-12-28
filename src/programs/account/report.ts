import { Effect, Layer, Stream } from "effect"
import { accountReport as report, architectureReport } from "../../core/accounts/report.ts"
import type { ReportRow } from "../../core/accounts/report.ts"
import { program } from "../../core/program/contract.ts"
import { accountReport } from "../../core/program/contracts/account/report.ts"
import { layerRecords } from "../../core/records/index.ts"
import { Misused } from "../../core/schema/errors.ts"
import { layerStore } from "../../core/state/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import { table } from "./table.ts"

const number = new Intl.NumberFormat("en-US")
const money = (usd: number | null) => usd === null ? "?" : usd.toFixed(2)

const used = ["in", "from the cache", "into the cache", "out", "searches"]

/** 98% of what goes in was in the cache, so the three figures go apart, and one alone would say nothing. */
const printedByArchitecture = (rows: ReadonlyArray<ReportRow>): string =>
  table([
    ["architecture", "kind", "level", "sessions", "in, not in the cache", "out", "in, from the cache", "USD"],
    ...rows.map((one) => [
      one.architecture!,
      one.architecture_kind ?? "?",
      one.level?.toString() ?? "?",
      String(one.sessions),
      ...[one.tokens_in + one.tokens_written, one.tokens_out, one.tokens_cached].map((count) => number.format(count)),
      money(one.usd)
    ])
  ]).join("\n")

const printed = (rows: ReadonlyArray<ReportRow>): string => {
  if (rows.length === 0) return "Nothing was used yet."
  if (rows[0]?.architecture !== undefined) return printedByArchitecture(rows)
  const isByRole = rows.some(({ role }) => role !== null)
  const hasWaits = rows.some(({ hours_waited }) => hours_waited !== undefined)
  const head = isByRole
    ? ["role", "at the price of", ...used, "USD", ...(hasWaits ? ["hours waited"] : [])]
    : ["model", ...used, "USD", "changes", "first reviews passed"]
  return table([head, ...rows.map((one) => {
    const used = [one.tokens_in, one.tokens_cached, one.tokens_written, one.tokens_out, one.searches].map((count) => number.format(count))
    return isByRole
      ? [one.model === null ? one.role! : "", one.model ?? "its own models", ...used, money(one.usd), ...(hasWaits ? [one.hours_waited?.toString() ?? ""] : [])]
      : [one.model!, ...used, money(one.usd), String(one.changes), `${one.first_reviews_passed} of ${one.first_reviews}`]
  })]).join("\n")
}

export default program(accountReport, {
  only: {
    run: ({ by = "role", waits = false }) =>
      Stream.fromIterableEffect(Effect.gen(function*() {
        if (waits && by !== "role") return yield* new Misused({ says: "`--waits` is by role: it goes with `--by role`" })
        return by === "architecture" ? yield* architectureReport : yield* report({ by, waits })
      })),
    printAll: printed
  }
}, Layer.provideMerge(Layer.mergeAll(layerStore, layerRecords), layerSystem))
