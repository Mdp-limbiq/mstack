import { Clock, Effect, Schedule, Schema } from "effect"
import { join } from "node:path"
import type { Caller, ChatTool } from "../core/program/caller.ts"
import { Place } from "../core/program/place.ts"
import { Text, Time } from "../core/schema/ids.ts"
import { Files, Locks } from "../core/services/platform.ts"

// What the hooks of one chat remember from one event to the next. It is of the chat and not of a project: a portfolio has
// several, and what a chat has already read says nothing of what the owner has seen, that is in `shown`.

export const hookEvents = ["start", "prompt", "stop"] as const
export type HookEvent = (typeof hookEvents)[number]

const ChatFile = Schema.fromJsonString(Schema.Struct({
  /** When each hook last ran in this chat. One that is not here never did. */
  answered: Schema.Struct({ start: Schema.optionalKey(Time), prompt: Schema.optionalKey(Time), stop: Schema.optionalKey(Time) }),
  /** What was printed whole, by a hook or by a program that the chat ran, as `entryOf` says it. */
  printed: Schema.Array(Text),
  /** What was only counted. */
  counted: Schema.Array(Text),
  /** Progress lines kept from older chat files. The hooks no longer update them. */
  lines: Schema.Array(Text)
}))
export type ChatMemory = typeof ChatFile.Type

export interface Printed {
  readonly project: string
  readonly mark: string
  /**
   * When it was last said, as the inbox has it. A request that came back and is finished again with the same evidence has
   * the same mark, and it waits again. Without it, whoever printed it does not know.
   */
  readonly since?: string
}
/** Two projects of one chat may have the same thing with the same words. No part has a space. */
const keyOf = ({ mark, project }: Printed) => `${project} ${mark}`
export const entryOf = (item: Printed) => Text.make(item.since === undefined ? keyOf(item) : `${keyOf(item)} ${item.since}`)

/** Whether it is there, as it was last said. */
export const hasItem = (entries: ReadonlyArray<string>, item: Printed): boolean => {
  const key = keyOf(item)
  return entries.some((one) => one === key || (one.startsWith(`${key} `) && (item.since === undefined || one >= entryOf(item))))
}

const nothing: ChatMemory = { answered: {}, printed: [], counted: [], lines: [] }
/** More than this many things that waited are older than any that still does. */
const most = 500

const pathOf = (mstackHome: string, tool: ChatTool, chat: string) => join(mstackHome, "chats", `${tool}-${encodeURIComponent(chat)}.json`)

/** One that is not there, that cannot be read or that another version wrote is a chat where nothing was printed. */
export const readChat = Effect.fnUntraced(function*(tool: ChatTool, chat: string) {
  const { mstackHome } = yield* Place
  const text = yield* (yield* Files).readIfThere(pathOf(mstackHome, tool, chat)).pipe(Effect.orElseSucceed(() => undefined))
  if (text === undefined) return nothing
  return yield* Schema.decodeEffect(ChatFile)(text).pipe(Effect.orElseSucceed(() => nothing))
})

/** Each thing once, as it was last said, and with these as the newest. */
const together = (before: ReadonlyArray<string>, more: ReadonlyArray<string>) => {
  const all = new Map<string, string>()
  for (const one of [...before, ...more]) {
    const key = one.split(" ", 2).join(" ")
    const its = all.get(key) ?? ""
    all.delete(key)
    all.set(key, one > its ? one : its)
  }
  return [...all.values()].slice(-most)
}

/** One for all the chats: it is held for a moment. Not beside them, so that each file of that folder is a chat. */
const alone = Effect.gen(function*() {
  const { mstackHome } = yield* Place
  yield* (yield* Files).makeFolder(mstackHome, 0o700)
  yield* (yield* Locks).tryHold(join(mstackHome, "chats.lock")).pipe(
    Effect.retry({ while: (error) => error._tag === "Locked", schedule: Schedule.spaced("20 millis"), times: 50 })
  )
}).pipe(Effect.catch((error) => Effect.logWarning(`what this chat was told is written without waiting for others: ${error.message}`)))

/**
 * From before what waits is read until what was printed is kept here. Who writes a row that wakes this chat holds it too,
 * so it always knows whether the chat has the thing already. After `seconds` it goes on without it: a turn too many is worth
 * less than a chat that is not told.
 */
export const readingAlone = (tool: ChatTool, chat: string, seconds: number) =>
  Effect.gen(function*() {
    const folder = join((yield* Place).mstackHome, "reading")
    yield* (yield* Files).makeFolder(folder, 0o700)
    yield* (yield* Locks).tryHold(join(folder, `${tool}-${encodeURIComponent(chat)}.lock`)).pipe(
      Effect.retry({ while: (error) => error._tag === "Locked", schedule: Schedule.spaced("50 millis"), times: seconds * 20 })
    )
  }).pipe(Effect.catch((error) => Effect.logWarning(`the chat may be woken for something that it read: ${error.message}`)))

/** Whether this chat has it: whole, or as one of those that were counted. */
export const wasTold = (tool: ChatTool, chat: string, item: Printed) =>
  Effect.map(readChat(tool, chat), ({ counted, printed }) => hasItem([...printed, ...counted], item))

/** What else happened in a chat. `forgets`: what was printed in it is no longer in its conversation. */
type More = Partial<ChatMemory> & { readonly forgets?: boolean }

/**
 * Adds to what is there now, and not to what was read before: a hook and a program of the same chat may both write. When
 * it cannot be kept it says so, because what they do for the chat is worth more. Gives what the chat remembers.
 */
export const addToChat = Effect.fnUntraced(function*(tool: ChatTool, chat: string, more: More) {
  const { mstackHome } = yield* Place
  yield* alone
  const before = yield* readChat(tool, chat)
  const kept = more.forgets === true ? { printed: [], counted: [] } : before
  const after: ChatMemory = {
    answered: { ...before.answered, ...more.answered },
    printed: together(kept.printed, more.printed ?? []),
    counted: together(kept.counted, more.counted ?? []),
    lines: more.lines ?? before.lines
  }
  yield* (yield* Files).write(pathOf(mstackHome, tool, chat), yield* Effect.orDie(Schema.encodeEffect(ChatFile)(after))).pipe(
    Effect.catch((error) => Effect.logWarning(`what this chat was told is not kept: ${error.message}`))
  )
  return after
}, Effect.scoped)

export const hookAnswered = (tool: ChatTool, chat: string, event: HookEvent, forgets = false) =>
  Effect.flatMap(Clock.currentTimeMillis, (millis) =>
    addToChat(tool, chat, { forgets, answered: { [event]: Time.make(new Date(millis).toISOString()) } }))

/**
 * For a program that printed something whole that the inbox would print too: the hook does not print it again. Another
 * caller than the registered chat has no hook that does.
 */
export const printedIn = (caller: Caller, items: ReadonlyArray<Printed>) =>
  caller._tag !== "Controller" || items.length === 0
    ? Effect.void
    : Effect.asVoid(addToChat(caller.tool, caller.chat, { printed: items.map(entryOf) }))

/** The hooks that never ran in this chat, for `controller here`. */
export const hooksMissing = (tool: ChatTool, chat: string) =>
  Effect.map(readChat(tool, chat), ({ answered }) => hookEvents.filter((event) => answered[event] === undefined))
