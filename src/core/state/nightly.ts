import { Effect } from "effect"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { Files } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { settings } from "../settings.ts"
import { stateFolder } from "./index.ts"
import { timeAfter } from "./time.ts"

const isCopy = /^\d{4}-\d{2}-\d{2}\.db$/

/**
 * The copy of each night, `.mstack/state/copies/<day>.db`, and only the most recent stay. The supervisor calls it. A second
 * one in the same day takes the place of the first. Gives where it is.
 */
export const copyOfTheNight = Effect.gen(function*() {
  const copiesKept = (yield* settings).kept.copies
  const files = yield* Files
  const store = yield* Store
  const folder = join(stateFolder((yield* (yield* Place).project).path), "copies")
  yield* files.makeFolder(folder, 0o700)
  const path = join(folder, `${(yield* timeAfter(0)).slice(0, 10)}.db`)
  yield* store.backup(path)
  // After the new one is whole. What is not a copy was left by one that was killed
  const all = yield* files.list(folder)
  const kept = all.filter((name) => isCopy.test(name)).slice(-copiesKept)
  yield* Effect.forEach(all.filter((name) => !kept.includes(name)), (name) => files.remove(join(folder, name)), { discard: true })
  return path
})
