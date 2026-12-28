import { Effect } from "effect"
import type { SqlClient } from "effect/sql"
import { join } from "node:path"
import { Unavailable } from "../schema/errors.ts"
import { sha256 } from "../schema/hash.ts"
import { FileFailed, Files } from "../services/platform.ts"
import type { KeptText, ProjectStore } from "../services/store.ts"
import { sqlAsUnavailable } from "./failed.ts"
import { againIfLocked } from "./open.ts"

interface Needs {
  readonly state: string
  readonly path: string
  readonly sql: SqlClient.SqlClient
  /** Fails inside a transaction. */
  readonly outside: Effect.Effect<void, Unavailable>
}

const nameOf = (text: string): KeptText => ({ path: `texts/${sha256(text)}`, sha256: sha256(text) })

/**
 * The large texts, in `.mstack/state/texts/`, each with its hash for a name. A path is from `.mstack/state/`. Writing a file
 * waits, and nothing waits inside a transaction, so the text of a message goes in `unwritten_text` with its row, and to its
 * file after the commit. Who is killed between the two leaves it there, and the next one that opens the store writes it.
 */
export const textsIn = ({ outside, path, sql, state }: Needs) =>
  Effect.map(Files, (files) => {
    const asUnavailable = sqlAsUnavailable(path)

    // Written again when it is there, so that its date is of now: `cleanup` removes the old ones that no row names
    const write = Effect.fnUntraced(function*(text: string) {
      const kept = nameOf(text)
      yield* files.write(join(state, kept.path), text)
      return kept
    })

    const keepText: ProjectStore["keepText"] = (text) =>
      outside.pipe(
        Effect.mapError(({ says }) => new FileFailed({ path: join(state, nameOf(text).path), reason: "Other", why: says })),
        Effect.andThen(write(text))
      )

    const unwritten = (hash: string) =>
      Effect.map(sql<{ text: string }>`select text from unwritten_text where sha256 = ${hash}`, ([row]) => row?.text).pipe(asUnavailable)

    /** Also inside a transaction. */
    const readKept: ProjectStore["readText"] = Effect.fnUntraced(function*(kept) {
      const file = join(state, kept.path)
      const text = yield* files.read(file).pipe(
        Effect.catchIf((error) => error.reason === "NotFound", () =>
          Effect.flatMap(unwritten(kept.sha256), (found) =>
            // Its file may have been written since it was looked for
            found === undefined ? files.read(file) : Effect.succeed(found)))
      )
      if (sha256(text) === kept.sha256) return text
      return yield* new Unavailable({ needs: file, says: "it is not the text that was kept" })
    })

    const readText: ProjectStore["readText"] = (kept) => Effect.andThen(outside, readKept(kept))

    /** Inside a transaction. */
    const leave = (text: string) => {
      const kept = nameOf(text)
      return Effect.as(sql`insert into unwritten_text ${sql.insert({ sha256: kept.sha256, text })} on conflict do nothing`, kept).pipe(asUnavailable)
    }

    /** After the transaction. What it did is done, so a file that cannot be written does not make it fail. */
    const writeLeft = (texts: Iterable<string>) =>
      Effect.forEach(texts, (text) =>
        Effect.andThen(write(text), againIfLocked(sql`delete from unwritten_text where sha256 = ${sha256(text)}`)).pipe(
          Effect.catch((error) => Effect.logWarning(`a text stays in the store until its file can be written: ${error.message}`))
        ), { discard: true })

    const writeAllLeft = sql<{ text: string }>`select text from unwritten_text`.pipe(
      asUnavailable,
      Effect.flatMap((rows) => writeLeft(rows.map(({ text }) => text)))
    )

    return { keepText, leave, readKept, readText, writeAllLeft, writeLeft }
  })
