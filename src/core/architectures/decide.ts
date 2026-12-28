import { Effect } from "effect"
import { deciderOf } from "../infrastructure/route.ts"
import { nowTime } from "../owner/check-text.ts"
import type { Call } from "../program/contract.ts"
import type { architecture } from "../program/contracts/architecture.ts"
import type { InputOf } from "../program/fields.ts"
import { Records } from "../services/records.ts"
import type { NewRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { keepAnswer } from "../stages/work/caller.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, holdText, refuse } from "../stages/work/refuse.ts"
import { stateOf } from "./ask.ts"
import { handedOf } from "./handed.ts"
import { noSuchArchitecture } from "./now.ts"
import { approval } from "./owner.ts"
import { goBack, pointsFrom } from "./points.ts"
import { today } from "./proposed.ts"
import { riskOf } from "./risk.ts"
import { stageAfter } from "./write-stage.ts"
import { conditionsOf, targetAfter } from "./write-target.ts"

type Decided = InputOf<(typeof architecture)["forms"]["decide"]["input"]>

/** Close the exact proposal and publish any target, stage and points in the same commit. */
export const decideArchitecture = Effect.fnUntraced(function*({ slug: id, why = "", decision }: Decided, { address }: RoleCaller, call: Call) {
  yield* holdNoKey(why)
  const records = yield* Records
  yield* records.writeFrom(Effect.gen(function*() {
    const record = yield* records.find("architecture", id)
    if (record === undefined) return yield* noSuchArchitecture(id)
    const { value } = record
    const { header } = value
    const decider = deciderOf(header)
    if (address !== decider) return yield* refuse("not-the-decider", `${decider} decides ${id}`, "Tell its CTO with send")
    if (header.state === "decided" && header.closed !== undefined &&
        (header.closed.by === "owner" ? header.closed.decision === decision : header.closed.words === why)) return undefined
    if (header.state !== "proposed") return yield* noSuchArchitecture(id)
    const owner = header.kind === "target" || riskOf(header) === "High"
    if (!owner) yield* holdText(why, "Give the words of the decision")
    const author = owner ? yield* approval(id, decision) : { by: address, words: why }
    const closed = { ...author, at: yield* nowTime }
    const one = yield* handedOf(id, value)
    const stage = yield* stageAfter(one)
    const enters = one.proposed?.kind === "target" ? [...conditionsOf(yield* records.list("architecture")), ...header.conditions] : header.conditions
    const target = targetAfter(one, { day: yield* today, enters, starts: stage?.starts })
    const ends = target?.ends ?? stage?.ends
    const writes: NewRecord[] = [{
      kind: "architecture", id, rev: header.rev,
      value: { ...value, header: { ...header, state: "decided", closed, takes_place_of: ends ?? null } }
    }]
    if (target !== undefined) writes.push(target.record)
    if (stage !== undefined) writes.push(stage.record)
    if (ends !== undefined) {
      const before = yield* records.find("architecture", ends)
      if (before !== undefined) writes.push({ kind: "architecture", id: ends, rev: before.value.header.rev,
        value: { ...before.value, header: { ...before.value.header, state: "superseded" } } })
    }
    for (const { id: name, value: point } of one.points) {
      writes.push({ kind: "architecture-point", id: name, rev: point.header.rev,
        value: { ...point, header: { ...point.header, decided: point.header.states ?? [] } } })
    }
    const back = yield* goBack((yield* pointsFrom(id)).filter((point) => !one.points.some(({ id }) => id === point.id)))
    return { records: [...writes, ...back.records], removes: back.removes, message: `Decide the architecture ${id}`, by: address }
  }))
  const output = stateOf(yield* records.get("architecture", id))
  yield* (yield* Store).transaction((tx) => keepAnswer(tx, call, output))
  return output
})
