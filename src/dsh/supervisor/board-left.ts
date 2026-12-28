import { Effect } from "effect"
import { Processes } from "../../core/services/platform.ts"

/** In the environment of the server of the board, with the project that it is of. */
const boardVariable = "MSTACK_BOARD"
/** With no space in it: a program is found by its mark in a list where a space ends it. */
export const boardMark = (project: string) => ({ [boardVariable]: encodeURIComponent(project) })

/** Also the one that nobody wrote down: dsh may be killed between starting it and writing its row. Gives how many there were. */
export const endBoards = Effect.fnUntraced(function*(project: string) {
  const processes = yield* Processes
  const left = yield* processes.withMarker(boardVariable, encodeURIComponent(project))
  const ended = yield* Effect.forEach(left, (one) => processes.endGroup(one))
  return ended.filter((did) => did).length
})
