import { Effect } from "effect"
import type { InputOf } from "../../program/fields.ts"
import type { Call } from "../../program/contract.ts"
import type { changeVerdict } from "../../program/contracts/review.ts"
import { printYaml } from "../../schema/codec.ts"
import { dutyMessageId } from "../../schema/duties.ts"
import { ChangeName } from "../../schema/ids.ts"
import { reviewRules } from "../../schema/records/review.ts"
import type { ReviewText } from "../../schema/records/review.ts"
import type { ReviewRow } from "../../schema/tables/index.ts"
import { Guidance } from "../../services/guidance.ts"
import { Stages } from "../../services/stages.ts"
import type { ChangeNow } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import type { ProjectTables, Reads } from "../../services/store.ts"
import { reviewDuty } from "../facts/round.ts"
import { isSession, keepAnswer } from "./caller.ts"
import type { RoleCaller } from "./caller.ts"
import { propose } from "./propose.ts"
import { hold, holdNoKey, refuse } from "./refuse.ts"

export type VerdictGiven = InputOf<typeof changeVerdict>

const notYours = (address: string) =>
  refuse("not-your-review", `${address} has no review to give in this session`, "A review is of the session that was opened for it, and is given once")

/** The review that this session was opened for. Who wrote the change does not read it, whatever its row says. */
const reviewOf = Effect.fnUntraced(function*({ address, session }: RoleCaller) {
  const store = yield* Store
  const one = isSession(session) ? yield* store.row("review", { session, subject_kind: "change", state: "running" }) : undefined
  if (one === undefined) return yield* notYours(address)
  const change = ChangeName.make(one.subject)
  if (address !== `reviewer/${change}`) return yield* notYours(address)
  const row = yield* store.row("change", { name: change })
  const wrote = yield* store.rows("session", { id: one.session })
  if (row !== undefined && wrote.some((mine) => mine.address === row.writer)) {
    return yield* refuse("other-eyes", `the session ${session} wrote ${change}`, "Another session reads it")
  }
  return { one, change }
})

const moved = (change: ChangeName, last: string | undefined) =>
  refuse("commit-moved", `the last commit that ${change} handed over is ${last ?? "none"}`, "Nobody needs this verdict. End your turn: a new review is asked for that one")

const holdConfirmation = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, now: ChangeNow, one: ReviewRow, address: string) {
  const key = reviewDuty(now)
  const current = now.facts.reviews.findLast(({ submission }) => submission === one.submission)
  if (key === undefined || now.owes !== address || current?.id !== one.id || current.state !== "running" || one.scope !== "repair" || one.round !== now.round) {
    return yield* notYours(address)
  }
  const duty = yield* reads.row("duty_state", key)
  const session = yield* reads.row("session", { id: one.session })
  if (duty?.passed_to != null || session?.address !== address || session.state === "starting" || session.state === "ended" || session.wanted !== "run") {
    return yield* notYours(address)
  }
  return dutyMessageId({ ...key, given: duty?.given ?? 0, attempt: duty?.attempt ?? 0 })
})

/** `harm` and `danger`, of a patch that touches danger. The other questions are a list that the reviewer chooses from. */
const mustAnswer = Effect.fnUntraced(function*(change: ChangeName) {
  return (yield* (yield* Guidance).danger(change)) ? ["harm", "danger"] : []
})

export const giveVerdict = Effect.fnUntraced(function*(given: VerdictGiven, caller: RoleCaller, call: Call) {
  const { answers = [], backlog = [], commit, findings = [], verdict } = given
  const store = yield* Store
  const stages = yield* Stages
  const { change, one } = yield* reviewOf(caller)
  const now = yield* stages.of(change)
  const { last, reviewResolution } = now.facts
  if (last === undefined || last.commit !== commit || last.number !== one.submission) return yield* moved(change, last?.commit)
  if (reviewResolution?.state === "held" || reviewResolution?.state === "ruled") return yield* notYours(caller.address)
  const attempt = reviewResolution?.state === "confirming" ? yield* holdConfirmation(store, now, one, caller.address) : undefined

  const text: ReviewText = { answers, findings, backlog }
  const { round } = one
  const rows = verdict === "pass" ? [...yield* mustAnswer(change), ...(reviewResolution?.ruling.findingIds ?? [])] : []
  yield* hold(reviewRules, { verdict, text, rows })
  const written = printYaml(text)
  yield* holdNoKey(written)
  const kept = yield* store.keepText(written)
  yield* propose(backlog, { change: now.facts.change, review: one.id, by: caller.address })

  const ended: Pick<ReviewRow, "state" | "text_path" | "text_sha256"> = {
    state: verdict === "pass" ? "passed" : "failed",
    text_path: kept.path,
    text_sha256: kept.sha256
  }
  return yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const newest = yield* tx.row("submission", { change }, { order: ["-number"] })
      if (newest?.number !== one.submission || newest.commit !== commit) return yield* moved(change, newest?.commit)
      const live = yield* stages.of(change, tx)
      const resolution = live.facts.reviewResolution
      if (resolution?.state === "held" || resolution?.state === "ruled") return yield* notYours(caller.address)
      if (resolution?.state === "confirming") {
        if (reviewResolution?.state !== "confirming" || reviewResolution.ruling.direction.at !== resolution.ruling.direction.at) return yield* notYours(caller.address)
        if ((yield* holdConfirmation(tx, live, one, caller.address)) !== attempt) return yield* notYours(caller.address)
      } else if (reviewResolution?.state === "confirming") return yield* notYours(caller.address)
      const give = Effect.gen(function*() {
        const count = yield* tx.update("review", { id: one.id, state: "running" }, { ...ended, at: tx.at })
        if (count === 0) return yield* notYours(caller.address)
      })
      const { now: after } = yield* stages.announce(tx, change, give)
      const output = { subject: change as string, verdict, round, next: after.owes ?? "nobody: a program is working" }
      yield* keepAnswer(tx, call, output)
      return output
    })
  )
})
