import { Effect } from "effect"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import { layerSystem } from "../../src/platform/layer.ts"
import type { Result, Trial } from "./trials.ts"

/** Reads what the owner typed, runs the trial and says how it ended. 1: it has to be looked at before going on. */
export const runTrial = <E>(trial: (given: Trial) => Effect.Effect<Result, E, any>) => {
  const { values } = parseArgs({
    options: {
      home: { type: "string" },
      account: { type: "string" },
      model: { type: "string" },
      reviewer: { type: "string" },
      effort: { type: "string", default: "medium" },
      hours: { type: "string", default: "8" },
      minutes: { type: "string", default: "90" }
    }
  })
  const { account, effort, home, model, reviewer } = values
  const hours = Number(values.hours)
  const minutes = Number(values.minutes)
  if (home === undefined || account === undefined || model === undefined || !(hours > 0) || !(minutes > 0)) {
    console.error(
      "Usage: node <this file> --home <folder> --account <id> --model <model> [--effort <effort>] [--hours <hours of the night>] " +
        "[--reviewer <model of the reviewer of the first change>] [--minutes <the most that the first change may last>]"
    )
    process.exit(2)
  }
  const work = trial({ home: resolve(home), account, model, effort, hours, minutes, ...(reviewer === undefined ? {} : { reviewer }) }).pipe(Effect.provide(layerSystem)) as Effect.Effect<Result, unknown>
  // What a trial started ends with it, also when the owner stops it, closes the terminal, or nobody reads it any more. A
  // second signal does not cut that short
  const stopped = new AbortController()
  const stop = () => {
    if (stopped.signal.aborted) return
    stopped.abort()
    console.error("Stopping what was started")
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop)
  process.stdout.on("error", stop)
  Effect.runPromise(work, { signal: stopped.signal }).then(({ isGood, lines }) => {
    console.log([...lines, isGood ? "GOOD" : "NOT GOOD"].join("\n"))
    process.exit(isGood ? 0 : 1)
  }, (error: unknown) => {
    console.error(error)
    process.exit(3)
  })
}
