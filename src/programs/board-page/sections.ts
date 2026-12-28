import { Schema } from "effect"
import { localDay, localHour } from "../../core/owner/local-time.ts"
import { Address, parseAddress, roleOf } from "../../core/schema/address.ts"
import { DutyKind, dutyKinds } from "../../core/schema/duties.ts"
import type { Time } from "../../core/schema/ids.ts"
import type { OwnerTexts } from "../../core/services/owner-text.ts"
import type { BoardFacts, StatusLine, Waiting } from "./ask.ts"

// What the owner reads, out of what the programs said. Each line of `mstack status` is one row, and none is left out:
// what is said of the work is decided there, and here it only gets the title of its record and a sentence.

export interface Row {
  /** The line of `mstack status` that it is, by its thing and its name. */
  readonly of?: string
  readonly title: string
  readonly says: string
  /** Whole, as somebody wrote it. */
  readonly detail?: string
}
export type SectionName = "waits" | "moves" | "stopped" | "finished" | "next" | "notices"
export interface Group {
  readonly title?: string
  readonly rows: ReadonlyArray<Row>
}
export interface Section {
  readonly name: SectionName
  readonly groups: ReadonlyArray<Group>
}

export interface Reader {
  readonly text: OwnerTexts["board"]
  /** The hours and the roles are said as in the line of progress. */
  readonly progress: OwnerTexts["progress"]
  readonly zone: string
  readonly now: Time
}

const week = 7 * 86_400_000

type MoveGroup = keyof OwnerTexts["board"]["groups"]
interface Placed {
  readonly section: SectionName
  readonly group?: MoveGroup
  readonly row: Row
}

export const whenOf = ({ now, progress, zone }: Reader) => (at: Time) =>
  progress.hour(localHour(at, zone), localDay(at, zone) === localDay(now, zone) ? undefined : localDay(at, zone))

