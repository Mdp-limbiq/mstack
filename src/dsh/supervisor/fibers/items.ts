import { Clock, Effect, Stream } from "effect"
import { readHeldItem } from "../../../core/accounts/held.ts"
import { ctoOfItem } from "../../../core/duties/items/cto-of.ts"
import { hasRoom, itemsNow, preparedOf } from "../../../core/duties/items/ready.ts"
import { raiseFlag } from "../../../core/duties/state/raise-flag.ts"
import type { BacklogItem } from "../../../core/schema/records/backlog.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { settings } from "../../../core/settings.ts"
import { nameForItem } from "../../../core/stages/index.ts"
import { Store } from "../../../core/services/store.ts"
import { Dsh } from "../../roles/dsh.ts"
import type { Host } from "../host.ts"
import type { Rest } from "../at-work.ts"
import { restAfter } from "../rest.ts"
import { runProgram } from "../run-program.ts"
import { orEvery } from "../ticks.ts"

/** `mstack open`, as the supervisor, with what the item says. Its CTO gets the copy that does not wake it. */
const openItem = Effect.fnUntraced(function*({ id }: BacklogItem) {
  yield* runProgram("open", { name: yield* nameForItem(id), item: id })
})

/** One for each pass: the one that opened may share files with the next, and takes room. */
export const openNext = Effect.fnUntraced(function*(rests: Map<string, Rest>) {
  const { logger } = yield* Dsh
  const now = yield* Clock.currentTimeMillis
  // One of a request that waits for its own limit would take the room of the others
  const heldItem = yield* readHeldItem
  const item = preparedOf(yield* itemsNow).find((one) => (rests.get(one.id)?.until ?? 0) <= now && heldItem(one) === undefined)
  if (item === undefined || !(yield* hasRoom)) return
  yield* openItem(item).pipe(
    Effect.andThen(Effect.sync(() => void rests.delete(item.id))),
    Effect.catch((error) =>
      Effect.gen(function*() {
        const times = (rests.get(item.id)?.times ?? 0) + 1
        rests.set(item.id, { times, until: now + restAfter(times, (yield* settings).duties) })
        logger.error(`${item.id} did not open by itself: ${error.message}`)
        yield* raiseFlag(yield* Store, {
          facts: ["item", item.id, item.marked_at ?? "", error.message],
          subject: item.id,
          text: `${item.id} is prepared and ready, and it did not open by itself: ${error.message}\n\nIt is tried again. Correct the item, or take its mark away and open it yourself.`,
          to: yield* ctoOfItem(item)
        })
      })
    )
  )
})

export default fiber<Host>({
  name: "items",
  holds: "opening the items that are prepared",
  run: Effect.gen(function*() {
    const store = yield* Store
    const rests = new Map<string, Rest>()
    // An opening that is cut is finished by the recovery, and here nothing needs to be cut
    yield* Stream.runForEach(orEvery(store.changes, Effect.succeed(30_000)), () => Effect.uninterruptible(openNext(rests)))
  })
})
