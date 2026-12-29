import { Effect, Schema } from "effect"
import { waitsForPlace } from "../admission/sessions.ts"
import type { WaitingNow } from "../admission/sessions.ts"
import { holdOf } from "../duties/items/hold-of.ts"
import { credentialDates } from "../infrastructure/credentials.ts"
import { pushIdentity } from "../infrastructure/git-host.ts"
import { triggersNow } from "../infrastructure/triggers.ts"
import { productOf } from "../product/now.ts"
import { openSheet, openSheetOf } from "../product/route.ts"
import type { AskSaid } from "../product/route.ts"
import type { status } from "../program/contracts/status.ts"
import { Place } from "../program/place.ts"
import { today } from "../records/write.ts"
import { Address, parseAddress } from "../schema/address.ts"
import { titleOf } from "../schema/body.ts"
import { priorities } from "../schema/duties.ts"
import type { WaitsFor } from "../schema/duties.ts"
import { ChangeName, DatedId, ItemId } from "../schema/ids.ts"
import type { AccountId, Time } from "../schema/ids.ts"
import { releasesNow } from "../releases/find.ts"
import { stagesOf } from "../schema/records/architecture-target.ts"
import { activeMilestone } from "../schema/records/milestones.ts"
import { productLines } from "../schema/records/project.ts"
import { Platform } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import type { ChangeNow } from "../services/stages.ts"
import { MachineStore, Store } from "../services/store.ts"
import { requestWait, saidAt, toConfirmSince } from "./asked.ts"
import { refuse } from "./check-text.ts"
import { localTime } from "./local-time.ts"
import { requestTitle } from "./titles.ts"
import { readItemsHeld, waitingDuties } from "./waits.ts"
import type { WaitingDuty } from "./waits.ts"

// What is happening, one line for each thing and for each wait. It is for the roles and the chats, so
// it is in English and has the internal names.

export type StatusLine = (typeof status.forms.only.output)["Type"]

interface Line extends Omit<StatusLine, "text"> {
  /** What it is, when the names are not enough. */
  readonly more?: string | undefined
  /** Everything that it is about, for who asks for one name. */
  readonly names: ReadonlyArray<string>
}

/** Leaves out what is not known, because a key of the output is there or it is not. */
const line = (one: {
  readonly about: Line["about"]
  readonly subject: string
  readonly state: string
  readonly names?: ReadonlyArray<string | null | undefined>
  readonly value?: string | undefined
  readonly owes?: string | null | undefined
  readonly waits_for?: string | null | undefined
  readonly waits?: WaitsFor | null | undefined
  readonly account?: AccountId | undefined
  readonly place?: string | undefined
  readonly decision?: DatedId | undefined
  readonly items?: ReadonlyArray<ItemId> | undefined
  readonly sheet?: Line["sheet"] | undefined
  readonly since?: Time | null | undefined
  readonly until?: Time | null | undefined
  readonly more?: string | undefined
}): Line => {
  const { about, more, names = [], state, subject, ...rest } = one
  return {
    about,
    subject,
    state,
    more,
    names: [subject, ...names].filter((name): name is string => typeof name === "string"),
    ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null && value !== undefined))
  }
}

const textOf = ({ about, more, owes, since, state, subject, until, value, waits_for }: Line, zone: string): string => {
  if (about === "release" && state === "approved") {
    const when = since === undefined ? "" : ` on ${localTime(since, zone)}`
    return `release ${subject}: approved by the owner for ${value}${when}. This version of mstack does not dispatch it.`
  }
  return [
    `${about} ${subject}: ${state}`,
    value,
    more,
    owes === undefined ? undefined : `next step of ${owes}`,
    waits_for === undefined ? undefined : `waits for ${waits_for}`,
    since === undefined ? undefined : `since ${localTime(since, zone)}`,
    until === undefined ? undefined : `until ${localTime(until, zone)}`
  ].filter((part) => part !== undefined).join(", ")
}

const waitNames: Readonly<Record<WaitsFor, string>> = {
  memory: "memory",
  "check slot": "a place for its checks",
  account: "quota",
  owner: "the owner",
  check: "its checks",
  reply: "a reply",
  cto: "its CTO",
  limit: "the limit of its request"
}

// ---------------------------------------------------------------- each kind of thing

/** Whose turn it is in the sheet that is being talked over. */
const sheetWaits = ({ value: { header: { state } } }: AskSaid): WaitsFor => (state === "answered" ? "owner" : "reply")

