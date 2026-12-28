import { Effect } from "effect"
import { join } from "node:path"
import { Place } from "../../src/core/program/place.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"

// Where a program of the path can be cut: a test that kills dsh has to know how far it got.

const fileOf = (project: string, where: string) => join(project, ".mstack", "state", `cut ${where}`)

type Where = "before the message" | "before the end" | "before the request is taken" | "before the record of product ask" | "before the record of product answer"

/** In the program. It stays there, if a test asked for it, until it is killed. */
export const cutHere = Effect.fnUntraced(function*(where: Where) {
  const files = yield* Files
  const file = fileOf((yield* (yield* Place).project).path, where)
  if ((yield* files.info(file)) === undefined) return
  yield* files.remove(file)
  yield* (yield* Store).transaction((tx) => tx.event({ actor: "test", kind: "session.asked", subject: "cut", data: { where } }))
  yield* Effect.never
})

/** In the test. `arrived` ends when a program is there. */
export const askForCut = Effect.fnUntraced(function*(project: string, where: Where) {
  yield* (yield* Files).write(fileOf(project, where), "")
  const store = yield* Store
  return { arrived: store.waitFor(store.row("event", { kind: "session.asked", subject: "cut" })) }
})
