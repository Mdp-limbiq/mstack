import { Effect } from "effect"
import { readingFor } from "./architectures/reading.ts"
import { isAskOver } from "./product/now.ts"
import { Address, parseAddress, printAddress, roleOf } from "./schema/address.ts"
import type { AddressParts } from "./schema/address.ts"
import type { Refused, Unavailable } from "./schema/errors.ts"
import type { ChangeName } from "./schema/ids.ts"
import type { Pending } from "./schema/records/pending.ts"
import { ctoOfChange, infrastructureLine } from "./schema/records/project.ts"
import type { ChangeRow } from "./schema/tables/index.ts"
import { Records } from "./services/records.ts"
import type { RecordsError } from "./services/records.ts"
import { Store } from "./services/store.ts"

// Who is at an address now, and who it deals with.

export interface Somebody {
  /** What it is about: the subject of a message for it. */
  readonly subject: string
  readonly change: ChangeName | undefined
  /** Who it answers to: its CTO, or who asked. */
  readonly above: ReadonlyArray<Address>
  readonly beside?: Address
}

/** The address, and why nobody is there. */
export interface Nobody {
  readonly nobody: string
}
export type Found = Somebody | Nobody
export const isNobody = (found: Found): found is Nobody => "nobody" in found

const controller = Address.make("controller")
const generalCto = Address.make("general-cto")

export const isOpen = ({ state }: ChangeRow) => state === "opening" || state === "open"

const theProject = Effect.gen(function*() {
  return (yield* (yield* Records).get("project")).value.header
})

const ctoOf = (change: ChangeRow) => Effect.map(theProject, (project) => ctoOfChange(project, change))

const ofChange = Effect.fnUntraced(function*(role: "writer" | "reviewer", name: ChangeName) {
  const store = yield* Store
  const row = yield* store.row("change", { name })
  if (row === undefined) return { nobody: `there is no change \`${name}\`` }
  if (!isOpen(row)) return { nobody: `the change \`${name}\` is ${row.state}` }
  const cto = yield* ctoOf(row)
  if (role === "reviewer") return { subject: name, change: name, above: [cto], beside: row.writer }
  if (row.writer !== `writer/${name}`) return { nobody: `${row.writer} writes the change \`${name}\` itself` }
  return { subject: name, change: name, above: [cto] }
})

export const findAddress = (address: Address): Effect.Effect<Found, RecordsError | Refused | Unavailable, Records | Store> =>
  Effect.gen(function*() {
    const parts = parseAddress(address)
    const records = yield* Records
    switch (parts.role) {
      case "controller":
        return { subject: "project", change: undefined, above: [] }
      case "general-cto":
        return { subject: "project", change: undefined, above: [controller] }
      case "documenter":
        return { subject: "project", change: undefined, above: [generalCto] }
      case "infrastructure-cto":
        return { subject: infrastructureLine, change: undefined, above: [generalCto] }
      case "line-cto": {
        const project = yield* theProject
        if (parts.line === infrastructureLine) return { nobody: "the CTO of that line is infrastructure-cto" }
        if (!project.lines.includes(parts.line)) return { nobody: `the project has no line \`${parts.line}\`` }
        return { subject: parts.line, change: undefined, above: [generalCto] }
      }
      case "writer":
      case "reviewer":
        return yield* ofChange(parts.role, parts.change)
      case "architect":
      case "architecture-reviewer": {
        const record = yield* records.find("architecture", parts.architecture)
        const header = record?.value.header
        if (header === undefined) return { nobody: `there is no architecture \`${parts.architecture}\`` }
        if (header.state !== "drafting" && header.state !== "proposed") return { nobody: `the architecture \`${parts.architecture}\` is ${header.state}` }
        if (parts.role === "architecture-reviewer" && (yield* readingFor(address)) === undefined) return { nobody: `No reading waits for ${address}` }
        const here = { subject: parts.architecture, change: undefined, above: [header.asked_by] }
        if (parts.role === "architect" || parts.mode === "judge") return here
        return { ...here, beside: printAddress({ role: "architect", architecture: parts.architecture }) }
      }
      case "researcher": {
        const header = (yield* records.find("research", parts.research))?.value.header
        if (header === undefined) return { nobody: `there is no question \`${parts.research}\`` }
        if (header.state !== "asked") return { nobody: `the question \`${parts.research}\` is ${header.state}` }
        return { subject: parts.research, change: undefined, above: [header.asked_by] }
      }
      case "product": {
        const ask = yield* records.find("product-ask", parts.ask)
        if (ask === undefined) return { nobody: `nothing was asked of the product role as \`${parts.ask}\`` }
        if (isAskOver(ask)) return { nobody: `\`${parts.ask}\` is ${ask.value.header.state}` }
        return { subject: parts.ask, change: undefined, above: [ask.value.header.asked_by] }
      }
      case "operator": {
        const runbooks = (yield* records.list("runbook")).filter(({ value }) => value.header.area === parts.area)
        if (runbooks.length === 0) return { nobody: `no runbook is of the area \`${parts.area}\`` }
        return { subject: parts.area, change: undefined, above: [...runbooks.map(({ value }) => value.header.cto), generalCto] }
      }
    }
  })

