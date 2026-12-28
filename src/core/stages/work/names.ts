import { Effect } from "effect"
import { Place } from "../../program/place.ts"
import { ChangeName } from "../../schema/ids.ts"
import type { ItemId } from "../../schema/ids.ts"
import { oldChangesPath, readOldChanges } from "../../schema/records/logs.ts"
import { Git } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import { Store } from "../../services/store.ts"

const recordsBranch = "refs/heads/mstack/records"

/** The changes of the system that was here before, in a project that moved. */
const oldNames = Effect.gen(function*() {
  const { path } = yield* (yield* Place).project
  const text = yield* (yield* Git).readFile(path, recordsBranch, oldChangesPath)
  return text === undefined ? [] : (yield* Effect.fromResult(readOldChanges(text))).map(({ name }) => name)
})

/** Whether a change ever had this name. It is in commits, refs and messages, so it is never of another one. */
export const isUsed = Effect.fnUntraced(function*(name: ChangeName) {
  if ((yield* (yield* Store).row("change", { name })) !== undefined) return true
  if ((yield* (yield* Records).find("change", name)) !== undefined) return true
  return (yield* oldNames).includes(name)
})

/** For the supervisor, that has no name to give: `web-014`, and `web-014-2` if that one was used. */
export const nameForItem = Effect.fnUntraced(function*(item: ItemId) {
  const first = item.toLowerCase()
  for (let count = 1;; count += 1) {
    const name = ChangeName.make(count === 1 ? first : `${first}-${count}`)
    if (!(yield* isUsed(name))) return name
  }
})
