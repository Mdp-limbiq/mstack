import { Effect } from "effect"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files } from "../../core/services/platform.ts"

// What becomes of the store that was there. It is never deleted: it is copied or moved to `.mstack/state/before/<hour>/`,
// and `cleanup` takes it away when it is old.

export const beforeFolder = (state: string) => join(state, "before")

const stateFiles = ["state.db", "state.db-wal", "state.db-shm"]

/** Of SQLite: the file is broken, or it is not a store. Any other one says nothing of what is in the file. */
const broken = new Set([11, 26])

/** `damaged` only when SQLite says it. One that is locked, or that cannot be read now, is not taken away. */
export const howIsIt = Effect.fnUntraced(function*(state: string) {
  const path = join(state, "state.db")
  if ((yield* (yield* Files).info(path)) === undefined) return "none" as const
  return yield* Effect.try({
    try: () => {
      // Only to read: one that may write puts the last writes in the broken file when it closes, and takes theirs away
      const db = new DatabaseSync(path, { timeout: 2000, readOnly: true })
      try {
        const rows = db.prepare("PRAGMA quick_check").all() as unknown as ReadonlyArray<{ readonly quick_check: string }>
        return rows.every(({ quick_check }) => quick_check === "ok") ? "whole" as const : "damaged" as const
      } finally {
        db.close()
      }
    },
    catch: (error) => error as Error & { readonly errcode?: number }
  }).pipe(
    Effect.catch((error) =>
      // The low byte is the error, and the rest says which one of its kind
      error.errcode !== undefined && broken.has(error.errcode & 0xff)
        ? Effect.succeed("damaged" as const)
        : Effect.fail(new Unavailable({ needs: path, says: error.message })))
  )
})

/**
 * Its three files go together: the last writes may be in the second one. The first one says whether there is a store, so it
 * goes when the others are there already: who is killed before that does it again, and who is killed after it left nothing.
 */
export const putAside = Effect.fnUntraced(function*(state: string, to: string) {
  const files = yield* Files
  const there = yield* Effect.filter(stateFiles, (name) => Effect.map(files.info(join(state, name)), (info) => info !== undefined))
  if (there.length === 0) return
  yield* files.makeFolder(to, 0o700)
  const [store, others] = [there.filter((name) => name === "state.db"), there.filter((name) => name !== "state.db")]
  for (const name of others) yield* files.write(join(to, name), yield* files.readBytes(join(state, name)))
  for (const name of store) yield* files.rename(join(state, name), join(to, name))
  for (const name of others) yield* files.remove(join(state, name))
})
