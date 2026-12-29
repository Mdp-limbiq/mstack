import { DateTime, Effect } from "effect"
import { inventoryOf } from "../../infrastructure/credentials.ts"
import { refuseFound, secretsOfChange, secretsOfFolder } from "../../infrastructure/scan.ts"
import type { InputOf } from "../../program/fields.ts"
import type { Call } from "../../program/contract.ts"
import type { submit } from "../../program/contracts/submit.ts"
import { Place } from "../../program/place.ts"
import type { Address } from "../../schema/address.ts"
import type { Refused } from "../../schema/errors.ts"
import { Commit, Positive, Time } from "../../schema/ids.ts"
import type { ChangeName } from "../../schema/ids.ts"
import type { ChangeRow, SubmissionRow } from "../../schema/tables/index.ts"
import { Files, Git, Processes } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import { Stages } from "../../services/stages.ts"
import type { ChangeNow } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import { Tree } from "../../services/tree.ts"
import { Workspaces } from "../../services/workspaces.ts"
import { checksFor } from "../../tree/check-yaml.ts"
import { emptyCommit, endsIt } from "../facts/directed.ts"
import { sentBackOf } from "../facts/last.ts"
import { meetings } from "../facts/meetings.ts"
import { filesOf, isDocument } from "../facts/paths.ts"
import { keepAnswer } from "./caller.ts"
import type { RoleCaller } from "./caller.ts"
import { holdNoKey, refuse } from "./refuse.ts"

export type Report = InputOf<(typeof submit)["forms"]["only"]["input"]>

/** The change of the session, or the one that a CTO or the documenter writes in its own folder. */
export const changeOf = Effect.fnUntraced(function*({ address, change }: RoleCaller) {
  const store = yield* Store
  const row = change === undefined
    ? yield* store.row("change", { writer: address, state: "open" })
    : yield* store.row("change", { name: change, writer: address, state: "open" })
  if (row !== undefined) return row.name
  return yield* refuse("no-change", `${address} is writing no change`, "Open one first. A CTO writes its own with `mstack open <name> --self`")
})

const holdTurn = ({ facts: { change, reviewResolution }, stage }: ChangeNow) => {
  if (reviewResolution?.state === "held") {
    return Effect.fail(refuse("no-new-commit", `${change.name} is held for its CTO after review`, "The CTO resolves the findings; neither another submission nor a reminder releases the hold"))
  }
  return stage === "writing" ? Effect.void : Effect.fail(refuse(
    "no-new-commit",
    `${change.name} is \`${stage}\`: what was handed over has no answer yet`,
    "Wait for the message. The writer hands over only when the change is `writing`"
  ))
}

interface HandOver {
  readonly commit: Commit
  readonly tree: Commit
}

/** What a role can read, another one can too: a key that is only in its folder is looked for as well, when there is one. */
const holdNoSecret = Effect.fnUntraced(function*(project: string, folder: string | undefined, base: Commit, commit: Commit) {
  const testKeys = (yield* inventoryOf({ path: project }))?.test_keys ?? null
  const its = yield* secretsOfChange(project, { base, commit, testKeys })
  const refused = refuseFound(its.length > 0 || folder === undefined ? its : yield* secretsOfFolder(folder, { base: (yield* (yield* Records).mstackYaml()).base, testKeys }), testKeys)
  if (refused !== undefined) return yield* refused
})

/** Whether a commit that is already in the project enters the base as it is now. Gives its tree. */
const holdCommit = Effect.fnUntraced(function*(project: string, change: ChangeRow, commit: Commit, { folder, nothingNew }: {
  readonly folder?: string
  readonly nothingNew: (says: string) => Refused
}): Effect.fn.Return<Commit, HandOverError, HandOverNeeds> {
  const git = yield* Git
  const merged = yield* (yield* Tree).withBase(commit)
  if (merged._tag === "Conflict") {
    return yield* refuse("conflict-with-base", `it meets the base in the same lines of ${merged.files.join(", ")}`, `Merge \`origin/${(yield* (yield* Records).mstackYaml()).base}\` after a \`git fetch\`, settle those files and commit`)
  }
  yield* holdNoSecret(project, folder, merged.base, commit)
  if ((yield* git.treeOf(project, merged.base)) === merged.tree) return yield* nothingNew("it leaves the base as it is")
  if (change.kind === "document") {
    const { documents } = yield* (yield* Records).mstackYaml()
    const from = (yield* git.mergeBase(project, merged.base, commit)) ?? change.opened_base
    const others = filesOf(yield* git.changedFiles(project, from, commit)).filter((path) => !isDocument(path, documents))
    if (others.length > 0) return yield* refuse("only-documents", `${others.join(", ")} is not documentation`, "Take it out of this change, and tell a CTO what is wrong there")
  }
  return Commit.make(yield* git.treeOf(project, commit))
})

