import { Effect, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { Uuid } from "../../core/schema/ids.ts"
import { Programs } from "../roles/programs.ts"
import type { Host } from "./host.ts"

/** A program of mstack as the supervisor, for what it does and not for what it answers. */
export const runProgram = Effect.fnUntraced(function*(name: string, given: Readonly<Record<string, unknown>>) {
  const program = yield* (yield* Programs).load(name)
  const its = program.run("only", given, { caller: { _tag: "Supervisor" }, requestId: Uuid.make(randomUUID()) })
  yield* (Stream.isStream(its) ? Stream.runDrain(its) : its) as Effect.Effect<unknown, Error, Host>
})
