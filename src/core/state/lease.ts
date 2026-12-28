import { Duration, Effect, Schedule } from "effect"
import { randomUUID } from "node:crypto"
import type { Held, MachineTables, StoreOf, Writes } from "../services/store.ts"
import { LeaseTaken } from "../services/store.ts"
import { timeAfter } from "./time.ts"

/** The table is the same in the two stores. */
type WithLease = Pick<MachineTables, "lease">

/** It was killed, so nobody lets it go. Of one that cannot be told, or whose number another process has now, only the hour says it. */
export const isGone = (holder: string) => {
  try {
    process.kill(Number.parseInt(holder, 10), 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH"
  }
}

/** A lease is of who took it and not of its process: two of one process are two. */
export const holdLease = ({ row, transaction, waitFor }: Pick<StoreOf<WithLease, Writes<WithLease>>, "row" | "transaction" | "waitFor">) =>
  Effect.fnUntraced(function*(name: string, lasts: Duration.Input) {
    const holder = `${process.pid}/${randomUUID()}`
    const millis = Duration.toMillis(Duration.fromInputUnsafe(lasts))
    const take = transaction((tx) =>
      Effect.gen(function*() {
        const its = yield* tx.row("lease", { name })
        if (its !== undefined && its.expires_at > tx.at && !isGone(its.holder)) {
          return yield* new LeaseTaken({ name, holder: its.holder, until: its.expires_at })
        }
        yield* tx.put("lease", { name, holder, expires_at: yield* timeAfter(millis) })
      })
    )
    // Only its own row: with none, another one had it and let it go, and what this one read before is no longer true
    const renew = transaction((tx) =>
      Effect.flatMap(timeAfter(millis), (expires_at) => tx.update("lease", { name, holder }, { expires_at }))
    )
    yield* Effect.acquireRelease(take, () => Effect.ignore(transaction((tx) => tx.remove("lease", { name, holder }))))
    yield* renew.pipe(
      Effect.map((count) => count > 0),
      // There are two more before it expires
      Effect.catch((error) => Effect.as(Effect.logWarning(`the lease \`${name}\` was not renewed: ${error.message}`), true)),
      Effect.delay(millis / 3),
      Effect.repeat({ while: (isHeld) => isHeld }),
      // After a sleep longer than the lease. This one does not take it back
      Effect.andThen(Effect.logError(`the lease \`${name}\` was lost: another one took it`)),
      Effect.forkScoped
    )
    // The row says it before the next renewal. One that is not there was let go by another one that had it
    const lost = waitFor(Effect.map(row("lease", { name }), (its) => its?.holder === holder ? undefined : { its })).pipe(
      // A store that does not answer does not say who has it
      Effect.retry(Schedule.spaced("1 second")),
      // It is tried without end, so this only takes the failure out of the type
      Effect.orDie,
      Effect.flatMap(({ its }) =>
        Effect.flatMap(timeAfter(0), (now) =>
          Effect.fail(new LeaseTaken({ name, holder: its?.holder ?? "another one", until: its?.expires_at ?? now }))))
    )
    return { lost } satisfies Held
  })
