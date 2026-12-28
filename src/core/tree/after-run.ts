import { Clock, Effect } from "effect"
import { ItemId } from "../schema/ids.ts"
import type { Line, Suite, TreeKey } from "../schema/ids.ts"
import { firstLine } from "../schema/records/project.ts"
import type { CheckResultRow } from "../schema/tables/index.ts"
import type { Files } from "../services/platform.ts"
import type { Records } from "../services/records.ts"
import type { ProjectStore } from "../services/store.ts"
import { factsOf, raiseFlag } from "./flag.ts"
import { tailOf } from "./tail.ts"

// What several runs say together: a test that fails and then passes, and that nothing quick opens the reviews.

interface Needs {
  readonly store: ProjectStore
  readonly files: Files["Service"]
  readonly records: Records["Service"]
}

const week = 7 * 24 * 3600 * 1000
const timesInAWeek = 3

const failing = /\b(fail(s|ed|ure)?|not ok|error|panic(ked)?)\b|[✗✘×✖]/i
/** The lines that count and name no test. */
const counting = /^\W*(tests?|test files|test suites?|suites?|snapshots?|assertions?|total|duration|time|found|npm|mstack:)\b|exit code/i

/**
 * The lines of a log that name what failed, less the numbers that change from one run to another. mstack does not know what
 * a project runs, so two runs failed for the same test when one of these lines is the same.
 */
export const namesOfFailures = (tail: string): ReadonlyArray<string> => [
  ...new Set(
    tail.split("\n").filter((line) => failing.test(line) && !counting.test(line.trim()))
      // eslint-disable-next-line no-control-regex
      .map((line) => line.replaceAll(/\u001b\[[0-9;]*m/g, "").replaceAll(/\(?\b\d+([.,:]\d+)*\s*(ms|s|m)?\b\)?/g, "").replaceAll(/\s+/g, " ").trim())
      .filter((line) => line.length >= 8)
  )
]

/** The failed attempts that were followed by a pass on the same key, in the last week. One that was interrupted says nothing. */
const unstableRuns = Effect.fnUntraced(function*(store: ProjectStore) {
  const from = new Date((yield* Clock.currentTimeMillis) - week).toISOString()
  const rows = yield* store.rows("check_result", { started_at: { after: from as CheckResultRow["started_at"] } })
  const results = rows.filter(({ state }) => state === "passed" || state === "failed").sort((a, b) => a.attempt - b.attempt)
  return results.filter((row, at) =>
    row.state === "failed" &&
    results.slice(at + 1).find((one) => one.tree_key === row.tree_key && one.suite === row.suite)?.state === "passed"
  )
})

/** The third time in a week that a test fails and then passes, it becomes an item that a CTO opens or drops. */
export const noteUnstable = Effect.fnUntraced(function*({ files, records, store }: Needs, failed: CheckResultRow, line: Line | undefined) {
  const { kept } = yield* records.settings
  const namesIn = (row: CheckResultRow) =>
    row.log_path === null
      ? Effect.succeed<ReadonlyArray<string>>([])
      : tailOf(files, row.log_path, kept).pipe(Effect.map(namesOfFailures), Effect.catchTag("FileFailed", () => Effect.succeed<ReadonlyArray<string>>([])))
  const mine = yield* namesIn(failed)
  if (mine.length === 0) return
  const others = yield* Effect.forEach(yield* unstableRuns(store), (row) => Effect.map(namesIn(row), (names) => ({ row, names })))
  const test = mine.find((name) => others.filter(({ names }) => names.includes(name)).length >= timesInAWeek)
  if (test === undefined) return
  const items = yield* records.list("backlog")
  if (items.some(({ text, value }) => text.includes(test) && value.header.state !== "done" && value.header.state !== "dropped")) return
  const its = line ?? firstLine((yield* records.get("project")).value.header)
  const prefix = its.toUpperCase()
  const last = Math.max(0, ...items.flatMap(({ id }) => id.startsWith(`${prefix}-`) ? [Number(id.slice(prefix.length + 1)) || 0] : []))
  const id = ItemId.make(`${prefix}-${String(last + 1).padStart(3, "0")}`)
  const logs = others.filter(({ names }) => names.includes(test)).map(({ row }) => `- ${row.started_at}: ${row.log_path}`)
  yield* records.write({
    records: [{
      kind: "backlog",
      id,
      rev: 0,
      value: {
        header: {
          format: "2.0",
          rev: 1,
          id,
          line: its,
          milestone: null,
          priority: 100,
          state: "proposed",
          request: null,
          after: [],
          blocked_by: null,
          serves: "The checks say the same twice about the same code",
          opens: "cto"
        },
        before: `# A test fails and then passes with nothing changed\n\nThe line that names it: \`${test.replaceAll("`", "'")}\`\n\n${logs.join("\n")}\n`,
        sections: []
      }
    }],
    message: `Propose ${id}: an unstable test`,
    by: "check"
  })
})

/** One time in the life of the project, whatever becomes of the flag: a project may have a reason to go on with none. */
export const noteNoQuick = (store: ProjectStore) =>
  raiseFlag(store, {
    facts: factsOf("no-quick-checks"),
    subject: "quick-checks",
    text: "mstack.yaml has nothing in `checks.quick`, so every review waits for the full checks. Write there the command that finds most of the faults in under two minutes, " +
      "and leave the rest only in `checks.full`. If this project needs none, settle this with why. The work goes on meanwhile, and this is not said again."
  })

/** How many different trees failed one after the other for whoever asks. */
export const failuresInARow = Effect.fnUntraced(function*(store: ProjectStore, asked_by: CheckResultRow["asked_by"], suite: Suite) {
  const rows = yield* store.rows("check_result", { asked_by, suite, state: { in: ["passed", "failed"] } }, { order: ["-started_at"], limit: 20 })
  const keys = new Set<TreeKey>()
  for (const row of rows) {
    if (row.state === "passed") break
    keys.add(row.tree_key)
  }
  return keys.size
})