/** The commit in the project, that enters the base as it is now. */
const bringCommit = Effect.fnUntraced(function*({ facts }: ChangeNow, address: Address): Effect.fn.Return<HandOver, HandOverError, HandOverNeeds> {
  const { change, last, submissions } = facts
  const { path: project } = yield* (yield* Place).project
  const workspaces = yield* Workspaces
  const folder = workspaces.folderOf(address)
  const { head, uncommitted } = yield* workspaces.look(folder)
  if (uncommitted.length > 0) {
    return yield* refuse("uncommitted-files", `not committed: ${uncommitted.slice(0, 20).join(", ")}`, "Commit them, take them away, or ignore them")
  }
  const wasDirected = sentBackOf(facts)?.by === "change.directed"
  const nothingNew = (says: string) =>
    refuse("no-new-commit", says, wasDirected
      ? `Commit the requested repair, and hand that over. If nothing is missing, hand over ${emptyCommit}. If it should end, ask your CTO with \`send\` for ${endsIt(change.name)}`
      : "Commit what you did, and hand that over")
  if (head === change.opened_base || head === last?.commit) return yield* nothingNew("there is no commit since the last time")
  if (submissions.some(({ commit }) => commit === head)) return yield* nothingNew(`${head} was handed over before`)
  const commit = yield* workspaces.take(change.name, folder)
  return { commit, tree: yield* holdCommit(project, change, commit, { folder, nothingNew }) }
})
type HandOverNeeds = Place | Workspaces | Git | Tree | Records | Files | Processes
type HandOverError =
  | Effect.Error<ReturnType<typeof holdNoSecret>>
  | Effect.Error<ReturnType<Workspaces["Service"]["take"]>>
  | Effect.Error<ReturnType<Tree["Service"]["withBase"]>>
  | Effect.Error<Place["Service"]["project"]>

export interface HandedOver {
  readonly change: ChangeName
  readonly number: number
  readonly commit: Commit
  readonly meets: ReadonlyArray<ChangeName>
  readonly lines: ReadonlyArray<string>
  readonly hasQuick: boolean
}

/** Submit and rebuild must ask for the same quick checks as the runner. */
const quickKey = Effect.fnUntraced(function*(commit: Commit, tree: Commit, kept?: SubmissionRow) {
  const { path: project } = yield* (yield* Place).project
  const selected = yield* checksFor({ project, git: yield* Git, records: yield* Records }, commit)
  if (kept !== undefined && selected.source === "base") return kept.quick_key
  return selected.yaml.checks.quick === undefined ? null : yield* (yield* Tree).key(tree, "quick", selected)
})

/** Writes the submission. What happens after it is of the supervisor, so a session that dies here loses nothing. */
export const handOver = Effect.fnUntraced(function*({ text }: Report, caller: RoleCaller, call: Call) {
  const change = yield* changeOf(caller)
  const store = yield* Store
  const stages = yield* Stages
  const now = yield* stages.of(change)
  yield* holdTurn(now)
  yield* holdNoKey(text)
  const { commit, tree } = yield* bringCommit(now, caller.address)
  const quick_key = yield* quickKey(commit, tree)
  const met = yield* meetings(change, commit)
  const kept = yield* store.keepText(text)
  const number = (now.facts.last?.number ?? 0) + 1
  const handed: HandedOver = {
    change,
    number,
    commit,
    meets: met.map((one) => one.change),
    lines: met.map((one) => `It meets ${one.change} in the same lines of ${one.files.join(", ")}. Whichever enters second is given back`),
    hasQuick: quick_key !== null
  }
  const row: Omit<SubmissionRow, "at"> = {
    change,
    number,
    commit,
    tree,
    quick_key,
    full_key: null,
    conflict: null,
    report_path: kept.path,
    report_sha256: kept.sha256
  }
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const before = yield* tx.row("submission", { change }, { order: ["-number"] })
      const open = yield* tx.row("change", { name: change, state: "open" })
      if (open === undefined || (before?.number ?? 0) !== number - 1) return yield* refuse("no-new-commit", `${change} moved meanwhile`, "Look at `mstack status`")
      yield* holdTurn(yield* stages.of(change, tx))
      yield* stages.announce(tx, change, tx.insert("submission", { ...row, at: tx.at }))
      yield* tx.event({ actor: caller.address, kind: "change.submitted", subject: change, data: { change, submission: number, commit } })
      yield* keepAnswer(tx, call, laterAnswer(handed))
    })
  )
  return handed
})

/** What its reviewer reads when nobody has the one of the writer. It says so, and it says nothing else in its name. */
const lostReport = "`mstack rebuild` handed this commit over again. The report of its writer was lost with the store, so the commits and the record of the change are all that says what it does: compare them, and take nothing for shown"

/**
 * The submission of a commit that was handed over, for a store that does not have what came after it: its checks and its
 * review run again. `before`: the ones that the store of before had. It holds the commit as `submit` does, because one that
 * `submit` refused is in the project too.
 */
export const handOverAgain = Effect.fnUntraced(function*(change: ChangeRow, commit: Commit, before: ReadonlyArray<SubmissionRow>) {
  const store = yield* Store
  const same = before.find((one) => one.commit === commit)
  if (same !== undefined) {
    const isKept = yield* store.readText({ path: same.report_path, sha256: same.report_sha256 }).pipe(Effect.as(true), Effect.orElseSucceed(() => false))
    if (isKept) return { ...same, quick_key: yield* quickKey(commit, same.tree, same), full_key: null, conflict: null }
  }
  const { path } = yield* (yield* Place).project
  const nothingNew = (says: string) => refuse("no-new-commit", says, "Commit what you did, and hand that over")
  if (commit === change.opened_base) return yield* nothingNew("there is no commit since it was opened")
  const tree = yield* holdCommit(path, change, commit, { nothingNew })
  const kept = yield* store.keepText(lostReport)
  return {
    change: change.name,
    number: same?.number ?? Positive.make(Math.max(0, ...before.map(({ number }) => number)) + 1),
    commit,
    tree,
    quick_key: yield* quickKey(commit, tree),
    full_key: null,
    conflict: null,
    report_path: kept.path,
    report_sha256: kept.sha256,
    at: same?.at ?? Time.make(DateTime.formatIso(yield* DateTime.now))
  } satisfies SubmissionRow
})

export const laterAnswer = ({ hasQuick, lines, ...rest }: HandedOver) => ({
  ...rest,
  checks: "later" as const,
  lines: [...lines, hasQuick ? "The quick checks have not ended. Their result comes as a message" : "The project has no quick checks. The result of the full ones comes as a message"]
})