/** Whether `one` is over `address`: directly, or over who is over it. */
export const isOver = Effect.fnUntraced(function*(one: Address, address: Address) {
  const seen = new Set<Address>([address])
  for (const each of seen) {
    const found = yield* findAddress(each)
    // Who asked may have left. What it asked is then of the general CTO
    const above = isNobody(found) ? [generalCto] : found.above
    if (above.includes(one)) return true
    for (const next of above) seen.add(next)
  }
  return false
})

const builders = new Set<AddressParts["role"]>(["general-cto", "line-cto", "infrastructure-cto", "writer", "architect", "documenter"])

/** Readers work independently. The judge must not hear the architect's reasoning. */
const independent = (reader: AddressParts, other: AddressParts) =>
  reader.role === "architecture-reviewer" && (other.role === "architecture-reviewer" || (reader.mode === "judge" && other.role === "architect"))

/** Direct ties work both ways. A role may also write to anyone who answers to it indirectly. */
export const dealsWith = Effect.fnUntraced(function*(from: Address, to: Address) {
  if (from === to) return false
  if (from === controller || to === controller) return from === generalCto || to === generalCto
  const sender = parseAddress(from)
  const receiver = parseAddress(to)
  if (independent(sender, receiver) || independent(receiver, sender)) return false
  if (builders.has(sender.role) && builders.has(receiver.role)) {
    return !isNobody(yield* findAddress(from)) && !isNobody(yield* findAddress(to))
  }
  for (const [one, other] of [[from, to], [to, from]] as const) {
    const found = yield* findAddress(one)
    if (!isNobody(found) && (found.above.includes(other) || found.beside === other)) return true
  }
  return yield* isOver(from, to)
})

/** Nobody can be given anything there. With a record that cannot be read nobody can either. */
export const isGone = (address: Address) => findAddress(address).pipe(Effect.map(isNobody), Effect.catchTag("Refused", () => Effect.succeed(true)))

/** Who asked may have left: its line, or what it was for, is over. What it asked is then of the general CTO. */
const askerOf = Effect.fnUntraced(function*(kind: "research" | "architecture" | "product-ask", id: string) {
  const asker = (yield* (yield* Records).find(kind, id))?.value.header.asked_by
  return asker === undefined || (yield* isGone(asker)) ? generalCto : asker
})

/** The role above. Undefined above the owner's chat. */
export const above = Effect.fnUntraced(function*(who: Address) {
  const parts = parseAddress(who)
  switch (parts.role) {
    case "controller":
      return undefined
    case "general-cto":
      return controller
    case "writer":
    case "reviewer": {
      const change = yield* (yield* Store).row("change", { name: parts.change })
      return change === undefined ? generalCto : yield* ctoOf(change)
    }
    case "researcher":
      return yield* askerOf("research", parts.research)
    case "architect":
    case "architecture-reviewer":
      return yield* askerOf("architecture", parts.architecture)
    case "product":
      return yield* askerOf("product-ask", parts.ask)
    case "operator": {
      const found = yield* findAddress(who)
      return isNobody(found) ? generalCto : found.above[0] ?? generalCto
    }
    default:
      return generalCto
  }
})

/** A closed pending goes back once, even when the address it came from has also ended. */
export const endedTo = Effect.fnUntraced(function*({ given_by, holder, runbook_cto, ended_to }: Pending) {
  if (ended_to !== undefined && ended_to !== controller && !(yield* isGone(ended_to))) return ended_to
  const other = given_by !== "supervisor" && given_by !== holder
  if (other && given_by !== controller && !(yield* isGone(given_by))) return given_by
  const to = other ? yield* above(given_by) : runbook_cto ?? (yield* above(holder))
  return to === undefined || to === controller || to === holder || (yield* isGone(to)) ? generalCto : to
})

/** The giver, or the first CTO above the holder when there is nobody to report back to. */
export const reportsTo = Effect.fnUntraced(function*({ given_by, holder }: Pending) {
  if (given_by !== "supervisor" && given_by !== holder) return given_by
  const seen = new Set([holder])
  for (const address of seen) {
    if (address === "controller" || address === "general-cto") return undefined
    const found = yield* findAddress(address)
    if (isNobody(found)) break
    for (const next of found.above) {
      const role = roleOf(next)
      if (role === "general-cto" || role === "line-cto" || role === "infrastructure-cto") return next
      seen.add(next)
    }
  }
  return generalCto
})
