import { Effect } from "effect"
import { parseArgs } from "node:util"
import { layerSystem } from "../../src/platform/layer.ts"
import type { Result } from "../live/trials.ts"
import { tryChaos } from "./try.ts"

// node test/chaos/run.ts --changes 100 --seed 7
// node test/chaos/run.ts --changes 5 --only-dsh
//   The short one: only dsh and the supervisor die, every few seconds, and also while they start.
// Ends in GOOD or NOT GOOD. One that is not good leaves its whole computer in build/kept/<date and hour>-seed-<seed>, or
// where --keep says, and prints where: also when it is given up, breaks, or is stopped with a signal. Nothing deletes it.
// After a `kill -9` of this program nobody can move it: it stays in `build/worlds/mstack world <id>`, as it was, with the
// programs that it had running. The same seed kills in the same order, though the computer is never the same twice.

const { values } = parseArgs({
  options: {
    changes: { type: "string", default: "100" },
    seed: { type: "string", default: String(Date.now() % 1_000_000) },
    "only-dsh": { type: "boolean", default: false },
    minutes: { type: "string", default: "15" },
    keep: { type: "string" }
  }
})
const [changes, seed, minutes] = [Number(values.changes), Number(values.seed), Number(values.minutes)]
if (!Number.isInteger(changes) || changes < 1 || changes > 800 || !Number.isInteger(seed) || !(minutes > 0)) {
  console.error("Usage: node test/chaos/run.ts [--changes <1 to 800>] [--seed <number>] [--only-dsh] [--minutes <with nothing done, before it is given up>] [--keep <folder, for what is left when it is not good, in the place of build/kept>]")
  process.exit(2)
}
const print = (text: string) => Effect.sync(() => console.log(`${new Date().toISOString().slice(11, 19)} ${text}`))
let folder: string | undefined
const stopped = new AbortController()
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => stopped.abort())
const work = tryChaos({ changes, seed, minutesOfNothing: minutes, onlyDsh: values["only-dsh"], print, keep: values.keep, kept: (its) => void (folder = its) }).pipe(Effect.provide(layerSystem)) as Effect.Effect<Result, unknown>
const where = () => folder === undefined ? [] : [`all of it is in ${folder}`]
Effect.runPromise(work, { signal: stopped.signal }).then(({ isGood, lines }) => {
  console.log([...lines, ...where(), isGood ? "GOOD" : "NOT GOOD"].join("\n"))
  process.exit(isGood ? 0 : 1)
}, (error: unknown) => {
  console.error(error)
  console.log([`seed ${seed}`, ...where(), "NOT GOOD"].join("\n"))
  process.exit(3)
})
