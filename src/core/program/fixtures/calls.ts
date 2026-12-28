import { Effect, Layer } from "effect"
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { Unavailable } from "../../schema/errors.ts"
import { CallLog } from "../../services/call-log.ts"
import type { KeptCall } from "../../services/call-log.ts"
import { Place } from "../place.ts"

// The calls in a file of NDJSON, for the tests that run a program as a process. `broken` is a store that does not open.

export default Layer.effect(CallLog, Effect.gen(function*() {
  const file = (yield* Place).env["SAMPLE_CALLS"]
  if (file === undefined || file === "broken") return yield* new Unavailable({ needs: "the store", says: "it does not open" })
  const add = (kind: string, call: object) => Effect.sync(() => appendFileSync(file, `${JSON.stringify({ kind, ...call })}\n`))
  return {
    find: (id) =>
      Effect.sync(() =>
        (existsSync(file) ? readFileSync(file, "utf8") : "").split("\n").filter((line) => line !== "")
          .map((line) => JSON.parse(line) as KeptCall & { readonly kind: string; readonly output: string })
          .find((call) => call.kind === "keep" && call.request_id === id)
      ),
    keep: (call) => add("keep", call),
    end: (call) => add("end", call)
  }
}))