const upper = (text: string) => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`

const titlesOf = ({ records, status }: BoardFacts, { progress, text }: Reader) => {
  const of = (all: ReadonlyArray<{ readonly id: string; readonly title: string }>) => new Map(all.map(({ id, title }) => [id, title]))
  const items = of(records.backlog)
  const sheets = new Set(status.flatMap(({ about, subject }) => (about === "sheet" ? [subject] : [])))
  const changes = new Map(records.change.map(({ header: { item }, id }) => [id, item === null ? upper(progress.withNoItem) : items.get(item) ?? id]))
  const requestOf = new Map(records.backlog.map(({ header: { request }, id }) => [id, request]))
  const decisions = of(records.decision)
  const asked = of(records.decision.filter(({ header }) => header.state === "asked"))
  const done = of(records.request.filter(({ header }) => header.state === "done"))
  const requests = of(records.request)
  const architectures = of(records.architecture)
  const notices = of(records.notice)
  /** By the kind of the duty: two records of different kinds may have one name. */
  const ofDuty = (kind: string, subject: string): string | undefined => {
    if (!Schema.is(DutyKind)(kind)) return undefined
    switch (dutyKinds[kind].subject) {
      case "change":
        return changes.get(subject) ?? subject
      case "architecture":
        return architectures.get(subject)
      case "request":
        return requests.get(subject)
      case "decision":
        return subject.startsWith("product/") ? text.productAsked : decisions.get(subject)
      case "product-ask":
        return sheets.has(subject) ? text.sheet : text.productAsked
      case "inbox":
        // Of the ones with that name, the one that has something to show
        return sheets.has(subject) ? text.sheet : asked.get(subject) ?? done.get(subject) ?? notices.get(subject)
      default:
        return undefined
    }
  }
  return { items, changes, decisions, requests, requestOf, ofDuty }
}

const placeLines = (facts: BoardFacts, reader: Reader) => {
  const { progress, text } = reader
  const titles = titlesOf(facts, reader)
  const when = whenOf(reader)
  const roleAt = (address: string | undefined) => Schema.is(Address)(address) ? progress.roles[roleOf(address)] : address
  const limits = new Map(facts.records.request.map(({ header, id }) => [id, header.limit_draft != null]))

  return (line: StatusLine): Placed => {
    const { about, account, decision, items, owes, place, sheet, since, state, subject, until, value, waits, waits_for } = line
    const from = since === undefined ? undefined : text.since(when(since))
    const to = until === undefined ? undefined : text.until(when(until))
    const row = (title: string, ...parts: ReadonlyArray<string | undefined>): Row => ({ of: `${about} ${subject}`, title, says: text.sentence(parts) })
    const why = waits === undefined ? undefined : `${place !== undefined && waits === "account" ? text.waitsTurn : text.waits(waits)}${account === undefined ? "" : ` (${text.account(account)})`}`

    switch (about) {
      case "request": {
        const title = titles.requests.get(subject) ?? subject
        const asksLimit = state !== "draft" && limits.get(subject) === true
        return state === "draft" || asksLimit
          ? {
            section: "waits",
            row: {
              ...row(title, asksLimit ? text.otherLimit : text.request(state), from),
              detail: asksLimit ? text.untilOtherLimit : text.untilConfirmed
            }
          }
          : sheet === undefined
          ? { section: "moves", group: "requests", row: row(title, text.request(state), from) }
          : { section: "stopped", row: row(title, text.byProduct, text.bySheet(sheet), from) }
      }
      case "sheet":
        return waits === "owner"
          ? { section: "waits", row: { ...row(text.sheet, text.sheetTurn("owner"), from), detail: text.untilClosed } }
          : { section: "moves", group: "requests", row: row(text.sheet, text.sheetTurn("role"), from) }
      case "change": {
        const role = roleAt(owes)
        return {
          section: "moves",
          group: "changes",
          row: row(titles.changes.get(subject) ?? subject, text.stage(state), from, role === undefined ? undefined : text.owes(role))
        }
      }
      case "queue":
        return { section: "moves", group: "changes", row: row(text.batch, text.batchState(state), from) }
      case "product":
        return { section: "stopped", row: row(titles.changes.get(subject) ?? subject, text.product, why, from) }
      case "check": {
        if (place !== undefined) return { section: "stopped", row: row(text.checksOfNone, text.checksWait, why, from) }
        const names = subject.split(", ").flatMap((name) => titles.changes.get(name) ?? [])
        return {
          section: "moves",
          group: "checks",
          row: row(names.length === 0 ? text.checksOfNone : names.join(", "), text.checks(state.split(" ")[0]!), from)
        }
      }
      case "session": {
        const parts = Schema.is(Address)(subject) ? parseAddress(subject) : undefined
        const change = parts !== undefined && "change" in parts ? titles.changes.get(parts.change) ?? parts.change : undefined
        const its = row([upper(roleAt(subject) ?? subject), change].filter((part) => part !== undefined).join(" · "), text.session(state), why, place === undefined ? undefined : from)
        return place === undefined ? { section: "moves", group: "team", row: its } : { section: "stopped", row: its }
      }
      case "duty": {
        const [kind = "", ...rest] = subject.split(" ")
        const title = titles.ofDuty(kind, rest.join(" "))
        const does = text.duty(kind)
        const says = [
          title === undefined ? undefined : does,
          why,
          owes === undefined ? undefined : text.leftUndone(roleAt(owes)),
          from,
          to
        ]
        return { section: "stopped", row: row(title ?? does, ...says) }
      }
      case "stage":
        return { section: "moves", group: "stage", row: row(text.stageOfProduct(subject), value) }
      case "trigger":
        return {
          section: "moves",
          group: "stage",
          row: row(text.measureOf(subject.slice(subject.indexOf("/") + 1)), text.reached(state), value === undefined ? undefined : text.lastValue(value, when(since!)))
        }
      case "account":
        return { section: "stopped", row: row(upper(text.account(subject)), text.accountState(state), state === "spent" ? to ?? text.noHour : to) }
      case "credential":
        return { section: "stopped", row: subject === "git-host" ? row(text.pushKey, text.pushKeyMissing) : row(text.credential(subject), text.credentialPassed) }
      case "release":
        return state === "failed"
          ? { section: "stopped", row: row(text.releaseTo(value ?? subject), text.release(state), from) }
          : { section: "moves", group: "changes", row: row(text.releaseTo(value ?? subject), text.release(state), from) }
      case "next":
        return { section: "next", row: row(titles.items.get(subject) ?? subject, text.ready, why) }
      case "item": {
        const title = titles.items.get(subject) ?? subject
        const question = decision === undefined ? undefined : titles.decisions.get(decision) ?? decision
        if (question !== undefined && waits === "owner") return { section: "stopped", row: row(title, text.yourAnswer(question), from) }
        if (sheet !== undefined) return { section: state === "blocked" ? "stopped" : "next", row: row(title, text.bySheet(sheet), from) }
        const before = items?.map((id) => titles.items.get(id) ?? id)
        // An item that is open and waits for the owner with no question waits for its request
        if (state !== "blocked" && waits === "owner") {
          const its = titles.requestOf.get(subject) ?? subject
          return { section: "next", row: row(title, text.afterYourYes(titles.requests.get(its) ?? its)) }
        }
        if (state !== "blocked") return { section: "next", row: row(title, before === undefined ? undefined : text.afterOthers(before), from) }
        const isAnswered = facts.records.decision.some(({ header, id }) => id === decision && header.state === "answered")
        const named = question ?? before?.[0]
        const says = question !== undefined && isAnswered
          ? text.toApply(question)
          : named !== undefined
          ? text.waitsFor(text.named(named))
          // The sentence of whoever blocked it
          : waits_for === undefined
          ? undefined
          : text.waitsFor(waits_for.startsWith("product/") ? text.named(text.productAsked) : waits_for)
        return { section: "stopped", row: row(title, says, from) }
      }
    }
  }
}

/** The text of the inbox starts with the title, that the row has already. */
const afterTitle = (text: string): string => text.split("\n\n").slice(1).join("\n\n")
const idOf = ({ mark }: Waiting) => mark.slice(mark.indexOf("/") + 1, mark.lastIndexOf("@"))

const finishedRows = (facts: BoardFacts, reader: Reader): ReadonlyArray<Row> => {
  const { now, text, zone } = reader
  const { changes } = titlesOf(facts, reader)
  const from = new Date(Date.parse(now) - week).toISOString() as Time
  const merged = facts.records.change.flatMap(({ header: { merged, outcome }, id }) =>
    outcome === "merged" && merged != null && merged.at >= from
      ? [{ day: localDay(merged.at as Time, zone), at: merged.at, title: changes.get(id) ?? id, says: text.sentence([text.on(whenOf(reader)(merged.at as Time))]) }]
      : [])
  const milestones = facts.records.notice.flatMap(({ header: { kind }, id, title }) => {
    const day = id.slice(0, 10)
    return kind === "milestone" && day >= localDay(from, zone)
      ? [{ day, at: `${day}T99`, title, says: text.sentence([text.milestone, text.day(day)]) }]
      : []
  })
  return [...merged, ...milestones]
    .sort((a, b) => (a.day === b.day ? (a.at < b.at ? 1 : -1) : a.day < b.day ? 1 : -1))
    .map(({ says, title }) => ({ title, says }))
}

export const sectionsOf = (facts: BoardFacts, reader: Reader) => {
  const { text } = reader
  const when = whenOf(reader)
  const placed = facts.status.map(placeLines(facts, reader))
  const rowsIn = (section: SectionName) => placed.filter((one) => one.section === section).map(({ row }) => row)

  const decisions = facts.inbox.filter((one) => one.class === "decision")
  const asked = decisions.map((one): Row => ({
    title: one.question ?? idOf(one),
    says: text.sentence([text.decision, text.since(when(one.since))]),
    detail: afterTitle(one.text)
  }))
  const more = decisions.reduce((count, one) => count + (one.more ?? 0), 0)

  const kinds = new Map(facts.records.notice.map((one) => [one.id, one]))
  const notices = facts.inbox.filter((one) => one.class === "notice").map((one) => {
    const its = kinds.get(idOf(one))
    return {
      kind: its?.header.kind,
      row: { title: its?.title ?? idOf(one), says: text.sentence([text.since(when(one.since))]), detail: afterTitle(one.text) } satisfies Row
    }
  })

  const stopped = [
    ...(facts.teamDown === undefined ? [] : [{ title: upper(facts.teamDown), says: text.nothingMoves }]),
    ...notices.filter(({ kind }) => kind === "stopped").map(({ row }) => row),
    ...rowsIn("stopped")
  ]

  const groups = (Object.keys(text.groups) as ReadonlyArray<MoveGroup>).map((name): Group => ({
    title: text.groups[name],
    rows: placed.filter(({ group }) => group === name).map(({ row }) => row)
  }))
  const sections: ReadonlyArray<Section> = [
    { name: "waits", groups: [{ rows: [...asked, ...rowsIn("waits")] }] },
    { name: "stopped", groups: [{ rows: stopped }] },
    { name: "moves", groups },
    { name: "finished", groups: [{ rows: finishedRows(facts, reader) }] },
    { name: "next", groups: [{ rows: rowsIn("next") }] },
    // The ones of a milestone are in what is finished
    { name: "notices", groups: [{ rows: notices.filter(({ kind }) => kind !== "stopped" && kind !== "milestone").map(({ row }) => row) }] }
  ]
  return { more, sections }
}
