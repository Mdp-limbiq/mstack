import { Cause, Clock, Effect } from "effect"
import { raiseFlag } from "../../../core/duties/state/raise-flag.ts"
import { Files } from "../../../core/services/platform.ts"
import { Store } from "../../../core/services/store.ts"
import { tellOwner } from "../../../core/duties/state/tell-owner.ts"
import { textsForOwner } from "../owner.ts"
import { withDefaults } from "../settings.ts"
import { countEnds, downtime } from "../restarts.ts"
import { modeWanted, tellMode } from "../wanted.ts"
import { settings } from "../../../core/settings.ts"
import { logOf, oneLife } from "./one-life.ts"

const flagDown = Effect.fnUntraced(function*(project: string, why: string, since: number) {
  const files = yield* Files
  const said = yield* files.tail(logOf(project), (yield* settings).kept.service_log_lines).pipe(Effect.catch(() => Effect.succeed("")))
  const { restart_failures, restart_window_minutes, restart_pause_minutes } = (yield* settings).duties
  yield* raiseFlag(yield* Store, {
    facts: ["dsh", new Date(since).toISOString()],
    subject: "dsh",
    text: `dsh ended ${restart_failures} times in ${restart_window_minutes} minutes, and it is left down for ${restart_pause_minutes} minutes. Nobody works meanwhile. The last time, ${why}. The end of ${logOf(project)}:\n\n${said}`
  })
  yield* tellOwner({
    kind: "stopped", name: "dsh", since,
    ...(yield* textsForOwner).serviceDown({ service: "dsh", failures: restart_failures, window: restart_window_minutes, pause: restart_pause_minutes })
  })
})

/** Until the pause ends or it is asked to stop. With dsh down nobody works, so who asks for a pause has it at once. */
const stayDown = Effect.gen(function*() {
  const downFor = downtime((yield* settings).duties)
  const from = yield* Clock.currentTimeMillis
  while ((yield* Clock.currentTimeMillis) - from < downFor) {
    const wanted = yield* modeWanted
    yield* tellMode(wanted)
    if (wanted === "stop") return
    yield* Effect.sleep("1 second")
  }
})

/** Ends only when it is asked to stop. */
export const keepAlive = Effect.fnUntraced(function*(project: string) {
  const stoppedSince = countEnds()
  while ((yield* modeWanted) !== "stop") {
    // Report a bad file even if this dsh stays up. It may be corrected before dsh ends.
    yield* settings
    const why = yield* oneLife(project).pipe(
      Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.succeed(Cause.pretty(cause)))
    )
    // Unless somebody asked it to go on while it ended
    if (why === undefined) continue
    yield* Effect.logError(`dsh starts again: ${why}`)
    const { duties } = yield* settings
    const since = stoppedSince(yield* Clock.currentTimeMillis, duties)
    if (since === undefined) {
      yield* Effect.sleep(duties.restart_seconds * 1000)
      continue
    }
    yield* flagDown(project, why, since).pipe(Effect.catch((error) => Effect.logError(`nobody was told that dsh is down: ${error.message}`)))
    yield* stayDown
  }
}, withDefaults)
