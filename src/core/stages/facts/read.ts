import { Effect, Schema } from "effect"
import { requestRisk } from "../../architectures/risk.ts"
import { Refused } from "../../schema/errors.ts"
import { ChangeName, DatedId, Slug } from "../../schema/ids.ts"
import type { Suite, TreeKey } from "../../schema/ids.ts"
import { dangerOf } from "../../schema/records/mstack-yaml.ts"
import { ctoOfChange } from "../../schema/records/project.ts"
import { reviewLimit } from "../../schema/records/review.ts"
import type { ChangeRow, SubmissionRow } from "../../schema/tables/index.ts"
import { Git } from "../../services/platform.ts"
import type { GitError } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import type { ChangeFacts } from "../../services/stages.ts"
import type { ProjectTables, Reads } from "../../services/store.ts"
import { checksNow } from "./checks-now.ts"
import { filesOf, isInside, thatMeet } from "./paths.ts"
import { resolutionOf } from "./resolution.ts"

export const noSuchChange = (name: string, says = `there is no change \`${name}\``) =>
  new Refused({ rule: "no-such-change", says, satisfy: "`mstack status` has the names of the open ones" })

/** What a commit changed since its change was opened. It never changes, so it is asked for once. */
export type FilesSince = (change: ChangeRow, last: SubmissionRow) => Effect.Effect<ReadonlyArray<string>, GitError, Git>

export const changedSince = Effect.fnUntraced(function*(project: string, { opened_base }: ChangeRow, { commit }: SubmissionRow) {
  return filesOf(yield* (yield* Git).changedFiles(project, opened_base, commit))
})

/** An undo returns to a state already approved. Only the opening intent says what it undoes. */
const isUndo = Schema.is(Schema.Struct({ undoes: ChangeName }))

/** A decision can come after the submission, so read it again each time. */
const needsArchitecture = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, { name, item, kind }: ChangeRow) {
  // Pages have no item, so no architecture could name them, and handing them over lets nothing else in
  if (kind === "document") return false
  const opening = yield* reads.row("intent", { kind: "open", subject: name }, { order: ["-at"] })
  if (isUndo(opening?.data)) return false
  return item === null || !(yield* (yield* Records).list("architecture"))
    .some(({ value: { header } }) => header.state === "decided" && header.items.includes(item))
})

/** Everything that decides the stage of a change. `reads` is the store, or the transaction that is open. */
export const readFacts = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, name: ChangeName, filesSince: FilesSince) {
  const change = yield* reads.row("change", { name })
  if (change === undefined || change.state === "opening") return yield* noSuchChange(name)
  const records = yield* Records
  const project = (yield* records.get("project")).value.header
  const { level } = project
  const yaml = yield* records.mstackYaml()
  const id = change.item === null ? undefined : (yield* records.find("backlog", change.item))?.value.header.request
  const request = Schema.is(DatedId)(id) ? yield* records.find("request", id) : undefined
  const highRisk = request !== undefined && (yield* requestRisk(request)) === "High"

  const submissions = yield* reads.rows("submission", { change: name }, { order: ["number"] })
  const last = submissions.at(-1)
  // A submission may touch a path that the change did not name when it opened.
  const danger = dangerOf(yaml)
  const plannedDanger = level === "experiment" && change.touches !== "unknown" && thatMeet(change.touches, danger).length > 0
  const inspect = change.state === "open" || (level === "experiment" && !highRisk && !plannedDanger)
  const files = last === undefined || danger.length === 0 || !inspect ? [] : yield* filesSince(change, last)
  const touched = danger.filter((path) => files.some((file) => isInside(file, path)))
  const submittedDanger = touched.length > 0
  const architectureDue = change.state === "open" && submittedDanger && (yield* needsArchitecture(reads, change)) ? touched : []
  const attemptsOn = (tree_key: TreeKey | null | undefined, suite: Suite) =>
    tree_key == null ? Effect.succeed([]) : reads.rows("check_result", { tree_key, suite }, { order: ["attempt"] })
  const quick = yield* attemptsOn(last?.quick_key, "quick")
  const full = yield* attemptsOn(last?.full_key, "full")

  const facts = {
    change,
    highRisk,
    submittedDanger,
    architectureDue,
    level: level === "experiment" && (highRisk || plannedDanger || submittedDanger) ? "pilot" : level,
    // What a submission was handed over with counts, also when `mstack.yaml` changed after it
    hasQuick: last === undefined ? yaml.checks.quick !== undefined : last.quick_key !== null,
    submissions,
    last,
    quick: checksNow(quick),
    full: checksNow(full),
    attempts: [...quick, ...full],
    reviews: yield* reads.rows("review", { subject_kind: "change", subject: Slug.make(name) }, { order: ["submission", "at"] }),
    directions: yield* reads.rows("direction", { change: name }, { order: ["at"] }),
    approvals: yield* reads.rows("approval", { change: name }, { order: ["at"] }),
    batches: yield* reads.rows("batch_member", { change: name }, { order: ["batch"] })
  } satisfies ChangeFacts
  const reviewResolution = change.state === "open" ? yield* resolutionOf(facts, ctoOfChange(project, change), reviewLimit) : undefined
  return { ...facts, ...(reviewResolution === undefined ? {} : { reviewResolution }) }
})
