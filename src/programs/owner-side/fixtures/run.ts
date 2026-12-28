import { Effect, Layer } from "effect"
import { readFileSync, writeFileSync } from "node:fs"
import { layerPlatform } from "../../../../test/support/platform.ts"
import { layerRecords, RecordFiles } from "../../../../test/support/records.ts"
import { layerMachineStore, layerStore } from "../../../../test/support/store.ts"
import { runAsProcess } from "../../../core/program/shell.ts"
import type { ShownRow } from "../../../core/schema/tables/index.ts"
import { Store } from "../../../core/services/store.ts"
import { layerAsk } from "../../../notifier/ask.ts"
import { chatFiles } from "../../../notifier/layers.ts"
import { ownerText } from "../../../owner-text/index.ts"
import answer from "../../answer.ts"
import inbox from "../../inbox.ts"
import request from "../../request.ts"

// A program of the owner's side as a real process. What it leaves is in the file `DESK`, for the next one and the test.

export interface Desk {
  readonly files: Readonly<Record<string, string>>
  readonly shown: ReadonlyArray<ShownRow>
  /** The text of each message that was sent. */
  readonly sent: ReadonlyArray<string>
}

const path = process.env["DESK"]!
const before = JSON.parse(readFileSync(path, "utf8")) as Desk

const kept = Layer.effectDiscard(Effect.gen(function*() {
  const store = yield* Store
  const { files } = yield* RecordFiles
  yield* store.transaction((tx) => Effect.forEach(before.shown, (row) => tx.insert("shown", row)))
  yield* Effect.addFinalizer(() =>
    Effect.gen(function*() {
      const shown = yield* store.rows("shown")
      const sent = yield* Effect.forEach(yield* store.rows("outbox"), ({ body_path, body_sha256 }) =>
        store.readText({ path: body_path, sha256: body_sha256 }))
      writeFileSync(path, JSON.stringify({ files: Object.fromEntries(files), shown, sent: [...before.sent, ...sent] } satisfies Desk))
    }).pipe(Effect.orDie)
  )
})).pipe(Layer.provideMerge(Layer.merge(layerStore, layerRecords({ files: before.files }))))

const layer = Layer.mergeAll(kept, layerMachineStore, layerPlatform({ home: "/home" }), ownerText("es"), chatFiles, layerAsk)
const [name, ...args] = process.argv.slice(2)
const options = { args, caller: { _tag: "Controller", tool: "claude", chat: "chat-1" } } as const
if (name === "answer") runAsProcess({ ...answer, layer }, options)
if (name === "inbox") runAsProcess({ ...inbox, layer }, options)
if (name === "request") runAsProcess({ ...request, layer }, options)
