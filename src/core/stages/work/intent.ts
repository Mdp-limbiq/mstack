import { Effect, Schema } from "effect"
import { Unavailable } from "../../schema/errors.ts"
import type { IntentRow } from "../../schema/tables/index.ts"
import type { ProjectWrites } from "../../services/store.ts"

export const dataOf = <S extends Schema.Codec<unknown, unknown>>(schema: S, { data, id }: IntentRow) =>
  Schema.decodeUnknownEffect(schema)(data).pipe(
    Effect.mapError((error) => new Unavailable({ needs: `the intent ${id}`, says: error.message })),
    Effect.map((value) => value as S["Type"])
  )

/** False when somebody finished it already, so its messages are written once. */
export const isUnfinished = (tx: ProjectWrites, id: IntentRow["id"]) => Effect.map(tx.row("intent", { id, done_at: null }), (row) => row !== undefined)