interface SheetWait {
  readonly waits_for: string
  readonly waits?: WaitsFor
  readonly sheet?: Line["sheet"]
}

/** What a sheet that is being talked over makes something wait for. */
const waitsForSheet = (ask: AskSaid): SheetWait =>
  sheetWaits(ask) === "owner"
    ? { waits_for: `the owner to close the sheet ${ask.id}`, waits: "owner", sheet: "owner" }
    : { waits_for: `the product role to answer ${ask.id}`, waits: "reply", sheet: "role" }

/** What a request that is confirmed waits for: the sheet that has it, or its items. */
const confirmedWaits = (id: string, asks: ReadonlyArray<AskSaid>): SheetWait => {
  const ask = openSheetOf(id, asks)
  return ask === undefined ? { waits_for: "general-cto to take it" } : waitsForSheet(ask)
}

/** The sheet that is being talked over. */
const sheetLines = Effect.fnUntraced(function*(asks: ReadonlyArray<AskSaid>) {
  const ask = openSheet(asks)
  if (ask === undefined) return []
  const { requests, state } = ask.value.header
  const waits = sheetWaits(ask)
  const isOfOwner = waits === "owner"
  return [line({
    about: "sheet",
    subject: ask.id,
    state,
    names: requests,
    more: requests.length === 0 ? undefined : `for ${requests.join(", ")}`,
    waits_for: isOfOwner ? "the owner to close it, or to say what is missing" : "the product role",
    waits,
    since: yield* saidAt(isOfOwner ? "product.answered" : ["product.asked", "product.replied"], ask.id)
  })]
})

const requestLines = Effect.fnUntraced(function*(asks: ReadonlyArray<AskSaid>) {
  const records = yield* Records
  const waits = {
    confirm: "the owner to confirm it",
    limit: "the owner to confirm another limit",
    try: "the controller to try it"
  }
  const live = (yield* records.list("request")).filter(({ value }) => ["draft", "confirmed", "taken", "done"].includes(value.header.state))
  return yield* Effect.forEach(live, (record) =>
    Effect.gen(function*() {
      const { id, value } = record
      const { items, state } = value.header
      const states = yield* Effect.forEach(items, (item) => Effect.map(records.find("backlog", item), (one) => one?.value.header.state))
      const done = states.filter((one) => one === "done").length
      const action = requestWait(record)
      const confirmation = action === "confirm" || action === "limit"
      const waiting = action !== undefined ? { waits_for: waits[action] } : state === "confirmed" ? confirmedWaits(id, asks) : {}
      return line({
        about: "request",
        subject: id,
        state,
        names: items,
        more: `«${requestTitle(value)}»${items.length === 0 ? "" : `, ${done} of ${items.length} items done`}`,
        ...waiting,
        ...(confirmation ? { waits: "owner" } : {}),
        since: confirmation
          ? yield* toConfirmSince(record)
          : state === "confirmed" || state === "done"
          ? yield* saidAt(`request.${state}`, id)
          : undefined
      })
    }))
})

/** The batch that is running now: there is one at a time. */
const batchNow = Effect.gen(function*() {
  const store = yield* Store
  const batch = yield* store.row("batch", { state: { in: ["building", "checking", "publishing", "one_by_one"] } }, { order: ["-at"] })
  if (batch === undefined) return undefined
  const members = yield* store.rows("batch_member", { batch: batch.id }, { order: ["position"] })
  return { batch, members: members.map(({ change }) => change) }
})

type Batch = Effect.Success<typeof batchNow>

const changeLine = (now: ChangeNow, batch: Batch) => {
  const { change, full, quick } = now.facts
  const waits = now.stage === "checking"
    ? `its ${quick === "running" ? "quick" : full === "running" ? "full" : "next"} checks`
    : now.stage === "queued"
    ? batch === undefined ? "the merge queue" : batch.members.includes(change.name) ? `the batch ${batch.batch.id}` : `the batch ${batch.batch.id} to end`
    : now.stage === "approving" && now.facts.architectureDue?.length
    ? change.item === null ? "the danger paths to be removed" : `a decided architecture for ${change.item}`
    : undefined
  return line({
    about: "change",
    subject: change.name,
    state: now.stage,
    names: [change.item, now.owes, change.writer],
    more: `round ${now.round}`,
    owes: now.owes,
    waits_for: waits,
    waits: now.stage === "checking" ? "check" : undefined,
    since: now.since
  })
}

