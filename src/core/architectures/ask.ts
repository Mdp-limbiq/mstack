import { Effect } from "effect"
import { capital } from "../guidance/words.ts"
import { routeOf } from "../infrastructure/route.ts"
import type { Call } from "../program/contract.ts"
import type { architecture } from "../program/contracts/architecture.ts"
import type { InputOf } from "../program/fields.ts"
import { lowerHeadings } from "../schema/body.ts"
import { DatedId } from "../schema/ids.ts"
import type { Architecture } from "../schema/records/architecture.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { keepAnswer } from "../stages/work/caller.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { announce, handoff } from "./messages.ts"
import { today } from "./proposed.ts"
import { assignedRisk } from "./risk.ts"
import { writeHeld } from "./write.ts"

type Asked = InputOf<(typeof architecture)["forms"]["ask"]["input"]>

export const inSection = (text: string) => `\n${lowerHeadings(text.trim(), 3)}\n`
export const stateOf = ({ id, value: { header: { rev, state } } }: KeptRecord<"architecture">) => ({ id: id as DatedId, state: state as string, rev })

export const tell = Effect.fnUntraced(function*(id: DatedId, call: Call) {
  const record = yield* (yield* Records).get("architecture", id)
  const output = stateOf(record)
  for (const name of record.value.header.pending ?? []) yield* announce(name)
  yield* (yield* Store).transaction((tx) => keepAnswer(tx, call, output))
  return output
})

/** An ask always names its own architecture. Only an explicit drop ends another one. */
export const askArchitecture = Effect.fnUntraced(function*(given: Asked, { address }: RoleCaller, call: Call) {
  const { items = [], kind = "change", left_out = "", problem, slug, stage = null } = given
  yield* holdNoKey([problem, left_out, ...(given.must_hold ?? []), JSON.stringify(given)].join("\n"))
  const records = yield* Records
  const name = `${yield* today}-${slug}`
  let id = DatedId.make(name)
  yield* writeHeld(Effect.gen(function*() {
    const all = yield* records.list("architecture")
    const before = all.find(({ value }) => value.header.asked === call.requestId && value.header.asked_by === address)
    if (before !== undefined) {
      id = DatedId.make(before.id)
      return undefined
    }
    for (let n = 2; all.some((one) => one.id === id); n++) id = DatedId.make(`${name}-${n}`)
    for (const item of items) {
      if (!(yield* records.find("backlog", item))) return yield* refuse("no-such-item", `There is no item ${item}`, "Give ids from the backlog")
    }
    const header: Architecture = {
      format: "2.0", rev: 1, state: "drafting", level: 1, model: null, asked_by: address, asked: call.requestId, kind, stage,
      items: [...new Set(items)], must_hold: yield* assignedRisk(items, given.must_hold ?? []), left_out,
      decided_by: yield* routeOf({ kind, items }, address), points: [], conditions: [], takes_place_of: null
    }
    const pending = yield* handoff(id, header)
    const value = {
      header: { ...header, pending: [pending.id] },
      before: `# ${capital(slug.replaceAll("-", " "))}\n\n`,
      sections: [{ heading: "Problem", text: inSection(problem) }]
    }
    return { records: [{ kind: "architecture", id, rev: 0, value }, pending], message: `Ask for the architecture ${id}`, by: address }
  }), ["backlog", "request", "pending"])
  return yield* tell(id, call)
})
