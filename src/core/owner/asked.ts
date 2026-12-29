import { Effect } from "effect"
import { Time } from "../schema/ids.ts"
import type { DatedId, ItemId } from "../schema/ids.ts"
import type { MessageKind } from "../schema/messages.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { nowTime } from "./check-text.ts"
import { requestsOf } from "./intents.ts"
import { toConfirm } from "./marks.ts"

/** The next action for the owner, shared by status and progress. */
export const requestWait = ({ value }: KeptRecord<"request">) => {
  const { state } = value.header
  if (state === "done") return "try"
  if (state === "accepted" || state === "withdrawn" || toConfirm(value) === undefined) return undefined
  return state === "draft" ? "confirm" : "limit"
}

/** Noon of the day of its name, so that it is that day where the owner is too, and never an hour that did not come yet. */
const dayOf = (id: string) =>
  Effect.map(nowTime, (now) => {
    const noon = Time.make(`${id.slice(0, 10)}T12:00:00.000Z`)
    return noon < now ? noon : now
  })

/** When one of them was last said, or the day of its name when no message is there. */
export const saidAt = Effect.fnUntraced(function*(kind: MessageKind | ReadonlyArray<MessageKind>, subject: string) {
  const event = yield* (yield* Store).row("event", { kind: { in: [kind].flat() as ReadonlyArray<MessageKind> }, subject }, { order: ["-seq"] })
  return event?.at ?? (yield* dayOf(subject))
})

/**
 * Since when the text or the limit of a request waits for the owner's yes. No message says it, so it comes from the
 * intents that wrote the request: the first one after which what there is to confirm is what there is now.
 */
export const toConfirmSince = Effect.fnUntraced(function*({ id, value }: KeptRecord<"request">) {
  const hash = toConfirm(value)
  let since: Time | undefined
  for (const { at, request } of yield* requestsOf(id)) {
    if (toConfirm(request) !== hash) break
    since = at
  }
  return since ?? (yield* dayOf(id))
})

export interface AskedDecision {
  readonly record: KeptRecord<"decision">
  readonly since: Time
  /** The items that cannot go on without it, also through others. */
  readonly holds: number
}

/** The decisions that wait for the owner: what blocks the most first, and the oldest of those. */
export const askedDecisions = Effect.gen(function*() {
  const records = yield* Records
  const asked = (yield* records.list("decision")).filter(({ value }) => value.header.state === "asked")
  if (asked.length === 0) return []
  const items = asked.length === 1 ? [] : (yield* records.list("backlog")).map(({ value }) => value.header)
    .filter(({ state }) => state !== "done" && state !== "dropped")

  const heldBy = (id: DatedId, blocks: ReadonlyArray<ItemId>) => {
    const held = new Set([...blocks, ...items.filter((item) => item.blocked_by === id).map((item) => item.id)])
    // Each one that is added is walked too
    for (const one of held) for (const item of items) if (item.after.includes(one)) held.add(item.id)
    return held.size
  }
  const all = yield* Effect.forEach(asked, (record) =>
    Effect.map(saidAt("decision.asked", record.id), (since): AskedDecision => ({
      record,
      since,
      holds: heldBy(record.id as DatedId, record.value.header.blocks)
    })))
  return all.sort((a, b) => b.holds - a.holds || (a.since < b.since ? -1 : a.since > b.since ? 1 : a.record.id < b.record.id ? -1 : 1))
})