const queueLine = ({ batch, members }: NonNullable<Batch>) =>
  line({
    about: "queue",
    subject: batch.id,
    state: batch.state.replaceAll("_", " "),
    names: members,
    more: `with ${members.length === 0 ? "nothing yet" : members.join(", ")}`,
    since: batch.at
  })

const checkLines = Effect.gen(function*() {
  const store = yield* Store
  const running = yield* store.rows("check_result", { state: "running" }, { order: ["started_at"] })
  return yield* Effect.forEach(running, ({ asked_by, started_at, suite, tree_key }) =>
    Effect.gen(function*() {
      const of = yield* store.rows("submission", suite === "quick" ? { quick_key: tree_key } : { full_key: tree_key }, { order: ["at"] })
      const changes = [...new Set(of.map(({ change }) => change))]
      return line({
        about: "check",
        subject: changes.length === 0 ? tree_key.slice(0, 12) : changes.join(", "),
        state: `${suite} checks running`,
        names: [...changes, asked_by],
        more: `asked by ${asked_by}`,
        since: started_at
      })
    }))
})

/** Why, and whose. The hour is said at the end of the line. */
const waitText = ({ account, held, waits_for }: Pick<WaitingDuty, "account" | "held" | "waits_for">) => {
  if (waits_for === null) return undefined
  const its = `${waitNames[waits_for]}${waits_for === "limit" || account === undefined ? "" : ` of ${account}`}`
  if (held === undefined) return its
  const why = {
    hours: "",
    share: ` by the week of ${account}`,
    "not read": `, because nobody could read the week of ${account} in the last hour${held.error === undefined ? "" : ` (${held.error})`}`
  }[held.why]
  return `${its} ${held.request}${why}`
}

/** What holds one that has no place, and why there is none now. */
const placeText = ({ account, says, waits_for }: { readonly account: AccountId | null | undefined; readonly says: string; readonly waits_for: WaitsFor }) =>
  `${waits_for === "account" ? `a place${account == null ? "" : ` of ${account}`}` : waitNames[waits_for]}: ${says}`

const checksOf: Partial<Record<WaitingNow["class"], string>> = {
  [priorities.merge]: "batch",
  [priorities.review]: "quick",
  [priorities.fullChecks]: "full"
}

/** What waits for a place of the computer and no duty says. A new change is said by the items that are ready to open. */
const placeLines = Effect.fnUntraced(function*(places: ReadonlyArray<WaitingNow>, waiting: ReadonlyArray<WaitingDuty>) {
  const said = new Set(waiting.filter(({ passed_to, waits_for }) => passed_to === null && waits_for !== null).map(({ address }) => address))
  // They ask in this order, and a place does not know whose product it is for
  const products = [...yield* (yield* Store).rows("serve", { state: "wanted" }, { order: ["asked_at"] })]
  return places.flatMap((one) => {
    const { account, purpose, says, since, waits_for, who } = one
    const its = { state: "waiting", waits_for: placeText(one), waits: waits_for, place: says, since }
    switch (purpose) {
      case "check": {
        const suite = checksOf[one.class] ?? `class ${one.class}`
        return [line({ about: "check", subject: `${suite} checks`, ...its })]
      }
      case "serve": {
        const product = products.shift()
        // Nobody wants it any more
        if (product === undefined) return []
        return [line({ about: "product", subject: product.change, more: product.side === "change" ? undefined : `side ${product.side}`, names: [product.asked_by], ...its })]
      }
      case "session":
        return who !== null && said.has(who) ? [] : [line({ about: "session", subject: who ?? `class ${one.class}`, names: [account], account: account ?? undefined, ...its })]
      default:
        return []
    }
  })
})

const dutyLine = (duty: WaitingDuty) => {
  const { account, address, held, kind, passed_to, place, plan_until, since, subject, until, waits_for } = duty
  return line({
    about: "duty",
    subject: `${kind} ${subject}`,
    state: passed_to === null ? "waiting" : "left undone",
    names: [subject, address, account, passed_to, held?.request],
    more: `of ${address}`,
    owes: passed_to,
    waits_for: place === undefined || waits_for === null ? waitText(duty) : placeText({ account, says: place, waits_for }),
    waits: waits_for,
    account,
    place,
    since,
    until: until ?? plan_until
  })
}

