import { Effect, Schema } from "effect"
import { Address, parseAddress, printAddress } from "../schema/address.ts"
import { infrastructureCto, isOfInfrastructure } from "../infrastructure/route.ts"
import { titleOf } from "../schema/body.ts"
import { Refused } from "../schema/errors.ts"
import { ChangeName, ItemId } from "../schema/ids.ts"
import type { Line } from "../schema/ids.ts"
import { activeMilestone } from "../schema/records/milestones.ts"
import { ctoOfLine, infrastructureLine, productLines } from "../schema/records/project.ts"
import { sheetSlot } from "../product/user.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import { fact, written } from "./known.ts"
import type { Known } from "./known.ts"
import { nowOf } from "./now.ts"
import { sinceOf } from "./since.ts"
import type { Slots } from "./template.ts"
import { code, cut, inline, listed } from "./words.ts"

// The slots of the general CTO and of the CTO of a line.

const languages = new Intl.DisplayNames(["en"], { type: "language" })

const isAddress = Schema.is(Address)
const isChange = Schema.is(ChangeName)
const isItem = Schema.is(ItemId)

/**
 * The CTO of the line that a flag names, by a change, an item or a line. Of an address, the CTO that is over who is there,
 * because who is stuck does not settle its own: `ctoAbove` of the supervisor tells the same one. Any other is of the
 * general CTO.
 */
export const ctoOfFlag = Effect.fnUntraced(function*(subject: string) {
  const records = yield* Records
  const project = (yield* records.get("project")).value.header
  const general = printAddress({ role: "general-cto" })
  const ofChange = Effect.fnUntraced(function*(name: string) {
    const change = isChange(name) ? (yield* records.find("change", name))?.value.header : undefined
    if (change === undefined) return undefined
    return yield* (yield* Stages).ctoOf({ line: change.line, writer: change.writer ?? printAddress({ role: "writer", change: change.name }) })
  })
  /** What an architect asked is of the general CTO, that is over it as over any other. */
  const ofAsker = (asked_by: Address | undefined) => asked_by !== undefined && ["line-cto", "infrastructure-cto"].includes(parseAddress(asked_by).role) ? asked_by : general
  if (isAddress(subject)) {
    const parts = parseAddress(subject)
    switch (parts.role) {
      case "writer":
      case "reviewer":
        return (yield* ofChange(parts.change)) ?? general
      case "researcher":
        return ofAsker((yield* records.find("research", parts.research))?.value.header.asked_by)
      case "architect":
      case "architecture-reviewer":
        return ofAsker((yield* records.find("architecture", parts.architecture))?.value.header.asked_by)
      case "product":
        return ofAsker((yield* records.find("product-ask", parts.ask))?.value.header.asked_by)
      default:
        return general
    }
  }
  const cto = yield* ofChange(subject)
  if (cto !== undefined) return cto
  const line = project.lines.find((one) => one === subject) ?? (isItem(subject) ? (yield* records.find("backlog", subject))?.value.header.line : undefined)
  if (line !== undefined) return ctoOfLine(project, line)
  return isOfInfrastructure(subject) ? infrastructureCto : general
})

export const generalSlots = Effect.fnUntraced(function*(known: Known) {
  const records = yield* Records
  const { project, projectPath } = known
  const items = yield* records.list("backlog")
  const milestones = yield* records.find("milestones")
  const planned = (most: number) => (milestones?.value.header.milestones ?? []).map(({ id, state, title }) => {
    const its = items.filter(({ value }) => value.header.milestone === id && value.header.state !== "dropped")
    const done = its.filter(({ value }) => value.header.state === "done").length
    return `${cut(title, Math.min(most, 20))} (${state === "done" ? "done" : `open, ${done} of ${its.length} items done`})`
  })
  const asked = (yield* records.list("decision")).filter(({ value }) => value.header.state === "asked")
  const decisions = (most: number) => asked.map(({ id, value }) => {
    const { blocks } = value.header
    return `${code(`decision/${id}`)}, ${cut(titleOf(value) ?? id, Math.min(most, 25))}${blocks.length === 0 ? " It blocks no item" : ` It blocks ${inline(blocks)}`}`
  })

  const slots: Slots = {
    "project.name": known.slots["project.name"],
    "project.goal": known.slots["project.goal"],
    "project.reality_test": known.slots["project.reality_test"],
    "project.level": known.slots["project.level"],
    "project.environments": known.slots["project.environments"],
    "level.means": known.slots["level.means"],
    "project.instructions": yield* known.instructions,
    "owner.language": fact(languages.of(project.owner_language) ?? project.owner_language, projectPath),
    lines: fact(inline(productLines(project)), projectPath),
    "product.sheet": yield* sheetSlot(known),
    milestones: (milestones?.value.header.milestones ?? []).length === 0 ? undefined : fact((most) => `${listed(planned(most)).join("; ")}.`, "milestones.yaml"),
    "decisions.open": fact((most) => asked.length === 0 ? "none." : `${listed(decisions(most)).join("; ")}.`, "decisions/"),
    since: yield* sinceOf(known),
    now: yield* nowOf(known)
  }
  return { slots }
})

export const lineSlots = Effect.fnUntraced(function*(known: Known, line: Line) {
  const { project, projectPath } = known
  const nobody = (says: string, satisfy: string) => new Refused({ rule: "no-such-address", says, satisfy })
  if (line === infrastructureLine) return yield* nobody(`the line \`${line}\` is not of a line CTO`, "It is of `infrastructure-cto`")
  if (!project.lines.includes(line)) return yield* nobody(`the project has no line \`${line}\``, `Its lines are ${inline(productLines(project).map(code))}`)
  const records = yield* Records
  const headers = <H>(all: ReadonlyArray<{ readonly value: { readonly header: H } }>) => all.map(({ value: { header } }) => header)
  const active = activeMilestone((yield* records.find("milestones"))?.value.header, headers(yield* records.list("backlog")), headers(yield* records.list("product-ask")))

  const slots: Slots = {
    "project.name": known.slots["project.name"],
    "project.goal": known.slots["project.goal"],
    "project.level": known.slots["project.level"],
    "level.means": known.slots["level.means"],
    "project.instructions": yield* known.instructions,
    line: fact(line, projectPath),
    "milestone.title": active === undefined ? undefined : written(active.title, "milestones.yaml", { at: known.recordAt("milestones.yaml"), most: 40 }),
    since: yield* sinceOf(known),
    now: yield* nowOf(known)
  }
  return { slots }
})
