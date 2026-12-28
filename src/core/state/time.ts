import { Clock, Effect } from "effect"
import { Time } from "../schema/ids.ts"

/** The hour that it will be, or that it was, as every column has it. */
export const timeAfter = (millis: number) =>
  Effect.map(Clock.currentTimeMillis, (now) => Time.make(new Date(now + millis).toISOString()))