/** What the provider did not say: whose hour it is, and when it is tried again. */
const hourText = ({ next_try_at, plan_until, until }: WaitingDuty, zone: string) => {
  if (until !== undefined) return undefined
  const whose = plan_until === undefined ? "with no known hour" : "with the hour of its plan"
  return next_try_at === undefined ? whose : `${whose}, tried again at ${localTime(next_try_at, zone)}`
}

/** One for each account that is spent and that a duty of this project waits for. */
const accountLines = Effect.fnUntraced(function*(waiting: ReadonlyArray<WaitingDuty>, zone: string) {
  const spent = waiting.filter(({ place, waits_for }) => waits_for === "account" && place === undefined)
  const accounts = [...new Set(spent.flatMap(({ account }) => account ?? []))].sort()
  const machine = yield* MachineStore
  return yield* Effect.forEach(accounts, (account) =>
    Effect.map(machine.row("account_state", { account }), (state) =>
      line({
        about: "account",
        subject: account,
        state: state?.state ?? "unknown",
        names: spent.filter((one) => one.account === account).map(({ address }) => address),
        more: hourText(spent.find((one) => one.account === account)!, zone),
        until: state?.resets_at ?? spent.find((one) => one.account === account)?.plan_until
      })))
})

const sessionLines = Effect.gen(function*() {
  const live = yield* (yield* Store).rows("session", { state: { in: ["starting", "busy", "waiting"] } }, { order: ["address"] })
  return live.map((one) =>
    line({
      about: "session",
      subject: one.address,
      state: one.state === "waiting" ? "waiting inside a tool" : one.state,
      names: [one.change, one.account],
      more: `turn ${one.turn}, ${one.model} at ${one.effort}`
    }))
})

/** Where the project is on the way to its goal, and how near what measures it is to running out. */
const stageLines = Effect.gen(function*() {
  const now = yield* triggersNow
  if (now === undefined) return []
  const its = now.target.stages[stagesOf(now.target).indexOf(now.stage)]
  return [
    line({ about: "stage", subject: now.stage, state: "current", value: its?.line }),
    ...now.triggers.map(({ reached, subject, trigger, values }) => {
      const last = values.at(-1)
      const { full, measure, near, unit, when } = trigger
      return line({
        about: "trigger",
        subject,
        state: reached,
        names: [now.stage, trigger.id, measure],
        value: last === undefined ? undefined : `${last.value} ${unit}`,
        more: `of ${measure}, near when ${when} ${near} and full when ${when} ${full}`,
        since: last?.at
      })
    })
  ]
})

