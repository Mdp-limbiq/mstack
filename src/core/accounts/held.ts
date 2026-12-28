import { Clock, Effect } from "effect"
import { parseAddress } from "../schema/address.ts"
import type { Address, Sender } from "../schema/address.ts"
import type { AccountId, DatedId, Time } from "../schema/ids.ts"
import type { BacklogItem } from "../schema/records/backlog.ts"
import type { RequestLimit } from "../schema/records/request.ts"
import type { AccountWindowRow, ChangeRow } from "../schema/tables/index.ts"
import { ctoOfLine } from "../schema/records/project.ts"
import { Records } from "../services/records.ts"
import { MachineStore, Store } from "../services/store.ts"
import { quietUntil, shareNow } from "./limit.ts"
import { readAccountAt } from "./who-uses.ts"

// What the limit of a request holds now. It covers the request, its items and their changes, and nothing else: a duty of
// another request, of the same role too, goes on.

export interface Held {
  readonly request: DatedId
  /** As the owner said it. */
  readonly words: string
  readonly why: "hours" | "share" | "not read"
  /** When it goes on by itself, if that is known. */
  readonly until: Time | undefined
  /** Whose week it is. */
  readonly account: AccountId | undefined
  /** With "not read": the last time that somebody could. */
  readonly read_at: Time | undefined
  /** With "not read": what the reader said. */
  readonly error: string | undefined
}

/** What a duty or a message is about. A row of `inbox` is one. */
export interface About {
  readonly address: Address
  readonly subject: string
  /** Of a message. One of a role that works in a change is about that change. */
  readonly from_address?: Sender
  /** Who has to do it now, when it passed up. */
  readonly passed_to?: Address | null
  readonly change?: string | null
  /** For what is about several items and has no other subject: it is held when all of them are. */
  readonly items?: ReadonlyArray<string>
}

export type HeldBy = (about: About) => Held | undefined

const nothing: HeldBy = () => undefined
/** Until it is accepted, the general CTO may owe something of it again. */
const goingOn: ReadonlySet<string> = new Set(["confirmed", "taken", "done"])

interface Limited {
  readonly id: DatedId
  readonly limit: RequestLimit
}

/** An ask of the product role may have the id of a request, so it has a name of its own. */
const askName = (ask: string) => `product/${ask}`

const nameOf = (address: Sender | undefined): string | undefined => {
  if (address === undefined || address === "supervisor") return undefined
  const parts = parseAddress(address)
  return "change" in parts ? parts.change : "architecture" in parts ? `architecture/${parts.architecture}` : "research" in parts ? parts.research : "ask" in parts ? askName(parts.ask) : undefined
}

/** Which requests each name is of: its items, what those became, and what was asked for them. Only a product sheet is of several. */
const readNames = Effect.fnUntraced(function*(limited: ReadonlyArray<Limited>) {
  const records = yield* Records
  const requests = yield* records.list("request")
  const names = new Map<string, ReadonlyArray<DatedId>>(limited.map(({ id }) => [id, [id]]))
  const isLimited = new Set<string>(limited.map(({ id }) => id))
  // A pending names the kind too. A request and an architecture may have the same id.
  const bySubject = new Map<string, ReadonlyArray<DatedId>>(limited.map(({ id }) => [`request/${id}`, [id]]))

  const itemOf = new Map<string, string>()
  for (const { id, value: { header } } of requests) for (const item of header.items) if (!itemOf.has(item)) itemOf.set(item, id)
  // What an item says of itself wins over a list where it is too
  for (const { id, value: { header } } of yield* records.list("backlog")) if (header.request !== null) itemOf.set(id, header.request)
  for (const [item, request] of itemOf) if (isLimited.has(request)) names.set(item, [request as DatedId])

  const ofItems = (items: ReadonlyArray<string>) => items.map((item) => names.get(item)).find((one) => one !== undefined)
  const add = (name: string, requests: ReadonlyArray<DatedId> | undefined) => requests === undefined ? undefined : names.set(name, requests)

  const changes = new Map((yield* (yield* Store).rows("change")).map((one) => [one.name as string, one]))
  /** A piece is of the change that it goes into. */
  const itemsOf = (change: ChangeRow | undefined): ReadonlyArray<string> =>
    change === undefined ? [] : change.item !== null ? [change.item] : change.into === null ? [] : itemsOf(changes.get(change.into))
  for (const [name, change] of changes) {
    const its = ofItems(itemsOf(change))
    add(name, its)
    if (its !== undefined) bySubject.set(`change/${name}`, its)
  }

  for (const { id, value: { header } } of yield* records.list("architecture")) {
    const its = ofItems(header.items) ?? names.get(nameOf(header.asked_by) ?? "")
    add(id, its)
    add(`architecture/${id}`, its)
    if (its !== undefined) bySubject.set(`architecture/${id}`, its)
  }
  for (const { id, value: { header } } of yield* records.list("product-ask")) {
    const its = header.requests.filter((one) => isLimited.has(one))
    add(askName(id), its.length > 0 ? its : names.get(nameOf(header.asked_by) ?? ""))
  }
  for (const { id, value: { header } } of yield* records.list("research")) add(id, names.get(nameOf(header.asked_by) ?? ""))
  for (const { id, value: { header } } of yield* records.list("decision")) add(id, ofItems(header.blocks))
  for (const { id, value: { header } } of yield* records.list("pending")) {
    if (header.about !== null) add(`pending/${id}`, bySubject.get(header.about))
  }
  // Who has to answer a question owes it by the id of its message
  for (const { address, from_address, message, subject } of yield* (yield* Store).rows("outbox", { kind: "question" })) {
    add(message, [subject, nameOf(from_address), nameOf(address)].map((name) => names.get(name ?? "")).find((one) => one !== undefined))
  }
  return names
})

