import { Effect } from "effect"
import { Uuid } from "../core/schema/ids.ts"
import { Files } from "../core/services/platform.ts"
import { MachineStore } from "../core/services/store.ts"
import { forget } from "../remote/pending.ts"
import { Ask } from "./ask.ts"
import { readingAlone } from "./chat-file.ts"
import { betweenTries, saysOnce, waitsForReader } from "./follow.ts"
import { writeRefused } from "./refused.ts"
import { wakeAgain } from "./wakes.ts"
import type { Watched } from "./watched.ts"

/**
 * Sends the commands that were kept while there was no connection. One that the server refuses wakes the chat, and what
 * the server said is in its file before that.
 */
export const sendKept = Effect.fnUntraced(function*(project: Watched) {
  const machine = yield* MachineStore
  const files = yield* Files
  const { sendKept } = yield* Ask
  const says = saysOnce()

  const once = Effect.gen(function*() {
    yield* machine.waitFor(machine.row("pending", { project: project.name }))
    const refused = yield* sendKept(project)
    yield* says("")
    if (refused.length === 0) return
    // The files and the row are one thing for the chat that reads its inbox meanwhile
    if (project.chat !== undefined) yield* readingAlone(project.chat.tool, project.chat.id, waitsForReader)
    const at = yield* machine.transaction((tx) => Effect.succeed(tx.at))
    const rows = yield* Effect.forEach(refused, ({ program, requestId, says }) =>
      Effect.gen(function*() {
        const row = yield* machine.row("pending", { request_id: Uuid.make(requestId) })
        // The words of the owner are nowhere else once the row is taken out
        const input = row?.input_path == null ? undefined : yield* Effect.orElseSucceed(files.readIfThere(row.input_path), () => undefined)
        yield* writeRefused(project.name, { request_id: requestId, program, arguments: row?.arguments ?? [], input: input ?? null, says, at })
        return row === undefined ? [] : [row]
      }))
    // Before they are taken out: what fails here comes again, and the server refuses it again
    if (project.chat !== undefined) yield* wakeAgain(project.name, project.chat.id)
    yield* machine.transaction((tx) =>
      Effect.forEach(refused, ({ requestId }) => tx.remove("pending", { request_id: Uuid.make(requestId) }), { discard: true })
    )
    yield* Effect.forEach(rows.flat(), forget, { discard: true })
  }).pipe(Effect.scoped)
  return yield* once.pipe(
    Effect.catch((error) => says(`${project.name}: what was kept was not sent: ${error.message}`)),
    Effect.andThen(Effect.sleep(betweenTries)),
    Effect.forever
  )
})
