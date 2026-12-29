import { Effect } from "effect"
import { flagIdOf, raiseFlag } from "../duties/state/raise-flag.ts"
import { Slug } from "../schema/ids.ts"
import type { ChangeName, Commit } from "../schema/ids.ts"
import { refuseMessageText } from "../schema/message-text.ts"
import { Stages } from "../services/stages.ts"
import type { ChangeNow } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import { Tree } from "../services/tree.ts"
import { emptyCommit, endsIt } from "../stages/facts/directed.ts"
import { levelChecks, openingCheck, sentBackOf, verdictOf } from "../stages/facts/last.ts"
import { reviewerOf } from "../stages/say/who.ts"
import { refuse } from "../stages/work/refuse.ts"
import { whereNow } from "./folder.ts"

/** The hour both conditions held, or the original approval time in an older store. */
export const queueNow = Effect.gen(function*() {
  const open = yield* (yield* Stages).open
  return open.filter(({ stage }) => stage === "queued")
    .sort((a, b) => `${a.since} ${a.facts.change.name}` < `${b.since} ${b.facts.change.name}` ? -1 : 1)
})

/** A verdict names a submission. Its number and commit must still be the latest pair. */
const ready = Effect.fnUntraced(function*({ facts, stage }: ChangeNow) {
  const { change: { name, state }, last, reviews } = facts
  if (state !== "open") return yield* refuse("no-such-change", `${name} is ${state}`, "Name an open change")
  const review = verdictOf(facts)
  if (last === undefined || review?.state !== "passed") {
    if (review === undefined && reviews.some((one) => one.state === "passed")) {
      return yield* refuse("commit-moved", `${name} has a newer submission`, "Wait for its review")
    }
    return yield* refuse("no-review", `${name} has no passing review of its last submission`, "Wait for its review")
  }
  const back = sentBackOf(facts)
  if (back?.by === "checks.failed" || (back === undefined && (openingCheck(facts) !== "passed" || levelChecks(facts) !== "passed"))) {
    return yield* refuse("checks-not-passed", `the checks of ${last.commit} did not pass`, "Wait for them to pass")
  }
  if (stage !== "approving" || back !== undefined) {
    return yield* refuse("given-back", `${name} is no longer ready to enter`, `Wait for a new submission, even ${emptyCommit}. To end it: ${endsIt(name)}`)
  }
  return { last, review }
})

/** Old branches can reintroduce the 1.x records without a conflict. Give the writer a safe explanation. */
const oldRecords = Effect.fnUntraced(function*(commit: Commit) {
  const { git, project } = yield* whereNow
  const base = yield* (yield* Tree).base
  const from = (yield* git.mergeBase(project, base, commit)) ?? base
  const added = (yield* git.changedFiles(project, from, commit))
    .filter(({ path, status }) => status !== "D" && status !== "M" && path.startsWith("mstack/"))
  if (added.length === 0) return undefined
  const why = "old-records: it adds files of the mstack before this one. Remove the folder `mstack/` from the change."
  const text = `${why} ${added.slice(0, 5).map(({ path }) => path).join(", ")}`
  return yield* (yield* Store).keepText(refuseMessageText(text) === undefined ? text : why)
})

/** Inspect the immutable commit outside the lock. Recheck all facts and write the decision and its message together. */
export const enqueue = Effect.fnUntraced(function*(change: ChangeName) {
  const stages = yield* Stages
  const store = yield* Store
  const initial = yield* stages.of(change)
  const before = yield* ready(initial)
  const old = yield* oldRecords(before.last.commit)
  const blocked = ["not-your-own", change, before.last.commit]
  const by = "supervisor"
  return yield* store.transaction((tx) => Effect.gen(function*() {
    const now = yield* stages.of(change, tx)
    const current = verdictOf(now.facts)
    if (now.facts.change.state !== "open" || now.facts.last?.number !== before.last.number || now.facts.last.commit !== before.last.commit ||
      current?.id !== before.review.id || current.session !== before.review.session || current.state !== "passed") {
      return yield* refuse("commit-moved", `${change} changed while entering the queue`, "Read the latest submission")
    }
    const { last: { commit, number }, review } = yield* ready(now)
    const session = yield* tx.row("session", { id: review.session })
    if (session?.address === now.facts.change.writer || session?.address !== reviewerOf(now.facts) || session.role !== "reviewer") {
      const why = session?.address === now.facts.change.writer ? "its writer reviewed it" : "it has no independent reviewer session"
      return yield* refuse("not-your-own", `${change} cannot enter the queue because ${why}`, `Another session must review commit ${commit}`)
    }
    yield* tx.update("flag", { id: flagIdOf(blocked), state: "open" }, { state: "settled", settled_by: Slug.make(by) })
    if (old !== undefined) {
      yield* stages.announce(tx, change, tx.insert("direction", {
        change, submission: number, to: "writer", by, at: tx.at, one_more: false, text_path: old.path, text_sha256: old.sha256
      }))
      return
    }
    if (now.facts.architectureDue?.length) {
      // A pass from before the upgrade may still need its first announcement.
      yield* stages.announce(tx, change, Effect.void)
      return
    }
    const row = { change, commit, by, at: now.since } as const
    yield* stages.announce(tx, change, Effect.gen(function*() {
      yield* tx.insert("approval", row)
      yield* tx.event({ actor: by, kind: "change.approved", subject: change, data: { change, commit, by } })
    }))
    return row
  })).pipe(Effect.tapError((error) => Effect.gen(function*() {
    // The refusal rolled back admission. Keep the reason for this commit even across restarts.
    if (error._tag !== "Refused" || error.rule !== "not-your-own") return
    yield* raiseFlag(store, { facts: blocked, subject: change, to: yield* stages.ctoOf(initial.facts.change), text: error.message })
  })))
})

/** A restart finds every pass without a queue row, including changes waiting for a CTO in 2.0.3. */
export const enqueueReady = Effect.gen(function*() {
  for (const { stage, facts } of yield* (yield* Stages).open) {
    if (stage !== "approving") continue
    yield* enqueue(facts.change.name).pipe(
      Effect.catchIf((error) => error._tag === "Refused" && error.rule === "not-your-own", () => Effect.void),
      Effect.catchIf((error) => error._tag === "Refused" && ["commit-moved", "no-such-change", "no-review", "checks-not-passed", "given-back"].includes(error.rule),
        (error) => Effect.logWarning(error.message))
    )
  }
})
