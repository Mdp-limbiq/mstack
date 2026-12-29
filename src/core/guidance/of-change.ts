import { Effect } from "effect"
import { titleOf } from "../schema/body.ts"
import { Refused } from "../schema/errors.ts"
import type { Address } from "../schema/address.ts"
import type { ChangeName } from "../schema/ids.ts"
import { ReviewText } from "../schema/records/review.ts"
import type { Finding } from "../schema/records/review.ts"
import type { Change } from "../schema/records/change.ts"
import type { SubmissionRow } from "../schema/tables/index.ts"
import { printAddress } from "../schema/address.ts"
import { Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import type { ChangeNow } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import { Workspaces } from "../services/workspaces.ts"
import { failedRun } from "../stages/say/checks.ts"
import { checksFor } from "../tree/check-yaml.ts"
import { fact, readKept, written } from "./known.ts"
import type { Known } from "./known.ts"
import { nowOf } from "./now.ts"
import { isUnder } from "./patch.ts"
import { factsOfReview } from "./questions.ts"
import { reviewDisposition } from "./review-disposition.ts"
import type { Fact, Slots } from "./template.ts"
import { bullets, code, cut, entriesFor, inline, mostWords, sentence, shortCommit } from "./words.ts"

// The slots of who writes a change and of who reviews it.

const theChange = Effect.fnUntraced(function*(name: ChangeName, address: Address) {
  const found = yield* (yield* Records).find("change", name)
  if (found === undefined) {
    return yield* new Refused({
      rule: "no-such-address",
      says: `there is no change \`${name}\`, so nobody is at \`${address}\``,
      satisfy: "Look at the changes that are open with `status`"
    })
  }
  return found
})

/** One that is in the records and not in the state is not being worked on. */
const stageOf = Effect.fnUntraced(function*(name: ChangeName, address: Address) {
  return yield* (yield* Stages).of(name).pipe(
    Effect.catchTag("Refused", (refused) =>
      refused.rule !== "no-such-change" ? Effect.fail(refused) : Effect.fail(
        new Refused({
          rule: "no-such-address",
          says: `nobody works on \`${name}\`, so nobody is at \`${address}\``,
          satisfy: "Look at the changes that are open with `status`"
        })
      ))
  )
})

const titled = Effect.fnUntraced(function*(change: Change) {
  if (change.item === null) return undefined
  const item = yield* (yield* Records).find("backlog", change.item)
  return item === undefined ? undefined : titleOf(item.value)
})

/** What the two prompts have in common. */
const slotsOfChange = (change: Change, path: string, at: string) => ({
  "change.name": fact(change.name, path),
  "change.goal": written(change.goal, path, { at, isLast: true }),
  "change.left_out": change.left_out === undefined ? undefined : written(change.left_out, path, { at, isLast: true }),
  "change.proof": change.proof === undefined ? undefined : written(change.proof, path, { at, isLast: true })
})

/** The text of `finding`, with what it blocks as words. */
const findingLine = ({ blocks, id, text }: Finding, most: number): string =>
  `**${id}${blocks === undefined ? "" : `, ${blocks.replaceAll("-", " ")}`}.** ${sentence(cut(text, most))}`

/** The first five, and where all of them are when that is not all. */
const whole = (lines: ReadonlyArray<string>, most: number, path: string): string => {
  const isAll = lines.length <= entriesFor(most) && !lines.some((line) => line.includes(" …"))
  return bullets(lines, entriesFor(most)) + (isAll ? "" : `\n- All of it is in \`${path}\`.`)
}

export const findingsOf = ({ findings, path }: { readonly findings: ReadonlyArray<Finding>; readonly path: string }): Fact => ({
  ...fact((most) => whole(findings.map((one) => findingLine(one, most)), most, path), path),
  isLast: true
})

/** A role finds it with its whole path. */
export const keptIn = (project: string, path: string): string => `${project}/.mstack/state/${path}`

/** What a writer said when it handed one over. */
const reportOf = Effect.fnUntraced(function*({ report_path, report_sha256 }: SubmissionRow, folder: string) {
  const path = keptIn(folder, report_path)
  return written(yield* (yield* Store).readText({ path: report_path, sha256: report_sha256 }), path, { at: path })
})

/** The last review that failed, if nothing passed after it, with the report that it read. */
const lastFailure = Effect.fnUntraced(function*({ facts }: ChangeNow, folder: string) {
  const review = facts.reviews.filter(({ state }) => state === "passed" || state === "failed").at(-1)
  if (review === undefined || review.state !== "failed" || review.text_path === null || review.text_sha256 === null) return undefined
  const text = yield* readKept(ReviewText, { path: review.text_path, sha256: review.text_sha256 })
  const submission = facts.submissions.find(({ number }) => number === review.submission)
  const report = submission === undefined ? undefined : yield* reportOf(submission, folder)
  return { round: review.round, path: keptIn(folder, review.text_path), findings: text.findings, report }
})

// ---------------------------------------------------------------- the writer

const touchBoth = (a: Change["touches"], b: Change["touches"]): ReadonlyArray<string> =>
  a === "unknown" || b === "unknown" ? [] : [...new Set(a.flatMap((one) => b.filter((other) => isUnder(other, one)).concat(b.some((other) => isUnder(one, other)) ? [one] : [])))]

const overlapsOf = Effect.fnUntraced(function*(change: Change) {
  const all = yield* (yield* Records).list("change")
  return all.flatMap(({ path, value: { header: other } }) => {
    if (other.outcome !== "open" || other.name === change.name) return []
    const files = touchBoth(change.touches, other.touches)
    if (files.length === 0) return []
    const order = change.after.includes(other.name)
      ? "It merges first."
      : other.after.includes(change.name)
      ? "It waits for yours."
      : "Neither waits for the other."
    return [{ name: fact(other.name, path), paths: fact((most) => inline(files.map(code), most < mostWords ? 2 : undefined), path), order: fact(order, path) }]
  })
})

const triedBefore = Effect.fnUntraced(function*(change: Change) {
  const all = yield* (yield* Records).list("change")
  const before = all.map(({ value }) => value.header).filter((other) =>
    other.outcome === "abandoned" && (other.name === change.replaces || other.item !== null && other.item === change.item)
  )
  return before.length === 0 ? undefined : inline(before.map(({ name }) => code(name)))
})

/** Each one takes a line of its own. */
const mostOverlaps = 3

const checksSay = ({ full, last, quick }: ChangeNow["facts"]): string | undefined => {
  if (last === undefined) return "Nothing of it is submitted yet."
  const how = quick === "failed" || full === "failed"
    ? "its checks failed"
    : full === "passed"
    ? "its checks passed"
    : quick === "passed"
    ? "its quick checks passed"
    : "its checks have not ended"
  return `Your last commit is ${code(shortCommit(last.commit))}, and ${how}.`
}

export const writerSlots = Effect.fnUntraced(function*(known: Known, name: ChangeName) {
  const { path, value: { header: change } } = yield* theChange(name, known.address)
  const writer = change.writer ?? printAddress({ role: "writer", change: name })
  if (writer !== known.address) {
    return yield* new Refused({ rule: "no-such-address", says: `\`${name}\` is written by \`${writer}\``, satisfy: `Ask for the prompt of \`${writer}\`` })
  }
  const stages = yield* Stages
  const now = yield* stageOf(name, known.address)
  const failed = yield* lastFailure(now, known.place.path)
  const overlaps = yield* overlapsOf(change)
  const tried = yield* triedBefore(change)
  const title = yield* titled(change)
  const architecture = change.architecture === null ? undefined : yield* (yield* Records).find("architecture", change.architecture)
  const folder = (yield* Workspaces).folderOf(known.address)
  const { facts: changeFacts } = now
  const failedCommit = changeFacts.last?.commit
  const quickFailure = now.stage === "writing" && changeFacts.reviewResolution?.state === "confirming" && changeFacts.quick === "failed" && failedCommit !== undefined
    ? yield* failedRun(changeFacts, "quick").pipe(Effect.map(({ log, tail }) =>
      `Quick checks failed on ${code(failedCommit)}. Log: ${code(log)}${tail === "" ? "" : `\n\n${tail}`}`))
    : undefined

  const slots: Slots = {
    ...slotsOfChange(change, path, known.recordAt(path)),
    "project.name": known.slots["project.name"],
    "project.tools": known.slots["project.tools"],
    "project.base": known.slots["project.base"],
    "project.instructions": yield* known.instructions,
    "change.cto": fact(yield* stages.ctoOf({ line: change.line, writer }), known.projectPath),
    "change.tried_before": tried === undefined ? undefined : fact(tried, "changes/"),
    "change.kind": fact(change.kind, path),
    "change.base": fact(shortCommit(change.opened.base), path),
    "item.id": change.item === null ? undefined : fact(change.item, path),
    "item.title": title === undefined ? undefined : written(title, `backlog/${change.item}.md`, { at: known.recordAt(`backlog/${change.item}.md`) }),
    "workspace.path": fact(folder, path),
    "architecture.path": architecture === undefined ? undefined : fact(known.recordAt(architecture.path), path),
    "failed.round": failed === undefined ? undefined : fact(String(failed.round), failed.path),
    "failed.findings": failed === undefined ? undefined : findingsOf(failed),
    "failed.report": failed?.report,
    overlaps: overlaps.slice(0, mostOverlaps),
    now: yield* nowOf(known, {
      own: checksSay(now.facts),
      before: [
        ...(quickFailure === undefined ? [] : [quickFailure]),
        ...(overlaps.length <= mostOverlaps ? [] : [`${overlaps.length - mostOverlaps} more open changes touch files of this one: \`status\` has them.`])
      ]
    })
  }
  return { slots }
})

// ---------------------------------------------------------------- the reviewer

const blocksIn = ({ facts: { last, reviewResolution }, passed, scope }: ChangeNow): string => {
  if (reviewResolution?.state === "confirming" && last !== undefined) {
    const { failed, findingIds } = reviewResolution.ruling
    return `Independently confirm the ruled findings (${findingIds.join(", ")}) and only what changed from \`${failed.commit}\` to \`${last.commit}\`. Answer each finding ID with what you ran and what it showed. Give a verdict for that exact commit and still answer the required safety questions.\n\n${reviewDisposition}`
  }
  if (scope === "full") return `Read everything.\n\n${reviewDisposition}`
  if (scope === "difference") {
    return `Another commit passed before${passed === undefined ? "" : `, \`${shortCommit(passed)}\``}. Read only what is different from it.\n\n${reviewDisposition}`
  }
  return `Read what the round before found, the check that failed beside it, and what their repair touches.\n\n${reviewDisposition}`
}

/** What the CTO said when it gave the review of the last submission again. */
const directedOf = Effect.fnUntraced(function*({ facts: { directions, last, reviewResolution } }: ChangeNow, folder: string) {
  const ruling = reviewResolution?.state === "confirming" ? reviewResolution.ruling : undefined
  const said = ruling?.direction ?? directions.filter(({ submission, to }) => to === "reviewer" && submission === last?.number).at(-1)
  if (said === undefined) return undefined
  const text = ruling?.text ?? (yield* (yield* Store).readText({ path: said.text_path, sha256: said.text_sha256 }))
  const path = keptIn(folder, said.text_path)
  return written(text, path, { at: path, isLast: true })
})

export const reviewerSlots = Effect.fnUntraced(function*(known: Known, name: ChangeName) {
  const { path, value: { header: change } } = yield* theChange(name, known.address)
  const now = yield* stageOf(name, known.address)
  const { last } = now.facts
  if (last === undefined) {
    return yield* new Refused({
      rule: "no-such-address",
      says: `\`${name}\` has nothing submitted, so nobody reviews it`,
      satisfy: "Its writer submits first"
    })
  }
  const patch = yield* factsOfReview(known.place.path, known.yaml, now)
  const first = patch.judges.some((path) => path === "mstack.yaml") &&
    (yield* checksFor({ project: known.place.path, git: yield* Git, records: yield* Records }, last.commit)).source === "first"
  const short = patch.level === "experiment" && !patch.danger
  const list = (names: ReadonlyArray<string>) => names.length === 0 ? undefined : fact(inline(names), "the patch of the last submission")
  const failed = now.scope === "repair" ? yield* lastFailure(now, known.place.path) : undefined
  const folder = (yield* Workspaces).folderOf(known.address)

  const slots: Slots = {
    ...slotsOfChange(change, path, known.recordAt(path)),
    "project.name": known.slots["project.name"],
    "project.tools": known.slots["project.tools"],
    "project.start": known.slots["project.start"],
    "project.instructions": yield* known.instructions,
    round: fact(String(now.round), "the reviews of the change"),
    report: yield* reportOf(last, known.place.path),
    commit: fact(shortCommit(last.commit), "the last submission"),
    "workspace.base": fact(`${folder}/base`, "the last submission"),
    "workspace.branch": fact(`${folder}/branch`, "the last submission"),
    "failed.findings": failed === undefined ? undefined : findingsOf(failed),
    directed: yield* directedOf(now, known.place.path),
    "round.blocks": fact(blocksIn(now), "src/core/guidance/of-change.ts"),
    "patch.judges": first
      ? fact(`${inline(patch.judges)}. This change sets the project's first checks and was checked with its own mstack.yaml`, "the patch of the last submission")
      : list(patch.judges),
    "patch.callers": short ? undefined : list(patch.callers),
    "patch.models": short ? undefined : list(patch.models),
    "patch.pictures": short ? undefined : list(patch.pictures),
    "review.danger": patch.danger ? fact("yes", "the request and the patch of the last submission") : undefined,
    "review.short": short ? fact("yes", known.projectPath) : undefined
  }
  return { slots }
})