/** Of the active milestone, and the one that is asked for. An item that is moving is said by its change. */
const itemLines = Effect.fnUntraced(function*(
  asked: string | undefined,
  { asks: talked, changes, places }: { readonly asks: ReadonlyArray<KeptRecord<"product-ask">>; readonly changes: ReadonlyArray<ChangeNow>; readonly places: ReadonlyArray<WaitingNow> }
) {
  const room = places.find(({ purpose }) => purpose === "change")
  const records = yield* Records
  const all = [...yield* records.list("backlog")].sort((a, b) =>
    a.value.header.priority - b.value.header.priority || (a.id < b.id ? -1 : 1))
  const byId = new Map(all.map((item) => [item.id, item]))
  const heldItems = yield* readItemsHeld
  const decisions = yield* records.list("decision")
  const questions = decisions.filter(({ value }) => value.header.state === "asked")
  const milestones = yield* records.find("milestones")
  const requests = new Map((yield* records.list("request")).map(({ id, value }) => [id as string, value.header.state]))
  const around = {
    active: activeMilestone(milestones?.value.header, all.map(({ value: { header } }) => header), talked.map(({ value: { header } }) => header))?.id,
    stateOf: (id: string) => byId.get(id as ItemId)?.value.header.state,
    requestState: (id: string) => requests.get(id),
    questions: questions.map(({ id, value }) => ({ id, blocks: value.header.blocks })),
  }

  const one = Effect.fnUntraced(function*({ id, value }: KeptRecord<"backlog">) {
    const { blocked_by, milestone, request, state } = value.header
    const change = changes.find((now) => now.facts.change.item === id)
    const asks = questions.find((decision) => blocked_by === decision.id || decision.value.header.blocks.some((item) => item === id))
    const isAsked = asked === id
    const more = `«${titleOf(value) ?? id}»`
    const names = [request, asks?.id, change?.facts.change.name]
    const make = (about: "item" | "next", says: string, rest: Partial<Parameters<typeof line>[0]> = {}) =>
      [line({ about, subject: id, state: says, names, more, ...rest })]

    if (state === "done" || state === "dropped" || state === "proposed") return isAsked ? make("item", state) : []
    if (asks !== undefined) {
      return make("item", state, { waits_for: `the owner to answer ${asks.id}`, waits: "owner", decision: DatedId.make(asks.id), since: yield* saidAt("decision.asked", asks.id) })
    }
    if (state === "blocked") {
      // It may be a sentence of whoever blocked it
      const decision = decisions.find((one) => one.id === blocked_by)
      const item = all.find((one) => one.id === blocked_by)
      const sheet = openSheet(talked)
      return make("item", state, {
        waits_for: blocked_by,
        ...(sheet !== undefined && blocked_by === productOf(sheet.id) ? waitsForSheet(sheet) : {}),
        decision: decision === undefined ? undefined : DatedId.make(decision.id),
        items: item === undefined ? undefined : [ItemId.make(item.id)]
      })
    }
    if (change !== undefined) return isAsked ? make("item", "open", { more: `${more}, its change is ${change.facts.change.name}` }) : []
    const hold = holdOf(value.header, around)
    switch (hold?.by) {
      case undefined: {
        const held = heldItems.get(id)
        if (held !== undefined) {
          return make("item", state, {
            waits_for: waitText({ account: held.account, held, waits_for: "limit" }),
            waits: "limit",
            account: held.account,
            until: held.until
          })
        }
        return make("next", "ready to open", room === undefined ? {} : {
          // What the owner said of all the changes is not the limit of one request
          ...(room.waits_for === "limit" ? { waits_for: `room for one more change: ${room.says}` } : { waits_for: placeText(room), waits: room.waits_for }),
          place: room.says,
          since: room.since
        })
      }
      case "items":
        return make("item", state, { waits_for: hold.items.join(", "), items: hold.items })
      case "request":
        return make("item", state, {
          waits_for: hold.id === null ? "a request that the owner confirmed" : `the request ${hold.id} to be confirmed`,
          waits: hold.id !== null && requests.get(hold.id) === "draft" ? "owner" : undefined
        })
      default:
        return isAsked ? make("item", state, { waits_for: milestone === null ? "a milestone" : `the milestone ${milestone}` }) : []
    }
  })
  return (yield* Effect.forEach(all, one)).flat()
})

/** The ones whose date passed, until they are changed, and with what mstack pushes when it is not the key of the project. */
const credentialLines = Effect.gen(function*() {
  const records = yield* Records
  const inventory = yield* records.find("credentials")
  const passed = inventory === undefined ? [] : credentialDates(inventory.value.header, yield* today).passed
  const identity = yield* pushIdentity(yield* (yield* Place).project, (yield* records.mstackYaml()).merge.push)
  const why = identity._tag === "User"
    ? {
      "no key": "it has no key of its own here",
      "not tried": "its host has not taken the key of the project as its remote is now",
      "not ssh": "SSH cannot use the address of its remote"
    }[identity.why]
    : undefined
  return [
    ...passed.map(({ due, name }) => line({ about: "credential", subject: name, state: `had to be changed by ${due}` })),
    ...(why === undefined ? [] : [line({
      about: "credential",
      subject: "git-host",
      state: "mstack pushes with the git of the user",
      more: `that may do more than push, because ${why}. \`mstack setup --install\` makes the key, tries it and says what is missing`
    })])
  ]
})

/** What waits for the owner's yes, what goes out, and what did not. */
const releaseLines = Effect.map(releasesNow, (all) =>
  all.map(({ approved_at, decision, destructive, environment, id, isByPage, state }) =>
    line({
      about: "release",
      subject: id,
      state,
      names: [environment, decision],
      value: environment,
      more: [
        ...(destructive ? ["it deletes data or changes permissions"] : []),
        ...(isByPage ? ["this project does not release through mstack: the owner approves it in the page of its provider"] : [])
      ].join(", ") || undefined,
      ...(state === "pending" ? { waits_for: "the owner's yes", waits: "owner" as const, decision } : {}),
      since: approved_at
    })))

