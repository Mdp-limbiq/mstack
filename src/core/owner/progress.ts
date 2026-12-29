import { Clock, Effect } from "effect"
import { titleOf } from "../schema/body.ts"
import { parseAddress, roleOf } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import { Time } from "../schema/ids.ts"
import type { ItemId } from "../schema/ids.ts"
import type { ChangeRow } from "../schema/tables/index.ts"
import { Place } from "../program/place.ts"
import { openSheet, openSheetOf } from "../product/route.ts"
import { releasesOfToday } from "../releases/find.ts"
import { OwnerText } from "../services/owner-text.ts"
import type { OwnerTexts } from "../services/owner-text.ts"
import { Platform } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { requestWait } from "./asked.ts"
import { nowTime } from "./check-text.ts"
import { localDay, localHour } from "./local-time.ts"
import { itemOf, noticeHash } from "./marks.ts"
import { milestoneTitle, requestTitle, shorten } from "./titles.ts"
import { readItemsHeld, waitingDuties } from "./waits.ts"

const second = 1000
const hour = 3600 * second
/** The plugin says every ten seconds that it is there. */
const silent = 60 * second
/** A day of the owner, in any time zone and with a change of hour. */
const longestDay = 25 * hour

const open = ["opening", "open"] as const

export const itemTitle = Effect.fnUntraced(function*(item: ItemId | null) {
  const found = item === null ? undefined : yield* (yield* Records).find("backlog", item)
  return found === undefined ? undefined : shorten(titleOf(found.value) ?? found.id)
})

/** A request that the owner confirmed and that has no change open yet is moving too, unless nothing of it can go on. */
const requestsMoving = Effect.fnUntraced(function*(changes: ReadonlyArray<ChangeRow>, elsewhere: ReadonlySet<string>) {
  const records = yield* Records
  const going = (yield* records.list("request")).filter(({ value }) => ["confirmed", "taken"].includes(value.header.state))
  const some = yield* Effect.filter(going, ({ id, value: { header } }) =>
    Effect.gen(function*() {
      if (elsewhere.has(id)) return false
      if (header.items.some((item) => changes.some((change) => change.item === item))) return false
      const items = yield* Effect.forEach(header.items, (item) => records.find("backlog", item))
      const left = items.filter((item) => item !== undefined && !["done", "dropped"].includes(item.value.header.state))
      return left.length === 0 || left.some((item) => item!.value.header.state !== "blocked")
    }))
  return some.map(({ value }) => shorten(requestTitle(value)))
})

/** The ones that are in the sheet that is being talked over, until the owner closes it. */
const waitingForSheet = Effect.gen(function*() {
  const records = yield* Records
  const asks = yield* records.list("product-ask")
  return (yield* records.list("request")).filter(({ id, value: { header } }) => header.state === "confirmed" && openSheetOf(id, asks) !== undefined)
})

/** Each action for the owner counts once, however many items it holds. */
const waitingForOwner = Effect.fnUntraced(function*(says: OwnerTexts["progress"]) {
  const records = yield* Records
  const decisions = (yield* records.list("decision")).filter(({ value }) => value.header.state === "asked")
  const requests = (yield* records.list("request")).flatMap((record) => {
    const action = requestWait(record)
    if (action === undefined) return []
    const title = shorten(requestTitle(record.value))
    return [action === "try" ? says.tried(title) : title]
  })
  const asks = yield* records.list("product-ask")
  const sheet = openSheet(asks)
  const trials = asks.flatMap(({ value: { header } }) => header.for === "trial" && header.state === "answered" ? [header.milestone!] : [])
  return [
    ...decisions.map(({ id, value }) => shorten(titleOf(value) ?? id)),
    ...(sheet?.value.header.state === "answered" ? [says.sheet] : []),
    ...yield* Effect.forEach(trials, (id) => Effect.map(milestoneTitle(id), (title) => says.trial(shorten(title)))),
    ...requests
  ]
})

/** The notices of work that stopped, until the owner sees them. */
const stoppedNotices = Effect.fnUntraced(function*(justShown: string | undefined) {
  const store = yield* Store
  const stopped = (yield* (yield* Records).list("notice")).filter(({ value: { header } }) => header.kind === "stopped" && header.state === undefined)
  const unseen = yield* Effect.filter(stopped, ({ id, value }) =>
    itemOf("notice", id) === justShown
      ? Effect.succeed(false)
      : Effect.map(store.row("shown", { item: itemOf("notice", id), text_hash: noticeHash(value) }), (row) => row === undefined))
  return unseen.map(({ id, value }) => shorten(titleOf(value) ?? id))
})

/** Said once, also when who prints the lines of several projects does not know whether it is there. */
export const ofProject = (project: string, line: string): string => (line.startsWith(`${project}: `) ? line : `${project}: ${line}`)

