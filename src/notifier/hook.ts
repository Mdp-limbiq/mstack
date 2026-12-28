import { Effect, Option, Stream } from "effect"
import type { Caller, ChatTool } from "../core/program/caller.ts"
import { brief } from "../core/program/contracts/brief.ts"
import { Place } from "../core/program/place.ts"
import type { ControllerFolder } from "../core/program/place.ts"
import { Address } from "../core/schema/address.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { MachineStore } from "../core/services/store.ts"
import { Ask } from "./ask.ts"
import { addToChat, entryOf, hasItem, hookAnswered, readingAlone } from "./chat-file.ts"
import type { ChatMemory, HookEvent } from "./chat-file.ts"
import { wakeLine } from "./lines.ts"
import { orFail, waitingIn } from "./several.ts"
import { textsOf } from "./texts.ts"
import { readTold, runsWait } from "./told.ts"
import type { Told } from "./told.ts"
import { isWaiting } from "./wait.ts"
import { notTaken, take } from "./wakes.ts"

// What `mstack hook` puts in the owner's chat. Whatever fails here leaves the chat as it would be without
// hooks, so a failure that was foreseen is a line for the chat, or nothing.

/** The reminder when the owner’s chat has no wait running. */
export const waitRunning = "The wait is not running. Start `mstack wait` in the background and end your answer."

/** Less than the limit that the hook has in the application, that says nothing when it passes. */
const limits = { start: "20 seconds", prompt: "10 seconds", stop: "10 seconds" } as const

interface Chat {
  readonly tool: ChatTool
  readonly id: string
  readonly folder: ControllerFolder
  readonly caller: Caller
  readonly told: Told
}

const inTime = (event: HookEvent) => <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.timeoutOrElse(work, {
    duration: limits[event],
    orElse: () => Effect.fail(new Unavailable({ needs: "mstack", says: `it did not answer in ${limits[event]}` }))
  })

/** The form in which both applications take a text for the conversation. */
const added = (hookEventName: "SessionStart" | "UserPromptSubmit", additionalContext: string): string =>
  additionalContext === "" ? "" : JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext } })

/** And the one that makes the turn go on. With a code of its own they would ignore it. */
const goOn = (reason: string): string => JSON.stringify({ decision: "block", reason })

// ---------------------------------------------------------------- the chat starts

const onStart = ({ caller }: Chat) =>
  Effect.gen(function*() {
    const { ask } = yield* Ask
    const parts = yield* Stream.runCollect(ask(brief, "only", { address: Address.make("controller") }, { caller }))
    return added("SessionStart", parts.join("\n"))
  }).pipe(
    inTime("start"),
    Effect.catch((error) =>
      Effect.succeed(added("SessionStart", `mstack could not print the brief of the controller: ${error.message}\n\`mstack brief controller\` prints it.`))
    )
  )

/** `/clear` gives the chat another id, and nothing else says that it is not the registered one any more. */
const notRegistered = (tool: ChatTool, { projects }: ControllerFolder): string =>
  added(
    "SessionStart",
    `This is the folder of the controller of ${projects.map(({ name }) => name).join(", ")}, and this chat is not the registered one. ` +
      `If it was the controller before a \`/clear\`, or the owner says that it is now, run \`mstack controller here --tool ${tool}\` and then \`mstack brief controller\`. ` +
      "If not, another chat is: this one may read, and answers nothing."
  )

// ---------------------------------------------------------------- the owner writes

/** The line has nothing beside it but the tags of the application. The owner may write about it. */
const isWake = (prompt: string): boolean => prompt.split("\n").some((line) => line.replaceAll(/<[^<>]*>/g, "").trim() === wakeLine)

/** When there is no store of this computer, nobody was woken either. */
const orNothing = <A, E, R>(work: Effect.Effect<A, E, R>, otherwise: A) =>
  Effect.serviceOption(MachineStore).pipe(
    Effect.flatMap(Option.match({
      onNone: () => Effect.succeed(otherwise),
      onSome: (store) => Effect.provideService(work, MachineStore, store)
    })),
    Effect.catch(() => Effect.succeed(otherwise))
  )

