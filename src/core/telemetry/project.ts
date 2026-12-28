import { Effect } from "effect"
import { randomBytes } from "node:crypto"
import { Place } from "../program/place.ts"
import { projectHash, Salt } from "../schema/telemetry.ts"
import { MachineStore } from "../services/store.ts"

const name = "project"

/** Made by the first digest of this computer. Whoever has it could find the project of a hash, so nothing prints it. */
const saltOf = Effect.gen(function*() {
  const store = yield* MachineStore
  const kept = yield* store.row("salt", { name })
  if (kept !== undefined) return kept.value
  return yield* store.transaction((tx) =>
    Effect.gen(function*() {
      // Another digest may have made it meanwhile
      const before = yield* tx.row("salt", { name })
      if (before !== undefined) return before.value
      const value = Salt.make(randomBytes(32).toString("hex"))
      yield* tx.insert("salt", { name, value, at: tx.at })
      return value
    }))
})

/** What a digest calls the project of this call. */
export const hashOfProject = Effect.gen(function*() {
  const { path } = yield* (yield* Place).project
  return projectHash(yield* saltOf, path)
})
