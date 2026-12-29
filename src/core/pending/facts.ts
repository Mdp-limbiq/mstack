import { Context, Effect } from "effect"
import { availableItems } from "../accounts/held.ts"
import type { HeldBy } from "../accounts/held.ts"
import { writeHeld } from "../architectures/write.ts"
import { ctoOfItem } from "../duties/items/cto-of.ts"
import { hasRoom, itemsNow } from "../duties/items/ready.ts"
import type { ItemsNow } from "../duties/items/ready.ts"
import { saidAt, sinceSaid } from "../duties/read/since.ts"
import { nowTime } from "../owner/check-text.ts"
import { isAskOver, productOf } from "../product/now.ts"
import { openSheetOf } from "../product/route.ts"
import { Address } from "../schema/address.ts"
import { parseBody } from "../schema/body.ts"
import { canonical, sha256 } from "../schema/hash.ts"
import type { BacklogItem } from "../schema/records/backlog.ts"
import { activeMilestone } from "../schema/records/milestones.ts"
import { roleRow } from "../schema/records/project.ts"
import { Records } from "../services/records.ts"
import type { NewRecord } from "../services/records.ts"
import { factKey } from "./now.ts"
import { openItems } from "./reason.ts"

/** Only a sweep reconciles the facts. Reading a reminder for one attempt must not run another sweep. */
export class Sweep extends Context.Service<Sweep, {
  readonly waitsForReply: (address: Address, since?: string) => boolean
  readonly heldBy: HeldBy
  readonly lastDone: ReturnType<typeof requestReturns>
}>()("mstack/DutySweep") {}

const general = Address.make("general-cto")

/** The identity is independent of the wording and order of a list. */
const fact = (key: unknown, text: string, holder = general, about: string | null = null) =>
  ({ key: sha256(canonical([holder, about, key])).slice(0, 32), text, holder, about })

const openings = Effect.fnUntraced(function*({ ready }: ItemsNow, { waitsForReply, heldBy }: Sweep["Service"]) {
  const waiting = ready.filter(({ needs }) => needs !== undefined)
  if (waiting.length === 0 || !(yield* hasRoom)) return []
  const facts = []
  for (const [line, items] of Map.groupBy(waiting, ({ item }) => item.line)) {
    const holder = yield* ctoOfItem(items[0]!.item)
    if (waitsForReply(holder)) continue
    const free = availableItems(heldBy, holder, items.map(({ item, needs }) => ({ item: item.id, needs })))
    if (free.length === 0) continue
    const lines = free.map(({ item, needs }) => `- ${item}: ${needs}`)
    facts.push(fact(["ready", line, free.map(({ item }) => item).sort()],
      `There is room on ${line}. These items can start but do not open by themselves. ${openItems}\n\n${lines.join("\n")}`, holder))
  }
  return facts
})

/** Only a return starts another check of the same items. Read the history once per revision, even after a rebuild. */
export const requestReturns = () => {
  const seen = new Map<string, { rev: number; done: number }>()
  return Effect.fnUntraced(function*(id: string, rev: number) {
    const known = seen.get(id)
    if (known?.rev === rev) return known.done
    const history = yield* (yield* Records).history("request", id)
    const done = history.find(({ value: { header } }) => header.rev < rev && header.state === "done")?.value.header.rev ?? 0
    seen.set(id, { rev, done })
    return done
  })
}

const requests = Effect.fnUntraced(function*(items: ReadonlyArray<BacklogItem>, { waitsForReply, heldBy, lastDone }: Sweep["Service"]) {
  const records = yield* Records
  const taken = (yield* records.list("request")).filter(({ value: { header } }) => header.state === "taken" && header.items.length > 0)
  if (taken.length === 0) return []
  const sheets = yield* records.list("product-ask")
  const done = new Set(items.filter(({ state }) => state === "done").map(({ id }) => id))
  const facts = []
  for (const { id, value: { header } } of taken) {
    if (openSheetOf(id, sheets) !== undefined || !header.items.every((item) => done.has(item))) continue
    if (heldBy({ address: general, subject: id })) continue
    if (waitsForReply(general)) {
      const since = (yield* saidAt(["request.returned"], id)) ?? (yield* sinceSaid(["change.merged"]))
      if (waitsForReply(general, since)) continue
    }
    const key = [header.items.toSorted(), yield* lastDone(id, header.rev)]
    facts.push(fact(key, `Check the end of the request ${id}, whose items are all done. Use \`request done\`.`, general, `request/${id}`))
  }
  return facts
})

