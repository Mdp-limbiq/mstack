import { Result } from "effect"
import { printMessageBody, refuseMessageText } from "../../schema/message-text.ts"
import type { MessageKind } from "../../schema/messages.ts"
import type { NewMessageOf } from "../../services/store.ts"

// These messages are written inside the transaction of a check, of a verdict or of an `open`. One that the board refuses
// would undo it, and the next try too, so the long ones are made shorter here. Each says where all of it is.

/** Whoever reads needs these whole. */
const whole = new Set(["commit", "log", "id", "row", "files", "change"])
interface Cut {
  /** Characters of one text. */
  readonly text: number
  /** Things of one list. */
  readonly list: number
  /** Where all of it is. */
  readonly all: string
}

/** The end of a run says what failed, and the start of a sentence says what it is about. */
const shortText = (text: string, key: string, { all, text: most }: Cut, inList: boolean): string => {
  if (whole.has(key) || text.length <= most) return text
  return key === "tail" ? `…${text.slice(-most)}` : `${text.slice(0, most)}…${inList ? "" : ` (cut here: ${all})`}`
}

type Item = Readonly<Record<string, unknown>>

/** What goes at the end of a list that is not all there. */
const lastOf = (key: string, left: ReadonlyArray<unknown>, all: string): ReadonlyArray<unknown> => {
  const says = `${left.length === 0 ? "Some of these texts are cut" : `${left.length} more are not here`}. All of it: ${all}`
  switch (key) {
    case "files":
      return left.length === 0 ? [] : [`… and ${left.length} more: ${all}`]
    case "answers":
      return [{ row: "the-rest", ran: says }]
    case "findings":
      return [{ id: "the-rest", text: says }]
    case "overlaps":
      return left.length === 0 ? [] : [{ change: (left[0] as Item)["change"], files: [`the first of ${left.length} more changes that do not fit here: ${all}`] }]
    default:
      return []
  }
}

const shortList = (list: ReadonlyArray<unknown>, key: string, cut: Cut): ReadonlyArray<unknown> => {
  const kept = list.slice(0, cut.list).map((one) => shorter(one, cut, key, true))
  const isWhole = kept.length === list.length && JSON.stringify(kept) === JSON.stringify(list)
  return isWhole ? kept : [...kept, ...lastOf(key, list.slice(cut.list), cut.all)]
}

const shorter = (value: unknown, cut: Cut, key = "", inList = false): unknown => {
  if (typeof value === "string") return shortText(value, key, cut, inList)
  if (Array.isArray(value)) return shortList(value, key, cut)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, shorter(one, cut, name, inList)]))
}

const texts = [3000, 1500, 800, 400, 200]
const lists = [200, 150, 100, 75, 50, 40, 30, 20, 15, 10, 7, 5, 3, 2, 1, 0]

export const isTooLong = <K extends MessageKind>({ body, kind }: Pick<NewMessageOf<K>, "body" | "kind">): boolean =>
  Result.match(printMessageBody(kind, body), {
    onFailure: () => true,
    onSuccess: (text) => refuseMessageText(text)?.rule === "message-too-long"
  })

export interface FitOptions {
  /** Where all of what is cut is, for whoever reads it. */
  readonly all: string
  /** Its texts are never cut: who writes them was told how long they can be. */
  readonly onlyLists?: boolean
}

/** The message as it is, or with as much of it as the board takes. */
export const fit = <K extends MessageKind>(message: NewMessageOf<K>, { all, onlyLists = false }: FitOptions): NewMessageOf<K> => {
  if (!isTooLong(message)) return message
  const cuts: ReadonlyArray<Cut> = [
    ...(onlyLists ? [] : texts.map((text) => ({ text, list: Infinity, all }))),
    ...lists.map((list) => ({ text: onlyLists ? Infinity : texts.at(-1)!, list, all }))
  ]
  const at = (cut: Cut) => ({ ...message, body: shorter(message.body, cut) as typeof message.body })
  return at(cuts.find((cut) => !isTooLong(at(cut))) ?? cuts.at(-1)!)
}
