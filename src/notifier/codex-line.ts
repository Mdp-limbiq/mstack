import { Duration, Effect } from "effect"
import { Unavailable } from "../core/schema/errors.ts"
import { Processes } from "../core/services/platform.ts"
import { saysOnce } from "./follow.ts"
import { lineIsNotOut, lineIsOut, needsLine } from "./line-out.ts"
import { wakeLine } from "./lines.ts"
import { waitLooking } from "./wakes.ts"

// A chat of Codex is woken by a line in its queue, that is on disk and waits for the chat to be free, or to be opened.

/** It has to outlast the longest holiday. */
const lasts = "365 days"
/**
 * Before it is known whether the queue took it. If this program is killed in between, the next one gives the chat this
 * long to take what it was for. Then it sends another: two lines are one turn too many, and none is a chat that nobody wakes.
 */
const lastsUnsure = "2 minutes"
const looksEvery = "30 seconds"
const afterFailure = "1 minute"

export const wakeCodex = Effect.fnUntraced(function*(chat: string, projects: ReadonlyArray<string>) {
  const processes = yield* Processes
  const says = saysOnce()

  const once = Effect.gen(function*() {
    const row = yield* waitLooking(needsLine(chat, projects), looksEvery)
    yield* lineIsOut(chat, row, lastsUnsure)
    const { exitCode, stderr } = yield* processes.run("codex", ["queue", "--thread", chat, "--message", wakeLine], {
      timeout: "30 seconds"
    })
    if (exitCode !== 0) {
      yield* lineIsNotOut(chat, row)
      return yield* new Unavailable({ needs: "codex queue", says: stderr.trim() || `it ended with ${exitCode}` })
    }
    yield* lineIsOut(chat, row, lasts)
    yield* says("")
  })
  return yield* once.pipe(
    Effect.catch((error) =>
      Effect.andThen(says(`the chat ${chat} was not woken: ${error.message}`), Effect.sleep(Duration.fromInputUnsafe(afterFailure)))
    ),
    Effect.forever
  )
})
