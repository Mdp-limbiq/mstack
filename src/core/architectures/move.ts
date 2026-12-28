import { DateTime, Effect } from "effect"
import type { Call } from "../program/contract.ts"
import type { architecture } from "../program/contracts/architecture.ts"
import type { InputOf } from "../program/fields.ts"
import { answerTriggers, didMove } from "../infrastructure/events.ts"
import { deciderOf } from "../infrastructure/route.ts"
import { Time } from "../schema/ids.ts"
import type { Uuid } from "../schema/ids.ts"
import { stagesOf } from "../schema/records/architecture-target.ts"
import type { StageId } from "../schema/records/architecture-stage.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import type { ProjectWrites } from "../services/store.ts"
import { keepAnswer } from "../stages/work/caller.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { isOpen } from "./now.ts"
import { writeHeld } from "./write.ts"

export type StageMoved = InputOf<(typeof architecture)["forms"]["move"]["input"]>
type Stage = KeptRecord<"architecture-stage">

/** Whether the project may go from its stage to the next one. */
const holdMove = Effect.fnUntraced(function*(n: number) {
  const records = yield* Records
  const target = yield* records.find("architecture-target")
  if (target === undefined) return yield* refuse("no-target", "the project has no target, so it has no stages", "The general CTO asks for the target first, with `architecture ask <slug> --kind target`")
  const { stage: current, stages: all } = target.value.header
  const stages = stagesOf(target.value.header)
  if (current === null) {
    return yield* refuse("not-the-next", "the project is in no stage yet", "The first one is entered when its architecture is decided. Ask for it with `--kind stage`")
  }
  const next = stages[stages.indexOf(current) + 1]
  if (next === undefined || !next.startsWith(`${n}-`)) {
    const its = all.find((one) => one.n === n)
    return yield* refuse(
      "not-the-next",
      `the project is in \`${current}\`, and ${its === undefined ? `the target has no stage ${n}` : `\`${n}-${its.slug}\` is not the one that comes after it`}`,
      next === undefined ? "It is the last one. What comes after it is another target" : `The next one is \`${next}\``
    )
  }
  const architectures = yield* records.list("architecture")
  const writing = architectures.find((one) => isOpen(one) && one.value.header.kind === "stage" && one.value.header.stage === next)
  if (writing !== undefined) {
    return yield* refuse(
      "stage-being-written",
      `\`${writing.id}\`, that is \`${writing.value.header.state}\`, writes \`${next}\`, and its text would take out what you give now`,
      `${deciderOf(writing.value.header)} decides it, or ${writing.value.header.asked_by} ends it with \`architecture drop\``
    )
  }
  const [from, to] = [yield* records.find("architecture-stage", current), yield* records.find("architecture-stage", next)]
  if (to === undefined) return yield* refuse("no-such-stage", `nobody wrote \`${next}\` yet`, `Ask for its architecture, with \`--kind stage\` and \`stage: ${next}\`, and decide it`)
  const items = architectures.find(({ id }) => id === to.value.header.from)?.value.header.items ?? []
  const left = (yield* Effect.forEach(items, (id) => records.find("backlog", id))).flatMap((one) =>
    one === undefined || one.value.header.state === "done" || one.value.header.state === "dropped" ? [] : [`${one.id} is \`${one.value.header.state}\``])
  if (left.length > 0) return yield* refuse("transition", `the transition to \`${next}\` is not finished: ${left.join(", ")}`, "Finish them first. One that is not needed is `dropped`, with its reason")
  return { target, current, next, from, to }
})

const decisionOf = (stage: string) => `The project is in the stage \`${stage}\``

/** What is left once the records are written: the triggers of the stage before ask for nothing more, and the intent ends. */
const settleMove = Effect.fnUntraced(function*(left: StageId, entered: string, also: (tx: ProjectWrites) => ReturnType<typeof keepAnswer>) {
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      yield* answerTriggers(tx, left, didMove(entered))
      for (const { id } of yield* tx.rows("intent", { kind: "infrastructure", subject: entered, done_at: null })) yield* tx.settle(id)
      yield* also(tx)
    })
  )
})

export const moveStage = Effect.fnUntraced(function*({ evidence, n }: StageMoved, { address }: RoleCaller, call: Call) {
  const shows = evidence.map((one) => one.trim())
  if (shows.length === 0 || shows.includes("")) return yield* refuse("empty-field", "`evidence` is empty, or has an empty line", "Give one line for each thing of the transition, with what shows that it is done")
  yield* holdNoKey(shows.join("\n"))
  const records = yield* Records
  const store = yield* Store
  let intent: Uuid | undefined
  let moved: { readonly left: StageId; readonly entered: StageId } | undefined

  yield* writeHeld(Effect.gen(function*() {
    // This same call was cut after it wrote the records
    const now = (yield* records.find("architecture-target"))?.value.header
    const stages = now === undefined ? [] : stagesOf(now)
    const at = now?.stage?.startsWith(`${n}-`) === true ? stages.indexOf(now.stage) : -1
    const done = at < 1 ? undefined : { left: stages[at - 1]!, entered: stages[at]! }
    if (done !== undefined && (yield* records.decisionLog).some((row) => row.subject === done.entered && row.actor === address && row.decision === decisionOf(done.entered) && row.evidence === shows.join("; "))) {
      moved = done
      return undefined
    }
    const { current, from, next, target, to } = yield* holdMove(n)
    if (intent === undefined) intent = yield* store.transaction((tx) => tx.intend({ kind: "infrastructure", subject: next, data: { left: current } }))
    moved = { left: current, entered: next }
    const stageIn = ({ id, value }: Stage, state: "current" | "past"): NewRecord => ({
      kind: "architecture-stage",
      id,
      rev: value.header.rev,
      value: { ...value, header: { ...value.header, state } }
    })
    return {
      records: [
        { kind: "architecture-target", id: "", rev: target.value.header.rev, value: { ...target.value, header: { ...target.value.header, stage: next } } },
        stageIn(to, "current"),
        ...(from === undefined ? [] : [stageIn(from, "past")])
      ],
      log: [{ at: Time.make(DateTime.formatIso(yield* DateTime.now)), actor: address, subject: next, decision: decisionOf(next), why: `The transition from \`${current}\` is finished`, evidence: shows.join("; ") }],
      message: `Move the project to the stage ${next}`,
      by: address
    }
  }), ["backlog"]).pipe(
    // Nothing was written, and nobody has to finish it
    Effect.tapError((error) => intent === undefined || error._tag !== "Refused" ? Effect.void : store.transaction((tx) => tx.settle(intent!)))
  )

  const { entered, left } = moved!
  const output = { stage: entered as string, left: left as string }
  yield* settleMove(left, entered, (tx) => keepAnswer(tx, call, output))
  return output
})

/** For the recovery of the supervisor. The records say whether it moved. If it did not, there is nothing to finish. */
export const finishMove = Effect.fnUntraced(function*({ data, id, subject }: IntentRow) {
  const stage = (yield* (yield* Records).find("architecture-target"))?.value.header.stage
  if (stage === subject) return yield* settleMove((data as { readonly left: StageId }).left, subject, () => Effect.void)
  yield* (yield* Store).transaction((tx) => tx.settle(id))
})
