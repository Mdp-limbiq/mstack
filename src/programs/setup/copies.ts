import { Effect, Schedule } from "effect"
import { dirname, join } from "node:path"
import { backup, DatabaseSync } from "node:sqlite"
import { Place } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files } from "../../core/services/platform.ts"
import type { Copy } from "./receipt.ts"

// The stores as they were before an upgrade. They are read here and not through `Store`, that would bring them to the
// last version as it opens them.

export const storeOf = (project: string) => join(project, ".mstack", "state", "state.db")

const failed = (path: string) => (error: unknown) => new Unavailable({ needs: path, says: (error as Error).message })
export const openStore = (path: string, readOnly: boolean) =>
  Effect.acquireRelease(
    Effect.try({ try: () => new DatabaseSync(path, { readOnly, timeout: 2000 }), catch: failed(path) }),
    (db) => Effect.sync(() => db.close())
  )
const versionIn = (db: DatabaseSync) => Number((db.prepare("PRAGMA user_version").get() as { readonly user_version: number }).user_version)

const pages = (from: DatabaseSync, to: string, of: string) =>
  Effect.tryPromise({ try: () => backup(from, to), catch: failed(of) }).pipe(
    // The one of Node 26.8 never ends over a store that is there. That Node is refused, and this is for the next one like it
    Effect.timeoutOrElse({ duration: "5 minutes", orElse: () => Effect.fail(new Unavailable({ needs: of, says: "SQLite did not end its copy in five minutes" })) })
  )

const copyOne = Effect.fnUntraced(function*(store: string, copy: string) {
  const db = yield* openStore(store, true)
  yield* (yield* Files).makeFolder(dirname(copy), 0o700)
  const at = new Date().toISOString()
  yield* pages(db, copy, store)
  return { store, copy, version: versionIn(db), at } satisfies Copy
}, Effect.scoped)

const isThere = Effect.fnUntraced(function*(path: string) {
  return (yield* (yield* Files).info(path)) !== undefined
})
const versionOf = (path: string) => Effect.scoped(Effect.map(openStore(path, true), versionIn))

/** The store has another version than the copy, so the release that made the copy does not open it. */
export const isChanged = Effect.fnUntraced(function*({ store, version }: Copy) {
  return (yield* isThere(store)) && (yield* versionOf(store)) !== version
})

/**
 * Copies the stores of now, of the computer and of each project, and gives what to go back to. One that has none yet is left
 * out. `before`: the copies of an upgrade that was cut. Where it had changed the version of a store already, its copy is the
 * only one that the release of before can open, and the one of now is made all the same.
 */
export const copyStores = Effect.fnUntraced(function*(name: string, projects: ReadonlyArray<{ readonly name: string; readonly path: string }>, before: ReadonlyArray<Copy>) {
  const { mstackHome } = yield* Place
  const folder = join(mstackHome, "upgrades", name)
  const all = [
    { store: join(mstackHome, "machine.db"), copy: join(folder, "machine.db") },
    // Apart: a project may be called `machine`
    ...projects.map((one) => ({ store: storeOf(one.path), copy: join(folder, "projects", `${one.name}.db`) }))
  ]
  const there = yield* Effect.filter(all, ({ store }) => isThere(store))
  const copies = yield* Effect.forEach(there, ({ copy, store }) =>
    Effect.gen(function*() {
      const now = yield* copyOne(store, copy)
      const older = before.find((one) => one.store === store)
      return older !== undefined && now.version !== older.version && (yield* isThere(older.copy)) ? older : now
    }))
  return { folder, copies }
})

/** A store that was replaced by its copy. */
export interface Replaced {
  readonly store: string
  /** When the copy was made. */
  readonly at: string
  /** Where it is as it was a moment before. */
  readonly aside: string
}

/**
 * Puts a copy back where the release that came had changed the version, and keeps beside it what it replaces: somebody may
 * have worked in it. The pages go in the same file, in one transaction, so whoever has it open sees a change like any other.
 */
export const putBack = Effect.fnUntraced(function*(one: Copy) {
  if (!(yield* isChanged(one))) return undefined
  const { at, copy, store } = one
  const { copy: aside } = yield* copyOne(store, copy.replace(/\.db$/, `.replaced-${new Date().toISOString().replace(/[:.]/g, "-")}.db`))
  const db = yield* openStore(copy, true)
  yield* pages(db, store, store).pipe(Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 10 }))
  return { store, at, aside } satisfies Replaced
}, Effect.scoped)
