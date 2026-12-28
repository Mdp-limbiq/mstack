import { Console, Effect, Schedule } from "effect"
import { stat } from "node:fs/promises"
import { join } from "node:path"
import { Place } from "../../core/program/place.ts"
import { Files, Locked, Locks } from "../../core/services/platform.ts"
import { hasFolder, removeIfEmpty } from "./folders.ts"
import { texts } from "./texts.ts"

const numberOf = (path: string) => Effect.promise(() => stat(path).then(({ ino }) => ino, () => undefined))

/**
 * The lock, whose file goes when it ends. Who waited for one may then get the lock of a file that is not there any more,
 * beside another one with the lock of the new file, so it only counts if the path still leads to the same file.
 */
const hold = Effect.fnUntraced(function*(path: string) {
  const files = yield* Files
  yield* Effect.ignore(files.create(path, ""))
  const before = yield* numberOf(path)
  yield* (yield* Locks).tryHold(path)
  if (before === undefined || before !== (yield* numberOf(path))) return yield* new Locked({ path })
  yield* Effect.addFinalizer(() => Effect.ignore(files.remove(path)))
})

/** Whether another one is changing the computer now. The file of one that was killed stays, and nobody has it. */
export const isAnotherAtWork = Effect.gen(function*() {
  const path = join((yield* Place).mstackHome, "setup.lock")
  if ((yield* (yield* Files).info(path)) === undefined) return false
  return yield* Effect.scoped((yield* Locks).tryHold(path)).pipe(Effect.as(false), Effect.catchTag("Locked", () => Effect.succeed(true)))
})

/** Does it only when no `setup` is at work, and none begins meanwhile. Several projects start together, so it tries for two seconds. */
export const ifAlone = Effect.fnUntraced(function*<E, R>(work: Effect.Effect<void, E, R>) {
  const { mstackHome } = yield* Place
  yield* hold(join(mstackHome, "setup.lock")).pipe(
    Effect.retry({ times: 20, schedule: Schedule.spaced("100 millis"), while: (error) => error instanceof Locked }),
    Effect.andThen(work),
    Effect.catchTag("Locked", () => Effect.void)
  )
}, Effect.scoped)

/** Changes the computer with no other `setup` doing it: what they read, write in it and stop is the same. */
export const alone = Effect.fnUntraced(function*<A, E, R>(work: Effect.Effect<A, E, R>) {
  const { mstackHome } = yield* Place
  if (!(yield* hasFolder(mstackHome))) {
    yield* (yield* Files).makeFolder(mstackHome, 0o700)
    yield* Effect.addFinalizer(() => Effect.ignore(removeIfEmpty(mstackHome)))
  }
  const says = (yield* texts).waits
  let isIn = false
  let hasSaid = false
  return yield* Effect.scoped(Effect.gen(function*() {
    yield* hold(join(mstackHome, "setup.lock"))
    isIn = true
    return yield* work
  })).pipe(
    Effect.tapError(() => {
      if (isIn || hasSaid) return Effect.void
      hasSaid = true
      return Console.error(says)
    }),
    // Each step of the other one has its limit, and the lock of one that died is free
    Effect.retry({ while: (error) => !isIn && error instanceof Locked, schedule: Schedule.spaced("500 millis") })
  )
}, Effect.scoped)
