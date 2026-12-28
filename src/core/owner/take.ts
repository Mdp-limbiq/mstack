import { Effect, Schema } from "effect"
import { loggedRisk } from "../architectures/risk.ts"
import { hasProduct } from "../product/now.ts"
import type { Call } from "../program/contract.ts"
import type { request } from "../program/contracts/request.ts"
import type { InputOf } from "../program/fields.ts"
import { Address } from "../schema/address.ts"
import { ItemId } from "../schema/ids.ts"
import type { DatedId } from "../schema/ids.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord } from "../services/records.ts"
import { nowTime, refuse } from "./check-text.ts"
import { alreadySo, carryOut, toDo } from "./intents.ts"
import { findRequest, withHeader } from "./requests.ts"

// `request take`: the general CTO ties a request to its items.

const generalCto = Address.make("general-cto")

type Taking = Omit<InputOf<(typeof request)["forms"]["take"]["input"]>, "id">

const isItemId = Schema.is(ItemId)

const theirItem = Effect.fnUntraced(function*(name: string) {
  const found = isItemId(name) ? yield* (yield* Records).find("backlog", name) : undefined
  return found ?? (yield* refuse("no-such-item", `There is no item \`${name}\``, "Write it first with `record put backlog`"))
})

/** What a role found is worked on once a CTO ties it to a request, and what was dropped is worked on again. */
const isToOpen = (state: string) => state === "proposed" || state === "dropped"

/** One that is not open yet becomes open, and nobody would be woken for it in a milestone where nobody works. */
const holdMilestones = Effect.fnUntraced(function*(items: ReadonlyArray<KeptRecord<"backlog">>) {
  const milestones = (yield* (yield* Records).find("milestones"))?.value.header.milestones ?? []
  const wrong = items.flatMap(({ id, value: { header } }) => {
    const its = isToOpen(header.state) ? milestones.find((one) => one.id === header.milestone) : undefined
    return its === undefined || its.state === "open" ? [] : [`\`${id}\` is of the milestone ${its.id}, that is \`${its.state}\``]
  })
  if (wrong.length === 0) return
  return yield* refuse(
    "milestone-not-open",
    wrong.join("; "),
    "Put the item in one that is `open` with `record put backlog`. Then repeat this"
  )
})

/** The items that are given, tied to the request, and the ones that it had. */
const withItems = Effect.fnUntraced(function*(found: KeptRecord<"request">, names: ReadonlyArray<string>) {
  const records = yield* Records
  const id = found.id as DatedId
  if (names.length === 0) return yield* refuse("request-items", "It names no item", "Give in `items` the id of each item that does it")
  const given = yield* Effect.forEach([...new Set(names)], (name) => theirItem(name))
  if (yield* hasProduct) yield* holdMilestones(given)
  // One that was dropped does no part of it any more
  const kept = yield* Effect.filter(found.value.header.items, (one) =>
    Effect.map(records.find("backlog", one), (item) => item !== undefined && item.value.header.state !== "dropped"))
  const tied = given.filter(({ value: { header } }) => header.request !== id || isToOpen(header.state)).map((item): NewRecord => ({
    kind: "backlog",
    id: item.id,
    rev: item.value.header.rev,
    value: {
      ...item.value,
      header: { ...item.value.header, request: id, state: isToOpen(item.value.header.state) ? "open" : item.value.header.state }
    }
  }))
  return { items: [...new Set([...kept, ...given.map(({ value }) => value.header.id)])], tied }
})

export const takeRequest = Effect.fnUntraced(function*(id: DatedId, { items: names = [], risk }: Taking, call: Call) {
  const records = yield* Records
  const judge = Effect.gen(function*() {
    const read = { commit: yield* records.commit, kinds: ["milestones"] as const }
    const found = yield* findRequest(id)
    const { items: before, state } = found.value.header
    if (state !== "confirmed" && state !== "taken") {
      return yield* refuse("not-confirmed", `The request \`${id}\` is \`${state}\``, "Only one that the owner confirmed is taken")
    }
    const { items, tied } = state === "taken" && risk !== undefined && names.length === 0
      ? { items: before, tied: [] }
      : yield* withItems(found, names)
    const previous = found.value.header.risk ?? (state === "taken" && risk !== undefined
      ? loggedRisk((yield* records.decisionLog).toReversed(), id)
      : undefined)
    const reclassified = risk !== undefined && risk !== previous
    if (state === "taken" && !reclassified && tied.length === 0 && items.join() === before.join()) return alreadySo
    return toDo({
      by: generalCto,
      says: `Take the request ${id}: ${items.join(", ")}`,
      records: [withHeader(found, { state: "taken", items, ...(risk === undefined ? {} : { risk }) }), ...tied],
      log: state === "taken" && reclassified && previous !== undefined ? [{
        at: yield* nowTime,
        actor: generalCto,
        subject: id,
        decision: `risk ${previous} -> ${risk}`,
        why: "The general CTO changed the risk with request take",
        evidence: `risk=${risk} ${found.path}`
      }] : [],
      read
    })
  })
  const answer = Effect.map(findRequest(id), ({ value: { header } }) => ({ id, state: header.state as string, items: header.items }))
  return yield* carryOut(call, { kind: "request", subject: id }, judge, answer)
})
