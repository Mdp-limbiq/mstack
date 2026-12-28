import { DateTime, Effect } from "effect"
import { Place } from "../program/place.ts"
import type { ChatTool } from "../program/caller.ts"
import { fact } from "./known.ts"
import { nothingWaits, styleOf, waitNow, waitSays, waitSteps } from "./of-controller.ts"
import type { Slots } from "./template.ts"
import { bullets, code, entriesFor, inline } from "./words.ts"

// The slots of the owner's chat when it is of several projects. Each project is asked for the prompt of its own controller,
// where it is, and what moves in it is taken from there: so a project of a server says the same as one of this computer.

export interface ItsPart {
  readonly since: ReadonlyArray<string>
  readonly now: ReadonlyArray<string>
}

export interface PortfolioProject {
  readonly name: string
  /** It has a controller of its own, and this chat only reads it. */
  readonly isOnlyRead: boolean
  /** Or why it could not be read. */
  readonly part: ItsPart | { readonly unread: string }
}

export interface Portfolio {
  readonly folder: string
  readonly tool: ChatTool | undefined
  readonly projects: ReadonlyArray<PortfolioProject>
}

const labels = { since: "**Since your last turn**", now: "**Now**" }

/** Each entry in one line, also when it was written in several. */
const entriesIn = (text: string): ReadonlyArray<string> =>
  text.split(/\n(?=- )/).map((one) => one.replace(/^\s*- /, "").split("\n").map((line) => line.trim()).filter((line) => line !== "").join(" ")).filter((one) => one !== "")

/** What moves in the prompt of the controller of one project. A text of the project may have the same labels, before them. */
export const partOf = (text: string): ItsPart => {
  const at = text.lastIndexOf(`\n${labels.now}\n`)
  const from = text.lastIndexOf(`\n${labels.since}\n`)
  const ofTheChat: ReadonlyArray<string> = Object.values(waitSays)
  return {
    since: from === -1 || from > at ? [] : entriesIn(text.slice(from + labels.since.length + 2, at)),
    now: at === -1 ? [] : entriesIn(text.slice(at + labels.now.length + 2)).filter((one) => !ofTheChat.includes(one))
  }
}

/** How many lines each project has, of what changed. What waits now is never cut. */
const ofEach = (most: number): number => (most >= 45 ? Infinity : most >= 15 ? entriesFor(most) : 1)

export const portfolioSlots = Effect.fnUntraced(function*({ folder, projects, tool }: Portfolio) {
  const waits = yield* waitNow(yield* (yield* Place).controller, DateTime.formatIso(yield* DateTime.now))
  const since = (most: number) =>
    projects.flatMap(({ name, part }) =>
      "unread" in part ? [] : part.since.slice(0, ofEach(most)).map((one) => `${name}: ${one}`))
  const now = projects.flatMap(({ name, part }) => {
    if ("unread" in part) return [`${name}: it could not be read, because ${part.unread.trim().replace(/\.$/, "")}.`]
    return (part.now.length === 0 ? [nothingWaits] : part.now).map((one) => `${name}: ${one}`)
  })
  const slots: Slots = {
    projects: fact(inline(projects.map(({ isOnlyRead, name }) => isOnlyRead ? `${code(name)}, that has its own controller and you only read` : code(name)), Infinity), "controller.yaml"),
    "wait.step": tool === undefined ? undefined : fact(waitSteps[tool], "the tool of the chat"),
    "owner.style": yield* styleOf(folder),
    since: since(Infinity).length === 0 ? undefined : fact((most) => bullets(since(most), Infinity), "the events of each project since its last turn"),
    now: fact(bullets([...now, ...waits], Infinity), "the records and the state of each project")
  }
  return { slots }
})
