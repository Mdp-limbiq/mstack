import { Schema } from "effect"
import { ChangeName, DatedId, Line, Slug } from "./ids.ts"
import type { Role } from "./ids.ts"

/** The database also holds old readings in judge mode. New reader addresses end with their pending id. */
export const ReadingMode = Schema.Literals(["fresh", "point", "whole", "judge"])
export type ReadingMode = typeof ReadingMode.Type

/** One of the readers of an architecture. `point`: the critical point that it attacks. */
export type Reader =
  | { readonly mode: "fresh" | "whole" | "judge"; readonly point: null }
  | { readonly mode: "point"; readonly point: Slug }

export type AddressParts =
  | { readonly role: "controller" }
  | { readonly role: "general-cto" }
  | { readonly role: "line-cto"; readonly line: Line }
  | { readonly role: "writer"; readonly change: ChangeName }
  | { readonly role: "reviewer"; readonly change: ChangeName }
  | ({ readonly role: "architecture-reviewer"; readonly architecture: DatedId; readonly reading?: DatedId } & Reader)
  | { readonly role: "researcher"; readonly research: DatedId }
  | { readonly role: "architect"; readonly architecture: DatedId }
  | { readonly role: "documenter" }
  | { readonly role: "operator"; readonly area: Slug }
  | { readonly role: "product"; readonly ask: DatedId }
  | { readonly role: "infrastructure-cto" }

const isSlug = Schema.is(Slug)
const isDated = Schema.is(DatedId)

/** The fourth part of a legacy address. */
const readerNamed = (name: string | undefined): Reader | undefined => {
  if (name === undefined) return { mode: "fresh", point: null }
  if (name === "whole" || name === "judge") return { mode: name, point: null }
  return isSlug(name) ? { mode: "point", point: name } : undefined
}

const partsOf = (text: string): AddressParts | undefined => {
  const [head, name, last, reads, ...more] = text.split("/")
  if (more.length > 0) {
    const [reading] = more
    if (head !== "reviewer" || name !== "architecture" || more.length !== 1 || !isDated(last) || !isDated(reading)) return undefined
    const role = "architecture-reviewer" as const
    if (reads === "fresh" || reads === "whole") return { role, architecture: last, mode: reads, point: null, reading }
    const point = reads?.startsWith("point-") ? reads.slice(6) : undefined
    return isSlug(point) ? { role, architecture: last, mode: "point", point, reading } : undefined
  }
  if (last !== undefined) {
    const reader = readerNamed(reads)
    return head === "reviewer" && name === "architecture" && isDated(last) && reader !== undefined
      ? { role: "architecture-reviewer", architecture: last, ...reader }
      : undefined
  }
  if (name === undefined) {
    return head === "controller" || head === "general-cto" || head === "documenter" || head === "infrastructure-cto" ? { role: head } : undefined
  }
  switch (head) {
    case "line-cto":
      return isSlug(name) ? { role: head, line: Line.make(name) } : undefined
    case "writer":
    case "reviewer":
      return isSlug(name) ? { role: head, change: ChangeName.make(name) } : undefined
    case "operator":
      return isSlug(name) ? { role: head, area: name } : undefined
    case "researcher":
      return isDated(name) ? { role: head, research: name } : undefined
    case "architect":
      return isDated(name) ? { role: head, architecture: name } : undefined
    case "product":
      return isDated(name) ? { role: head, ask: name } : undefined
    default:
      return undefined
  }
}

export const Address = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((text: string) => partsOf(text) !== undefined, {
      expected: "an address, such as general-cto, line-cto/web or writer/invoice-dates"
    })
  ),
  Schema.brand("Address")
)
export type Address = typeof Address.Type

export const parseAddress = (address: Address): AddressParts => {
  const parts = partsOf(address)
  if (parts === undefined) throw new Error(`not an address: ${address}`)
  return parts
}

export const printAddress = (parts: AddressParts): Address => {
  switch (parts.role) {
    case "controller":
    case "general-cto":
    case "documenter":
    case "infrastructure-cto":
      return Address.make(parts.role)
    case "line-cto":
      return Address.make(`line-cto/${parts.line}`)
    case "writer":
    case "reviewer":
      return Address.make(`${parts.role}/${parts.change}`)
    case "architecture-reviewer":
      if (parts.reading !== undefined) {
        const what = parts.mode === "point" ? `point-${parts.point}` : parts.mode
        return Address.make(`reviewer/architecture/${parts.architecture}/${what}/${parts.reading}`)
      }
      return Address.make(`reviewer/architecture/${parts.architecture}${parts.mode === "fresh" ? "" : `/${parts.point ?? parts.mode}`}`)
    case "researcher":
      return Address.make(`researcher/${parts.research}`)
    case "architect":
      return Address.make(`architect/${parts.architecture}`)
    case "operator":
      return Address.make(`operator/${parts.area}`)
    case "product":
      return Address.make(`product/${parts.ask}`)
  }
}

/** The role of who answers at an address. */
export const roleOf = (address: Address): Role => {
  const { role } = parseAddress(address)
  return role === "architecture-reviewer" ? "reviewer" : role
}

/** The instruction files distinguish the two reviewers and the two controllers. */
export type MethodRole = Role | "architecture-reviewer" | "portfolio-controller"

/** Who sends a message or owes a duty: a role, or the supervisor, that has no address. */
export const Sender = Schema.Union([Address, Schema.Literal("supervisor")])
export type Sender = typeof Sender.Type

/** Who did something: an address, or the name of a program or of the owner. */
export const Actor = Schema.Union([Address, Slug])
export type Actor = typeof Actor.Type
