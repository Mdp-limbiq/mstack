import { Clock, Effect } from "effect"
import { priorities } from "../schema/duties.ts"
import { Unavailable } from "../schema/errors.ts"
import { Records } from "../services/records.ts"
import { MachineStore, Store } from "../services/store.ts"
import type { Computer } from "./computer.ts"
import { forChange } from "./fits.ts"
import type { Held } from "./fits.ts"
import type { FreeDead } from "./here.ts"
import { thisProject } from "./here.ts"
import { enter, leave, readLine, waitName } from "./line.ts"
import { limits } from "./rules.ts"
import { weightOf } from "./weight.ts"

/** How many changes are open, and whether the owner wants no more. */
const openNow = Effect.gen(function*() {
  const { limits: { open_changes: most } } = (yield* (yield* Records).get("project")).value.header
  const open = (yield* (yield* Store).rows("change", { state: { in: ["opening", "open"] } })).length
  const limit: Held | undefined = most === "none" || open < most ? undefined : { waits_for: "limit", says: `the owner wants ${most} open changes at most` }
  return { open, limit }
}).pipe(Effect.mapError((error) => new Unavailable({ needs: "the limits of the project", says: error.message })))

/**
 * Whether one more change fits. While a turn of this project waits for a place, the turns of another change would only wait
 * behind it. What does not fit is said in the line, for `status`, and holds nobody there.
 */
export const roomForChange = (computer: Computer, freeDead: FreeDead) =>
  Effect.gen(function*() {
    const machine = yield* MachineStore
    const project = yield* thisProject
    const { limit, open } = yield* openNow
    // When nobody asks for a place, this is all that looks
    yield* freeDead
    const memory = yield* computer.memory
    const rules = yield* limits
    const weight = yield* weightOf("check", rules)
    const name = waitName({ purpose: "change", account: null, project }, "next")

    const why = (line: Effect.Success<ReturnType<typeof readLine>>): Held | undefined => {
      const turn = line.waiting.find((one) => one.project === project && one.purpose === "session")
      return limit ?? forChange(line, memory, { weight, ofSession: rules.session_mib, open }, rules) ??
        (turn === undefined ? undefined : { waits_for: turn.waits_for, says: `a turn of this project waits before it: ${turn.says}` })
    }
    const seen = yield* readLine(machine, yield* Clock.currentTimeMillis)
    if (why(seen) === undefined && !seen.waiting.some((one) => one.name === name)) return true
    return yield* machine.transaction((tx) =>
      Effect.gen(function*() {
        const line = yield* readLine(tx, Date.parse(tx.at))
        const held = why(line)
        if (held === undefined) yield* leave(tx, line, name)
        else yield* enter(tx, line, name, { class: priorities.newWork, weight, since: line.waiting.find((one) => one.name === name)?.since ?? tx.at, ...held }, rules)
        return held === undefined
      })
    )
  })