const milestones = Effect.fnUntraced(function*({ items }: ItemsNow, { waitsForReply, heldBy }: Sweep["Service"]) {
  if (waitsForReply(general)) return []
  const records = yield* Records
  const milestones = (yield* records.find("milestones"))?.value.header
  const trials = (yield* records.list("product-ask")).map(({ value: { header } }) => header)
  const open = (milestones?.milestones ?? []).filter(({ state }) => state === "open")
  const active = activeMilestone(milestones, items, trials)
  // Earlier trials wait for a reply or the owner. Only the active milestone can wake the CTO.
  if (active === undefined) return []
  const { id } = active
  const itsTrials = trials.filter(({ milestone }) => milestone === id)
  // What its trial found broken is only proposed, and the end does not wait for it.
  const its = items.filter(({ milestone, state }) => milestone === id && (state !== "proposed" || itsTrials.length === 0))
  const later = new Set(open.slice(open.indexOf(active) + 1).map(({ id }) => id))
  const isOver = its.length > 0
    ? its.every(({ state }) => state === "done" || state === "dropped")
    : items.some(({ milestone, state }) => state === "open" && milestone !== null && later.has(milestone))
  const names = its.map(({ id }) => id).sort()
  if (!isOver || heldBy({ address: general, subject: id, items: names })) return []
  const said = itsTrials.flatMap(({ closed }) => closed ?? []).toSorted((a, b) => a.at < b.at ? -1 : 1).at(-1)
  const text = said !== undefined
    ? `At the end of the milestone ${id}, the owner answered its trial with «${said.words}». Close it with those words as its evidence`
    : its.length > 0
    ? `At the end of the milestone ${id}, all items are done. Try each condition of its \`done_when\` and close it`
    : `The milestone ${id} has no items while a later one waits for it. Write its items or close it`
  return [fact(["milestone", id, names, said], text + " with `record put milestones`.")]
})

const lineOf = ({ item, waits_for }: { readonly item: string; readonly waits_for: ReadonlyArray<string> }) => `${item} waits for ${waits_for.join(", ")}`

type Waits = "owner" | "reply" | undefined
/** A decision and an ask of the product role tell who waits for them that they are over. A sentence tells nobody. */
const isSentence = (blockedBy: string | null, decisions: ReadonlySet<string>): blockedBy is string =>
  blockedBy !== null && !decisions.has(blockedBy) && !blockedBy.startsWith("product/")

/** One that nobody else moves is enough for the general CTO to have something to do. */
const together = (all: ReadonlyArray<Waits>): Waits => all.includes(undefined) ? undefined : all.includes("reply") ? "reply" : all[0]

