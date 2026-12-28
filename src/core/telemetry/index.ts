import { Effect, Schema } from "effect"
import { Unavailable } from "../schema/errors.ts"
import type { Day } from "../schema/ids.ts"
import { DigestLine, digestLines } from "../schema/telemetry.ts"
import { architectureFigures } from "./architectures.ts"
import { dutyFigures } from "./duties.ts"
import { guideFigures } from "./guides.ts"
import type { Figure } from "./lines.ts"
import { readLists } from "./lists.ts"
import { figuresOfEachDay } from "./of-each-day.ts"
import { callFigures, completeSince, failureFigures } from "./programs.ts"
import { hashOfProject } from "./project.ts"
import { timeFigures } from "./session-times.ts"
import { changeFigures, checkFigures, checkWeeks, reviewFigures, tokenFigures } from "./work.ts"

// The digest of one project: 17-telemetry.md. It reads what the project has and changes nothing in it.

/** By day, in each day by kind as the page has them, and then always in the same order. */
const inOrder = (kinds: ReadonlyArray<string>, all: ReadonlyArray<Figure>): ReadonlyArray<Figure> =>
  all.map((one) => ({ one, key: `${one.day} ${kinds.indexOf(one.kind)} ${JSON.stringify(one)}` }))
    .toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ one }) => one)

export const digest = Effect.fnUntraced(function*(since: Day) {
  const lists = yield* readLists
  const lines = digestLines(lists)
  const all: ReadonlyArray<Figure> = [
    ...yield* callFigures(since, lines),
    ...yield* failureFigures(since, lines),
    ...yield* checkFigures(since),
    ...yield* checkWeeks(since),
    ...yield* reviewFigures(since),
    ...yield* changeFigures(since),
    ...yield* tokenFigures(since, lines),
    ...yield* architectureFigures(since),
    ...yield* timeFigures(since),
    ...yield* figuresOfEachDay(since),
    ...yield* dutyFigures(since),
    ...yield* guideFigures(since, lines)
  ]
  const sorted = inOrder(Object.keys(lines), all)

  const project = yield* hashOfProject
  const complete_since = yield* completeSince(since)
  const first = complete_since === undefined ? undefined : sorted.find(({ kind }) => kind === "calls")
  const encode = Schema.encodeUnknownEffect(DigestLine(lists), { onExcessProperty: "error" })
  return yield* Effect.forEach(sorted, (one) => {
    const { kind, ...its } = one
    return encode({ kind, project, ...its, ...(one === first ? { complete_since } : {}) }).pipe(
      // What the schema says of it has the value, and this goes to who asked
      Effect.mapError(() => new Unavailable({ needs: "the digest", says: `a line of \`${kind}\` has something that is not in its lists, and it is not printed` }))
    )
  })
})
