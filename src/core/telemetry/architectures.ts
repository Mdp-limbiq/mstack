import { Effect } from "effect"
import { sessionsIn, usedByArchitectures } from "../accounts/by-architecture.ts"
import { Place } from "../program/place.ts"
import { layerRecords, recordsRef } from "../records/index.ts"
import type { Day } from "../schema/ids.ts"
import { Git } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { beforeDay, dayAt, noVersion, sumOf, together } from "./lines.ts"
import type { Figures } from "./lines.ts"

/** What the architectures of each kind and level used, by the role that did each part. `count` and `sessions` are the ones that used something on that day. */
export const architectureFigures = Effect.fnUntraced(function*(since: Day) {
  const { path } = yield* (yield* Place).project
  // Without the records nothing says a kind or a level, and the other kinds of the digest do not need them
  if ((yield* (yield* Git).resolve(path, recordsRef)) === undefined) return []
  const rows = yield* (yield* Store).rows("usage", { at: { after: beforeDay(since) } })
  const used = (yield* usedByArchitectures(rows)).flatMap(({ header, id, usage }) =>
    // One whose record cannot be read has no kind and no level to say
    header === null ? [] : usage.map((row) => ({ id, header, row })))
  return together(used, ({ header, row }) => ({ day: dayAt(row.at), architecture_kind: header.kind, level: header.level, role: row.role })).map(([its, all]) => ({
    kind: "architectures",
    ...noVersion,
    ...its,
    count: new Set(all.map(({ id }) => id)).size,
    sessions: sessionsIn(all.map(({ row }) => row)),
    // What was written in the cache was not in it
    tokens_in: sumOf(all, ({ row }) => row.tokens_in + row.tokens_written),
    tokens_cached: sumOf(all, ({ row }) => row.tokens_cached),
    tokens_out: sumOf(all, ({ row }) => row.tokens_out)
  })) satisfies Figures
}, Effect.provide(layerRecords))