/** `at`: another moment than now, with what is known now. */
export const readHeld = Effect.fnUntraced(function*(at?: number) {
  const records = yield* Records
  const now = at ?? (yield* Clock.currentTimeMillis)
  const limited = (yield* records.list("request")).flatMap(({ id, value: { header } }): ReadonlyArray<Limited> =>
    header.limit !== null && goingOn.has(header.state) ? [{ id: id as DatedId, limit: header.limit }] : [])
  // Almost always, and then nothing else is read
  if (limited.length === 0) return nothing

  const names = yield* readNames(limited)
  const byId = new Map(limited.map((one) => [one.id, one.limit]))
  const hasShare = limited.some(({ limit }) => limit.until_used_percent !== null)
  const accountAt = hasShare ? yield* readAccountAt : () => undefined
  const windows = hasShare ? Map.groupBy(yield* (yield* MachineStore).rows("account_window"), ({ account }) => account) : new Map<AccountId, ReadonlyArray<AccountWindowRow>>()

  /** The first one that holds it: a sheet that is for two requests waits while either of them does. */
  const heldOf = ({ address, change, from_address, items, passed_to, subject }: About): Held | undefined => {
    const who = passed_to ?? address
    // The chat of the owner: what it has to show is not work of the team
    if (who === "controller") return undefined
    const heldIn = (requests: ReadonlyArray<DatedId> | undefined) => requests?.map((one) => ofRequest(one, who)).find((one) => one !== undefined)
    // What was asked of the product role may have the id of a request, and its address says which one it is
    const isAsk = [address, from_address].some((one) => nameOf(one)?.startsWith("product/") === true)
    const its = [nameOf(address), change, isAsk && !subject?.startsWith("pending/") ? undefined : subject, nameOf(from_address)]
      .map((name) => names.get(name ?? "")).find((one) => one !== undefined)
    if (its !== undefined) return heldIn(its)
    if (items === undefined || items.length === 0) return undefined
    const all = items.map((item) => heldIn(names.get(item)))
    return all.every((one) => one !== undefined) ? all[0] : undefined
  }

  const ofRequest = (request: DatedId, address: Address): Held | undefined => {
    const limit = byId.get(request)!
    const one = { request, words: limit.words, account: undefined, read_at: undefined, error: undefined }
    const quiet = quietUntil(limit, now)
    if (quiet !== undefined) return { ...one, why: "hours", until: quiet }
    const its = limit.until_used_percent === null ? undefined : accountAt(address)
    // A key has no plan, and its own limit is the one of the month
    if (its === undefined || its.provider?.paid !== "plan") return undefined
    const share = shareNow(limit.until_used_percent!, windows.get(its.account.id) ?? [], now)
    if (share._tag === "Free") return undefined
    return share._tag === "Reached"
      ? { ...one, why: "share", until: share.until, account: its.account.id }
      : { ...one, why: "not read", until: undefined, account: its.account.id, read_at: share.since, error: share.why }
  }

  return heldOf
})

/** Work on the free items now. A milestone can only be closed whole. */
export const availableItems = <A extends { readonly item: string }>(held: HeldBy, address: Address, items: ReadonlyArray<A>) =>
  items.filter(({ item }) => held({ address, subject: item }) === undefined)

/** The requests that wait now, for a role that could begin something of them. */
export const heldFor = Effect.fnUntraced(function*(heldBy: HeldBy, address: Address) {
  const requests = yield* (yield* Records).list("request")
  return requests.flatMap(({ id }) => heldBy({ address, subject: id }) ?? [])
})

/** Whether an item that nobody opened yet waits, by the CTO that would open it. */
export const readHeldItem = Effect.gen(function*() {
  const heldBy = yield* readHeld()
  const project = (yield* (yield* Records).get("project")).value.header
  return ({ id, line }: Pick<BacklogItem, "id" | "line">): Held | undefined =>
    heldBy({ address: ctoOfLine(project, line), subject: id })
})

/** The items that nobody opens yet because their request waits, by their id. Nobody owes them, so no duty says it. */
export const itemsHeld = Effect.gen(function*() {
  const records = yield* Records
  const isLimited = (yield* records.list("request")).some(({ value: { header: { limit, state } } }) => limit !== null && goingOn.has(state))
  if (!isLimited) return new Map<string, Held>()
  const heldItem = yield* readHeldItem
  const started = new Set((yield* (yield* Store).rows("change", { state: { in: ["opening", "open"] } })).map(({ item }) => item))
  return new Map((yield* records.list("backlog")).flatMap(({ id, value: { header } }) => {
    const held = header.state === "open" && !started.has(header.id) ? heldItem(header) : undefined
    return held === undefined ? [] : [[id as string, held] as const]
  }))
})