const stalled = Effect.fnUntraced(function*({ active, holdOf, items, open, ready }: ItemsNow, { waitsForReply, heldBy }: Sweep["Service"]) {
  if (active === undefined || ready.length > 0) return []
  const all = items.filter(({ milestone }) => milestone === active.id)
  // One that is being done frees the ones that come after it
  if (all.some(({ id }) => open.some(({ item }) => item === id))) return []
  const its = all.filter(({ state }) => state === "open")
  const records = yield* Records
  const owedOf = (items: ReadonlyArray<{ readonly item: BacklogItem["id"]; readonly waits_for: ReadonlyArray<string> }>, waits: Waits) => {
    if (waits !== undefined || waitsForReply(general)) return []
    const free = availableItems(heldBy, general, items)
    if (free.length === 0) return []
    const lines = free.map((one) => `- ${lineOf(one)}`)
    const causes = free.map(({ item, waits_for }) => [item, waits_for.toSorted()] as const).sort(([a], [b]) => a.localeCompare(b))
    return [fact(["stalled", active.id, causes],
      `Nothing can start in milestone ${active.id}. Update the items with \`record put backlog\`.\n\n${lines.join("\n")}`)]
  }
  if (its.length === 0) {
    const decisions = new Set<string>((yield* records.list("decision")).map(({ id }) => id))
    const held = all.flatMap(({ blocked_by, id, state }) => state === "blocked" && isSentence(blocked_by, decisions) ? [{ item: id, waits_for: [blocked_by] }] : [])
    if (held.length === 0) return []
    // The sentence may speak of one of these, and whoever writes it tells the general CTO when it is there
    const isWritten = (yield* records.list("research")).some(({ value: { header } }) => header.state === "asked") ||
      (yield* records.list("architecture")).some(({ value: { header } }) => header.state === "drafting" || header.state === "proposed")
    return owedOf(held, isWritten ? "reply" : undefined)
  }

  const byId = new Map(items.map((item) => [item.id, item]))
  const asked = new Set((yield* records.list("decision")).filter(({ value: { header } }) => header.state === "asked").map(({ id }) => id))
  const waitsFor = (item: BacklogItem) => {
    const hold = holdOf(item)
    if (hold?.by === "items") return hold.items.map(String)
    return [hold?.by === "question" ? `the answer of the owner to ${hold.id}` : `the request ${item.request}, that is not confirmed`]
  }
  const drafts = new Set((yield* records.list("request")).filter(({ value: { header } }) => header.state === "draft").map(({ id }) => String(id)))
  const talked = new Set<string>((yield* records.list("product-ask")).filter((ask) => !isAskOver(ask)).map(({ id }) => productOf(id)))
  /** What holds it is something that the owner did not answer, confirm or close. */
  const waitOf = (item: BacklogItem, seen: ReadonlyArray<string> = []): Waits => {
    if (seen.includes(item.id)) return undefined
    if (item.state === "blocked") return asked.has(item.blocked_by as never) || talked.has(item.blocked_by ?? "") ? "owner" : undefined
    const hold = holdOf(item)
    if (hold?.by === "question") return "owner"
    const before = item.after.flatMap((id) => byId.get(id) ?? []).filter(({ state }) => state !== "done")
    if (before.length === 0) return drafts.has(item.request ?? "") ? "owner" : undefined
    return together(before.map((one) => waitOf(one, [...seen, item.id])))
  }
  return owedOf(its.map((item) => ({ item: item.id, waits_for: waitsFor(item) })), together(its.map((item) => waitOf(item))))
})

/** Retain the record of each occurrence. A withdrawn fact can come back with a fresh attempt. */
export const restoreFacts = (sweep: Sweep["Service"]) => writeHeld(Effect.gen(function*() {
  const records = yield* Records
  const project = (yield* records.get("project")).value.header
  const builds = project.lines.some((line) => roleRow(project, "writer", line) !== undefined && roleRow(project, "reviewer", line) !== undefined)
  // An audit can finish before any line can build. Its request needs no check of what can start on the base.
  const now = builds ? yield* itemsNow : undefined
  const facts = now === undefined
    ? yield* requests((yield* records.list("backlog")).map(({ value }) => value.header), sweep)
    : [...yield* openings(now, sweep), ...yield* requests(now.items, sweep), ...yield* milestones(now, sweep), ...yield* stalled(now, sweep)]
  const missing = new Map(facts.map((one) => [one.key, one]))
  const counts = new Map<string, number>()
  const writes: NewRecord[] = []
  const at = yield* nowTime
  for (const { id, value } of yield* records.list("pending")) {
    const { header } = value
    const key = factKey(id, header)
    if (key === undefined) continue
    counts.set(key, (counts.get(key) ?? 0) + 1)
    // A fact already passed up must not create another pending for the missing holder on every sweep.
    if (header.ended_to !== undefined) {
      missing.delete(key)
      continue
    }
    // Neither an early completion nor a report after withdrawal discharges a present fact.
    if (header.state !== "open" || missing.delete(key)) continue
    const closed = { at, by: "supervisor" as const, line: "The facts that called for this work no longer hold." }
    writes.push({ kind: "pending", id, rev: header.rev, value: { ...value, header: { ...header, state: "dropped", closed } } })
  }
  for (const { key, holder, about, text } of missing.values()) {
    const id = `${at.slice(0, 10)}-fact-${key}-${(counts.get(key) ?? 0) + 1}`
    writes.push({ kind: "pending", id, rev: 0, value: {
      header: { format: "2.0", rev: 1, given_by: "supervisor", given_at: at, holder, about, by: null, state: "open", closed: null },
      ...parseBody(text)
    } })
  }
  if (writes.length > 0) return { records: writes, by: "supervisor", message: "Update pending work from the current facts" }
}), ["pending", "backlog", "milestones", "request", "product-ask", "decision", "research", "project"])