/**
 * `line`: the one that goes at the end of each answer to the owner. It comes from the records and the state of now, and nothing
 * keeps it. `team_down`: what it says of the team, when that is what stopped. `justShown`: an item that this same call
 * marks as shown.
 */
export const progressNow = Effect.fnUntraced(function*(justShown?: string) {
  const store = yield* Store
  const text = yield* (yield* OwnerText).group("progress")
  const zone = yield* (yield* Platform).timeZone
  const now = yield* nowTime
  const millis = yield* Clock.currentTimeMillis

  const changes = yield* store.rows("change", { state: { in: open } }, { order: ["opened_at", "name"] })
  const titles = yield* Effect.forEach(changes, ({ item }) => Effect.map(itemTitle(item), (title) => title ?? text.withNoItem))
  const merged = yield* store.rows("change", { state: "merged", ended_at: { after: Time.make(new Date(millis - longestDay).toISOString()) } })
  const doneToday = merged.filter((one) => localDay(one.ended_at!, zone) === localDay(now, zone)).length

  const when = (time: Time) => text.hour(localHour(time, zone), localDay(time, zone) === localDay(now, zone) ? undefined : localDay(time, zone))
  const team = yield* store.row("service", { name: "dsh" })
  const team_down = team?.seen_at == null
    ? text.neverStarted
    : Date.parse(team.seen_at) < millis - silent ? text.teamDown(when(team.seen_at)) : undefined
  const stopped = [...(team_down === undefined ? [] : [team_down]), ...yield* stoppedNotices(justShown)]

  const waiting = yield* waitingDuties
  const aboutOf = Effect.fnUntraced(function*(address: Address) {
    const parts = parseAddress(address)
    const change = "change" in parts ? yield* store.row("change", { name: parts.change }) : undefined
    return { about: change === undefined ? undefined : yield* itemTitle(change.item), role: text.roles[roleOf(address)] }
  })
  const quota = new Map<string, { readonly roles: Set<string>; readonly about: string | undefined; readonly until: string }>()
  const turns = new Map<string | undefined, Set<string>>()
  for (const { address, next_try_at, place, plan_until, until } of waiting.filter(({ waits_for }) => waits_for === "account")) {
    const { about, role } = yield* aboutOf(address)
    // The account is open: it has as many at work as it takes
    if (place !== undefined) {
      turns.set(about, (turns.get(about) ?? new Set()).add(role))
      continue
    }
    const says = until !== undefined
      ? text.until(when(until))
      : plan_until !== undefined
      ? text.planUntil(when(plan_until))
      : text.noHour(next_try_at === undefined ? undefined : when(next_try_at))
    const group = quota.get(`${about}\n${says}`) ?? { roles: new Set(), about, until: says }
    group.roles.add(role)
    quota.set(`${about}\n${says}`, group)
  }

  const allHeld = [...waiting.flatMap(({ held }) => held ?? []), ...(yield* readItemsHeld).values()]
  const limits = new Map<string, { readonly request: string; readonly until: string }>()
  for (const held of allHeld) {
    const { request, until, why } = held
    const found = yield* (yield* Records).find("request", request)
    const its = {
      request: shorten(found === undefined ? request : requestTitle(found.value)),
      until: why === "not read" ? text.untilRead : until === undefined ? text.untilWeek : text.until(when(until))
    }
    limits.set(`${request}\n${its.until}`, its)
  }

  const { controller, project } = yield* Place
  const byProduct = yield* waitingForSheet
  const releases = yield* (yield* OwnerText).group("releases")
  const line = text.line({
    moving: [...titles, ...yield* requestsMoving(changes, new Set([...allHeld.map(({ request }) => request), ...byProduct.map(({ id }) => id)]))],
    doneToday,
    waiting: yield* waitingForOwner(text),
    byProduct: byProduct.map(({ value }) => shorten(requestTitle(value))),
    stopped,
    quota: [...quota.values()].map(({ about, roles, until }) => ({ roles: [...roles], about, until })),
    limits: [...limits.values()],
    releases: (yield* releasesOfToday(millis)).map(({ environment, state, approved_at }) => ({
      environment,
      says: state === "approved" ? releases.states.approved(localDay(approved_at!, zone)) : releases.states[state]
    })),
    turns: [...turns].map(([about, roles]) => ({ roles: [...roles], about }))
  })
  // A chat with several puts one line of each at the end of its answer
  const its = (yield* controller)?.isPortfolio === true ? ofProject((yield* project).name, line) : line
  return { line: its, ...(team_down === undefined ? {} : { team_down }) }
})

/** Only the line, for who puts it beside something else. */
export const progressLine = (justShown?: string) => Effect.map(progressNow(justShown), ({ line }) => line)
