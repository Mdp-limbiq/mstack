import { Effect, Stream } from "effect"
import { titleOf } from "../../../core/schema/body.ts"
import { canonical } from "../../../core/schema/hash.ts"
import { Bus } from "../../../core/services/bus.ts"
import type { ChangeTask } from "../../../core/services/bus.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Records } from "../../../core/services/records.ts"
import { Stages } from "../../../core/services/stages.ts"
import type { ChangeNow } from "../../../core/services/stages.ts"
import { Store } from "../../../core/services/store.ts"

/** Somebody may touch the board, and it may come back with less than it had. Then nothing changes here to say it. */
const lookAgain = "1 minute"

const taskOf = Effect.fnUntraced(function*({ facts: { change }, owes, stage }: ChangeNow) {
  const records = yield* Records
  // The task is only to be looked at: an item that cannot be read leaves it with the name of its change
  const item = change.item === null ? undefined : yield* Effect.catch(records.find("backlog", change.item), () => Effect.undefined)
  const title = item === undefined ? undefined : titleOf(item.value)
  return { change: change.name, title: title ?? change.name, stage, owes } satisfies ChangeTask
})

export default fiber<Store | Bus | Stages | Records>({
  name: "tasks",
  holds: "the tasks of the board, one for each open change",
  while_paused: true,
  run: Effect.gen(function*() {
    const store = yield* Store
    const bus = yield* Bus
    const stages = yield* Stages
    /** What the board got last. Undefined when nobody knows what it has. */
    let shown: string | undefined
    let isDown = false

    const show = Effect.fnUntraced(function*(why: "changed" | "time") {
      const tasks = yield* Effect.flatMap(stages.open, (open) => Effect.forEach(open, taskOf))
      const now = canonical(tasks)
      if (why === "changed" && (now === shown || isDown)) return
      yield* bus.showTasks(tasks).pipe(
        Effect.andThen(Effect.sync(() => {
          shown = now
          isDown = false
        })),
        Effect.catchTag("Unavailable", (error) =>
          Effect.suspend(() => {
            shown = undefined
            if (isDown) return Effect.void
            isDown = true
            return Effect.logWarning(`the tasks of the board were not written, and are tried each minute: ${error.message}`)
          }))
      )
    })
    yield* Stream.runForEach(
      Stream.merge(
        Stream.map(store.changes, () => "changed" as const),
        Stream.fromEffectRepeat(Effect.as(Effect.sleep(lookAgain), "time" as const))
      ),
      show
    )
  })
})
