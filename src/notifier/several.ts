import { Effect, Schema, Stream } from "effect"
import { closedElsewhere, closesIn, ofProject } from "../core/owner/index.ts"
import type { Caller } from "../core/program/caller.ts"
import { inbox, InboxItem } from "../core/program/contracts/inbox.ts"
import { progress } from "../core/program/contracts/progress.ts"
import type { Project } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { Ask } from "./ask.ts"
import { refusedItems } from "./refused.ts"
import { textsOf } from "./texts.ts"

// The projects of one chat as one inbox. Each one is asked where it is, and one that does not answer hides no other one.

type Item = typeof InboxItem.Type
const isItem = Schema.is(InboxItem)

export interface Unread {
  readonly project: string
  readonly says: string
}

/** Less than what a hook has, so that a server that is off does not leave the chat without the others. */
const limit = "8 seconds"

/** The name of the project goes before it already. */
const saysOf = (error: { readonly message: string }, { name }: Project) =>
  error instanceof Unavailable && error.needs === name ? error.says : error.message

export const each = Effect.fnUntraced(function*<A, E extends { readonly message: string }, R>(
  projects: ReadonlyArray<Project>,
  read: (project: Project) => Effect.Effect<ReadonlyArray<A>, E, R>,
  hurries: boolean
) {
  const inTime = (work: Effect.Effect<ReadonlyArray<A>, E, R>, { name }: Project) =>
    projects.length === 1 && !hurries ? work : Effect.timeoutOrElse(work, {
      duration: limit,
      orElse: () => Effect.fail(new Unavailable({ needs: name, says: `it did not answer in ${limit}` }))
    })
  const all = yield* Effect.forEach(projects, (project) =>
    inTime(read(project), project).pipe(
      Effect.map((its) => ({ its, unread: [] as ReadonlyArray<Unread> })),
      Effect.catch((error) => Effect.succeed({ its: [] as ReadonlyArray<A>, unread: [{ project: project.name, says: saysOf(error, project) }] }))
    ), { concurrency: "unbounded" })
  return { read: all.flatMap(({ its }) => its), unread: all.flatMap(({ unread }) => unread) }
})

/** Inbox order for a single project and for a portfolio. */
const order: ReadonlyArray<Item["class"]> = ["decision", "product", "team", "request-done", "notice", "request-draft"]

/** One decision at a time, the oldest one. The rest are only counted. What this chat only reads takes the place of nothing. */
const together = (items: ReadonlyArray<Item>, closes: (item: Item) => boolean): ReadonlyArray<Item> => {
  const itsFirst = (a: Item, b: Item) => Number(closes(b)) - Number(closes(a))
  const [first, ...others] = items.filter((one) => one.class === "decision")
    .sort((a, b) => itsFirst(a, b) || (a.since < b.since ? -1 : 1))
  const more = [first, ...others].reduce((count, one) => count + (one?.more ?? 0), others.length)
  const rest = items.filter((one) => one.class !== "decision")
  return [
    ...(first === undefined ? [] : [{ ...first, more }]),
    ...rest.sort((a, b) => order.indexOf(a.class) - order.indexOf(b.class) || itsFirst(a, b))
  ]
}

interface How {
  readonly caller: Caller
  /** A hook: it has a limit, and only prints what its chat can close. */
  readonly isHook?: boolean
}

/** What waits in these projects. With several, each thing says of which one it is, and so does what closes it. */
export const waitingIn = Effect.fnUntraced(function*(all: ReadonlyArray<Project>, { caller, isHook = false }: How) {
  const { ask } = yield* Ask
  const isOne = all.length === 1
  const closes = yield* closesIn(caller)
  const projects = isHook ? all.filter(closes) : all
  const of = (item: Item) => projects.find(({ name }) => name === item.project)!
  const refused = (yield* Effect.forEach(projects, refusedItems)).flat()
  const { read, unread } = yield* each(projects, (project) =>
    // Not as the chat: whoever prints them says which ones it printed
    Stream.runCollect(ask(inbox, "only", {}, { caller: { _tag: "Service" }, project })).pipe(
      Effect.map((all) => all.filter(isItem).map((item) => ({ ...item, project: project.name })))
    ), isHook)
  const names = isOne ? undefined : yield* textsOf("inbox", projects[0])
  const items = together([...read, ...refused], (item) => closes(of(item))).map((item): Item => ({
    ...item,
    text: names === undefined ? item.text : names.ofProject(item.project, item.text),
    next: !closes(of(item)) ? closedElsewhere(of(item)) : names === undefined ? item.next : `${item.next} --project ${item.project}`
  }))
  return { items, unread }
})

/** The line of progress of each one. */
export const linesIn = Effect.fnUntraced(function*(projects: ReadonlyArray<Project>, { caller, isHook = false }: How) {
  const { ask } = yield* Ask
  const { read, unread } = yield* each(projects, (project) =>
    Effect.map(Stream.runCollect(ask(progress, "only", {}, { caller, project })), (all) =>
      all.filter(({ line }) => line.trim() !== "").map(({ line, team_down }) => ({
        project: project.name,
        ...(team_down === undefined ? {} : { team_down }),
        line: projects.length === 1 ? line : ofProject(project.name, line)
      }))), isHook)
  return { lines: read, unread }
})

/** Nothing could be read, so there is nothing to say but why. */
export const orFail = <A extends { readonly unread: ReadonlyArray<Unread> }>(found: A, isEmpty: boolean): Effect.Effect<A, Unavailable> => {
  if (found.unread.length === 0) return Effect.succeed(found)
  const why = found.unread.map(({ project, says }) => `${project}: ${says}`).join("; ")
  return isEmpty
    ? Effect.fail(new Unavailable({ needs: "what waits there", says: why }))
    : Effect.as(Effect.logWarning(`one could not be read, and what waits there is not in this answer: ${why}`), found)
}