// ---------------------------------------------------------------- all of it, or one name

const everything = Effect.fnUntraced(function*(asked: string | undefined, zone: string) {
  const changes = [...yield* (yield* Stages).open].sort((a, b) => (a.facts.change.opened_at < b.facts.change.opened_at ? -1 : 1))
  const batch = yield* batchNow
  const places = yield* waitsForPlace
  const waiting = [...yield* waitingDuties].sort((a, b) => (a.since < b.since ? -1 : 1))
  const asks = yield* (yield* Records).list("product-ask")
  return [
    ...yield* requestLines(asks),
    ...yield* sheetLines(asks),
    ...changes.map((now) => changeLine(now, batch)),
    ...(batch === undefined ? [] : [queueLine(batch)]),
    ...yield* checkLines,
    ...yield* placeLines(places, waiting),
    ...waiting.map(dutyLine),
    ...yield* accountLines(waiting, zone),
    ...yield* sessionLines,
    ...yield* credentialLines,
    ...yield* stageLines,
    ...yield* releaseLines,
    ...yield* itemLines(asked, { asks, changes, places })
  ]
})

/** Something that exists and of which nothing moves or waits. */
const atRest = Effect.fnUntraced(function*(name: string) {
  const store = yield* Store
  const records = yield* Records
  if (Schema.is(ChangeName)(name)) {
    const row = yield* store.row("change", { name })
    if (row !== undefined) return line({ about: "change", subject: name, state: row.state, since: row.ended_at ?? row.opened_at })
    const record = yield* records.find("change", name)
    if (record !== undefined) return line({ about: "change", subject: name, state: record.value.header.outcome })
  }
  if (Schema.is(DatedId)(name)) {
    const record = yield* records.find("request", name)
    if (record !== undefined) return line({ about: "request", subject: name, state: record.value.header.state })
    const ask = yield* records.find("product-ask", name)
    const release = yield* records.find("release", name)
    if (release !== undefined) return line({ about: "release", subject: name, state: release.value.header.state, value: release.value.header.environment, since: release.value.header.approved_at })
    if (ask?.value.header.for === "sheet") return line({ about: "sheet", subject: name, state: ask.value.header.state, names: ask.value.header.requests })
  }
  if (Schema.is(Address)(name) && (yield* existsAddress(name))) {
    const session = yield* store.row("session", { address: name }, { order: ["-last_seen_at"] })
    return line({
      about: "session",
      subject: name,
      state: session === undefined ? "never started" : session.state,
      more: "nothing of it waits",
      since: session?.last_seen_at
    })
  }
  return undefined
})

const existsAddress = Effect.fnUntraced(function*(address: Address) {
  const records = yield* Records
  const parts = parseAddress(address)
  switch (parts.role) {
    case "controller":
    case "general-cto":
    case "infrastructure-cto":
    case "documenter":
      return true
    case "line-cto":
      return productLines((yield* records.get("project")).value.header).includes(parts.line)
    case "writer":
    case "reviewer":
      return (yield* (yield* Store).row("change", { name: parts.change })) !== undefined
    case "researcher":
      return (yield* records.find("research", parts.research)) !== undefined
    case "architect":
    case "architecture-reviewer":
      return (yield* records.find("architecture", parts.architecture)) !== undefined
    case "product":
      return (yield* records.find("product-ask", parts.ask)) !== undefined
    case "operator":
      return (yield* records.list("runbook")).some(({ value }) => value.header.area === parts.area)
  }
})

export const statusLines = Effect.fnUntraced(function*(name?: string) {
  const zone = yield* (yield* Platform).timeZone
  const all = yield* everything(name, zone)
  const some = name === undefined ? all : all.filter((one) => one.names.includes(name))
  // What it is goes before what is around it
  const itself = some.filter((one) => one.subject === name)
  const lines = [...itself, ...some.filter((one) => one.subject !== name)]
  if (name !== undefined && lines.length === 0) {
    const rest = yield* atRest(name)
    if (rest !== undefined) lines.push(rest)
  }
  if (name !== undefined && lines.length === 0) {
    return yield* refuse("no-such-name", `Nothing here has the name \`${name}\``, "Give a change, an address, an item or a request. `mstack status` with no name lists what moves")
  }
  return lines.map((one): StatusLine => {
    const { more: _, names: __, ...rest } = one
    return { ...rest, text: textOf(one, zone) }
  })
})
