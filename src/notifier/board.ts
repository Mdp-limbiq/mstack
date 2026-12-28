import { Clock, Effect, Queue, Stream } from "effect"
import { board } from "../core/program/contracts/board.ts"
import { Ask } from "./ask.ts"
import { saysOnce } from "./follow.ts"
import type { Watched } from "./watched.ts"

const betweenPages = 5_000
/** What only moves the work, such as a new stage, comes with no line of its own. It is on the page after this long. */
const oldest = 60_000

/**
 * Writes the owner's page again when something needs the owner, and each minute while the project answers. Several
 * changes together are one page.
 */
export const keepBoard = Effect.fnUntraced(function*(project: Watched, changed: Queue.Dequeue<"now" | "beat">) {
  const { ask } = yield* Ask
  const says = saysOnce()
  let written = Number.NEGATIVE_INFINITY
  while (true) {
    const all = yield* Queue.takeAll(changed)
    if (!all.includes("now") && (yield* Clock.currentTimeMillis) - written < oldest) continue
    yield* Stream.runDrain(ask(board, "only", {}, { caller: { _tag: "Service" }, project })).pipe(
      Effect.andThen(says("")),
      Effect.catch((error) => says(`${project.name}: the page was not written: ${error.message}`))
    )
    written = yield* Clock.currentTimeMillis
    yield* Effect.sleep(betweenPages)
  }
})
