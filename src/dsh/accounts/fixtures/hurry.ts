import { vi } from "@effect/vitest"
import { Effect } from "effect"

/** Each look at the hour is half a minute after the one before, and dsh looks each time that it finds the lock. */
export const hurry = Effect.suspend(() => {
  let at = Date.now()
  return Effect.acquireRelease(Effect.sync(() => vi.spyOn(Date, "now").mockImplementation(() => at += 31_000)), (hour) => Effect.sync(() => hour.mockRestore()))
})