const onPrompt = Effect.fnUntraced(function*(chat: Chat, memory: ChatMemory) {
  const { caller, folder: { projects } } = chat
  const texts = yield* textsOf("hooks", projects[0])
  // Before the inbox is read: what arrives after that still has to wake the chat
  const woken = yield* orNothing(notTaken(chat.id, projects.map(({ name }) => name)), [])
  // Only what waits for the owner. How the work goes is said when the owner asks: `mstack progress`
  const read = yield* waitingIn(projects, { caller, isHook: true }).pipe(
    Effect.flatMap((waiting) => orFail(waiting, waiting.unread.length === projects.length && waiting.items.length === 0)),
    inTime("prompt"),
    Effect.catch((error) => Effect.succeed({ error }))
  )
  if ("error" in read) {
    return { told: {}, output: added("UserPromptSubmit", `${texts.notRead}\n${read.error.message}\n\`mstack inbox\` tries again.`) }
  }
  const { items, unread } = read
  yield* orNothing(take(woken.filter(({ project }) => !unread.some((one) => one.project === project))), undefined)

  const [first, ...others] = items
  const isNew = first !== undefined && !hasItem(memory.printed, first)
  const seen = [...memory.printed, ...memory.counted]
  const unseen = others.filter((one) => !hasItem(seen, one))
  const of = projects.length > 1 && first !== undefined ? ` --project ${first.project}` : ""
  // The decisions after the first one are only a number, and come when their turn does
  const more = isNew ? (first.more ?? 0) + others.length : unseen.length
  const parts = [
    ...unread.map(({ project, says }) => `${texts.notReadIn(project)}\n${says}`),
    ...(isNew
      ? [`This waits: \`${first.mark}\`\n${first.text.trim()}\n\`mstack inbox --shown ${first.mark}${of}\` records that the owner saw it. It is closed with \`${first.next}\`.`]
      : []),
    ...(more > 0 && (isNew || unseen.length > 0) ? [`${texts.more(more)} \`mstack inbox\` prints it.`] : [])
  ]
  return {
    output: added("UserPromptSubmit", parts.join("\n\n")),
    told: { printed: isNew ? [entryOf(first)] : [], counted: unseen.map(entryOf) }
  }
})

// ---------------------------------------------------------------- the answer ends

/** Only that the chat can be woken. What it says, and whether it says anything about progress, is its own. */
const onStop = Effect.fnUntraced(function*(chat: Chat) {
  const { background_tasks, stop_hook_active } = chat.told
  // It was asked once in this answer
  if (stop_hook_active === true) return ""
  const waits = chat.tool === "codex"
    || (background_tasks === undefined ? yield* orNothing(isWaiting(chat.id), true) : runsWait(background_tasks))
  return waits ? "" : goOn(waitRunning)
})

// ----------------------------------------------------------------

/** What the application has to add. Empty when this is not the registered chat of a controller. */
export const answerHook = Effect.fnUntraced(function*(event: HookEvent, tool: ChatTool, given: string | undefined) {
  const folder = yield* (yield* Place).controller
  if (folder === undefined) return ""
  const told = yield* readTold(given)
  if (typeof told.agent_id === "string" && told.agent_id !== "") return ""

  const id = told.session_id
  // Before the rest, and for any chat of the folder: `controller here` asks whether the hooks run in this one
  const before = yield* hookAnswered(tool, id, event, event === "start" && told.source === "compact")
  if (folder.chat === undefined) return ""
  if (folder.chat.tool !== tool || folder.chat.id !== id) return event === "start" ? notRegistered(tool, folder) : ""

  const chat: Chat = { tool, id, folder, told, caller: { _tag: "Controller", tool, chat: id } }
  if (event === "start") return yield* onStart(chat)
  if (event === "stop") return yield* onStop(chat)
  // It is not the owner who writes. The chat runs `mstack inbox` now, and that prints and takes what waits
  if (isWake(told.prompt ?? "")) return ""
  return yield* Effect.scoped(Effect.gen(function*() {
    yield* readingAlone(tool, id, 2)
    const { output, told: more } = yield* onPrompt(chat, before)
    yield* addToChat(tool, id, more)
    return output
  }))
})
