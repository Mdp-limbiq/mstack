import { Effect } from "effect"
import type { DirectionRow } from "../../schema/tables/index.ts"
import type { ChangeFacts } from "../../services/stages.ts"
import type { NewMessage } from "../../services/store.ts"
import { readText } from "./kept.ts"

export const directed = Effect.fnUntraced(function*({ change: { name: change, writer } }: ChangeFacts, { by, text_path, text_sha256 }: DirectionRow) {
  const text = yield* readText({ path: text_path, sha256: text_sha256 })
  return { kind: "change.directed", from: by, to: writer, subject: change, change, body: { text } } satisfies NewMessage
})
