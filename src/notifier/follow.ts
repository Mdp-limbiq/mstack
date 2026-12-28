import { Effect, Queue, Schedule, Stream } from "effect"
import { inbox } from "../core/program/contracts/inbox.ts"
import { checkRelease } from "../remote/release.ts"
import { Ask } from "./ask.ts"
import { readingAlone, wasTold } from "./chat-file.ts"
import type { Printed } from "./chat-file.ts"
import { addWake, positionOf } from "./wakes.ts"
import type { Watched } from "./watched.ts"

// What needs the controller of one project, as it arrives. On a server it comes through one connection that stays open.

/** The other side says something every 15 seconds, so after this long with nothing the connection is dead. */
const silence = "40 seconds"
export const betweenTries = "5 seconds"

/** Says a thing once, and again only after something else. A server that is off would fill the log. */
export const saysOnce = () => {
  let last = ""
  return (text: string) =>
    Effect.suspend(() => {
      if (text === last) return Effect.void
      last = text
      return text === "" ? Effect.void : Effect.logWarning(text)
    })
}

/** In seconds, and longer than an inbox takes to be read. */
export const waitsForReader = 30

/** The same thing as the inbox has it now, with since when it waits. Nothing when the inbox cannot be read. */
const asItWaits = Effect.fnUntraced(function*(project: Watched, item: Printed) {
  const { ask } = yield* Ask
  return yield* Stream.runCollect(ask(inbox, "only", {}, { caller: { _tag: "Service" }, project })).pipe(
    Effect.timeout("10 seconds"),
    // One that is not there was closed meanwhile, or is a decision behind the one that is shown
    Effect.map((all): Printed => ({ ...item, ...all.flatMap((one) => ("since" in one && one.mark === item.mark ? [{ since: one.since }] : []))[0] })),
    Effect.orElseSucceed(() => undefined)
  )
})

/**
 * The chat may have read it before it came here, and then it needs nothing. But what it read may be from before the same
 * thing came back, so the inbox is asked. When it does not answer the chat is woken: a turn too many is worth less.
 */
const wakeFor = Effect.fnUntraced(function*(project: Watched, { mark, seq }: { readonly mark: string; readonly seq: number }) {
  const { chat, name } = project
  if (chat === undefined) return
  const item = { project: name, mark }
  // Before the chat has to wait for this: the project may be on a server
  const now = (yield* wasTold(chat.tool, chat.id, item)) ? yield* asItWaits(project, item) : item
  yield* readingAlone(chat.tool, chat.id, waitsForReader)
  yield* addWake(name, chat.id, seq, now !== undefined && (yield* wasTold(chat.tool, chat.id, now)))
}, Effect.scoped)

export const followProject = Effect.fnUntraced(function*(project: Watched, changed: Queue.Enqueue<"now" | "beat">) {
  const { ask, keepPorts } = yield* Ask
  const says = saysOnce()
  const saysPorts = saysOnce()
  const { chat, host, name } = project
  let position = chat === undefined ? 0 : yield* positionOf(name, chat.id)

  const once = Effect.suspend(() =>
    ask(inbox, "only", { follow: true, after: position }, { caller: { _tag: "Service" }, project }).pipe(
      Stream.timeout(silence),
      Stream.runForEach(Effect.fnUntraced(function*(line) {
        if ("version" in line) {
          if (host !== null) yield* checkRelease(host, line.version)
          return yield* says("")
        }
        if ("serving" in line) {
          // The connection is good all the same, and the next line tries again
          if (host !== null) {
            yield* keepPorts(project, line.serving).pipe(
              Effect.matchEffect({ onSuccess: () => saysPorts(""), onFailure: (error) => saysPorts(`${name}: ${error.message}`) })
            )
          }
          return yield* Queue.offer(changed, "beat")
        }
        if (!("seq" in line)) return
        // The row is there before the position moves, so what fails here comes again
        if (line.wakes) yield* wakeFor(project, line)
        position = Math.max(position, line.seq)
        yield* Queue.offer(changed, "now")
      }))
    )
  )
  return yield* once.pipe(
    Effect.catch((error) => says(`${name}: ${error.message}`)),
    Effect.repeat(Schedule.spaced(betweenTries))
  )
})
