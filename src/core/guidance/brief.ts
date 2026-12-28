import { Effect } from "effect"
import { parseAddress, roleOf } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import { operatorSlots } from "../operators/slots.ts"
import { productSlots } from "../product/slots.ts"
import { required } from "../capabilities/must.ts"
import { sha256 } from "../schema/hash.ts"
import type { Need } from "../services/capabilities.ts"
import { wordsIn } from "../schema/records/record.ts"
import type { Brief, BriefLine, Guidance } from "../services/guidance.ts"
import { oldCatalogue, readPrompt, replacements } from "./assets.ts"
import { readKnown } from "./known.ts"
import type { Known } from "./known.ts"
import { reviewerSlots, writerSlots } from "./of-change.ts"
import { controllerSlots } from "./of-controller.ts"
import { generalSlots, lineSlots } from "./of-cto.ts"
import { architectSlots, architectureReviewerSlots } from "./of-architecture.ts"
import { infrastructureSlots } from "./of-infrastructure.ts"
import { documenterSlots } from "./of-documenter.ts"
import { portfolioSlots } from "./of-portfolio.ts"
import type { Portfolio } from "./of-portfolio.ts"
import { researcherSlots } from "./of-research.ts"
import { render } from "./template.ts"
import type { Room, Slots } from "./template.ts"
import { mostWords } from "./words.ts"

// The prompt of a role: a file of `guidance/roles/` with its slots filled from the records and the state of now.

/** The registered chat, when it is the one that asks. */
type Asking = Parameters<Guidance["Service"]["brief"]>[2]

const fill = Effect.fnUntraced(function*(known: Known, asking: Asking) {
  const parts = parseAddress(known.address)
  switch (parts.role) {
    case "writer":
      return yield* writerSlots(known, parts.change)
    case "reviewer":
      return yield* reviewerSlots(known, parts.change)
    case "general-cto":
      return yield* generalSlots(known)
    case "line-cto":
      return yield* lineSlots(known, parts.line)
    case "infrastructure-cto":
      return yield* infrastructureSlots(known)
    case "controller":
      return yield* controllerSlots(known, asking)
    case "researcher":
      return yield* researcherSlots(known, parts.research)
    case "architect":
      return yield* architectSlots(known, parts.architecture)
    case "architecture-reviewer":
      return yield* architectureReviewerSlots(known, parts.architecture, parts)
    case "documenter":
      return yield* documenterSlots(known)
    case "operator":
      return yield* operatorSlots(known)
    case "product":
      return yield* productSlots(known, parts.ask)
  }
})

type Whole = Omit<Brief, "system" | "turn" | "missing">
const briefOf = (all: ReadonlyArray<BriefLine>): Whole => {
  const isEmpty = ({ text }: BriefLine) => text.trim() === ""
  const lines = all.slice(all.findIndex((line) => !isEmpty(line)), all.findLastIndex((line) => !isEmpty(line)) + 1)
  const text = lines.map((line) => line.text).join("\n").trim()
  return { text, sha256: sha256(text), words: wordsIn(text), lines }
}

export const filledOf = Effect.fnUntraced(function*(address: Address, has: ReadonlySet<Need>, asking?: Asking) {
  const role = parseAddress(address).role
  const known = yield* readKnown(address, roleOf(address))
  const { slots }: { readonly slots: Slots } = yield* fill(known, asking)
  const template = yield* readPrompt(role)
  // A replacement may leave out {{now}}. The controller still needs the notice.
  if (role === "controller") {
    const changed = yield* replacements
    if (changed.length > 0) template.text = `${template.text.trimEnd()}\n- This project replaces ${changed.join(", ")}.`
    if (yield* oldCatalogue) template.text = `${template.text.trimEnd()}\n- This project's catalogue.yaml is no longer read.`
  }
  const missing = required(role, known.yaml, slots["patch.pictures"] !== undefined).filter(({ need }) => !has.has(need))
  return { template, slots, missing }
})

const factWords = 500

/** Shorten the surrounding facts before cutting the subject of the session. */
const fitted = ({ missing, slots, template }: Effect.Success<ReturnType<typeof filledOf>>): Brief => {
  const build = (room: Room) => render(template, slots, room)
  const whole = ({ lines }: ReturnType<typeof build>): Brief => ({ ...briefOf(lines), ...partsOf({ lines }), missing })
  const full = build({ most: mostWords, last: mostWords })
  if (full.words <= factWords) return whole(full)
  const least = 8
  const around = build({ most: least, last: mostWords })
  const cutLast = around.words > factWords
  let best = cutLast ? undefined : around
  let low = cutLast ? 1 : least + 1
  let high = mostWords - 1
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const next = build(cutLast ? { most: Math.min(least, middle), last: middle } : { most: middle, last: mostWords })
    if (next.words <= factWords) {
      best = next
      low = middle + 1
    } else high = middle - 1
  }
  return whole(best ?? render(template, slots, { most: 1, last: 1 }, factWords))
}

export const buildBrief = (address: Address, has: ReadonlySet<Need>, asking?: Asking) =>
  Effect.map(filledOf(address, has, asking), fitted)

/** A chat with several projects brings the facts of each with it. */
export const portfolioBrief = Effect.fnUntraced(function*(its: Portfolio) {
  return fitted({ template: yield* readPrompt("portfolio-controller"), ...yield* portfolioSlots(its), missing: [] })
})

const moving = /^\*\*(Since your last turn|Now)\*\*$/
/** The source of a line that is only of the prompt. A text of the project may have the same label. */
const ofThePrompt = /^guidance\/roles\/[a-z-]+\.md:\d+$/
/** Where what moves each turn starts. It is the last part of every prompt that has it. */
const isMoving = ({ source, text }: BriefLine): boolean => ofThePrompt.test(source) && moving.test(text)

/**
 * What goes in the system part, and is the same byte by byte while the conversation lasts, and what goes in the message
 * of the turn.
 */
export const partsOf = ({ lines }: Pick<Brief, "lines">): { readonly system: string; readonly turn: string } => {
  const at = lines.findIndex(isMoving)
  const text = (some: ReadonlyArray<BriefLine>) => some.map((line) => line.text).join("\n").trim()
  return at === -1 ? { system: text(lines), turn: "" } : { system: text(lines.slice(0, at)), turn: text(lines.slice(at)) }
}
