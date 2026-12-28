import type { ItemId } from "../../schema/ids.ts"
import type { BacklogItem } from "../../schema/records/backlog.ts"

/** Why an item cannot start now. */
export type Hold =
  | { readonly by: "state" }
  /** The owner has a question that says that it stops this item. */
  | { readonly by: "question"; readonly id: string }
  /** It is not of the active one: its order is the owner's. */
  | { readonly by: "milestone" }
  | { readonly by: "items"; readonly items: ReadonlyArray<ItemId> }
  /** Nobody confirmed it, or it was taken back. */
  | { readonly by: "request"; readonly id: string | null }

/** What the records say, now or at another moment. */
export interface Around {
  readonly active: string | undefined
  readonly stateOf: (item: string) => string | undefined
  readonly requestState: (request: string) => string | undefined
  /** The questions that wait for the owner. */
  readonly questions: ReadonlyArray<{ readonly id: string; readonly blocks: ReadonlyArray<string> }>
}

/** The requests that somebody may work on. What has none repairs or keeps up what was merged. */
const goingOn: ReadonlySet<string | undefined> = new Set(["confirmed", "taken", "done", "accepted"])
const withNone: ReadonlySet<string | null> = new Set(["upkeep", "not recorded"])

/**
 * The one rule of which item is ready: the supervisor opens by it, `mstack status` says it and the figures count it.
 * Undefined: it can start, unless it has a change already, that the store knows.
 */
export const holdOf = ({ after, id, milestone, request, state }: BacklogItem, around: Around): Hold | undefined => {
  if (state !== "open") return { by: "state" }
  const question = around.questions.find(({ blocks }) => blocks.includes(id))
  if (question !== undefined) return { by: "question", id: question.id }
  if (around.active === undefined || milestone !== around.active) return { by: "milestone" }
  const items = after.filter((one) => around.stateOf(one) !== "done")
  if (items.length > 0) return { by: "items", items }
  if (!withNone.has(request) && (request === null || !goingOn.has(around.requestState(request)))) return { by: "request", id: request }
  return undefined
}
