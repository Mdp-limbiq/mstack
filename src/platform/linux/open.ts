import { Effect } from "effect"
import { isAbsolute } from "node:path"
import { Unavailable } from "../../core/schema/errors.ts"
import { Processes } from "../../core/services/platform.ts"

export type Screen = Readonly<Record<string, string | undefined>>

/**
 * Only what the system takes for a page or a file, and never for an option of its own. The browser may be the same program
 * that was called, and then it does not end until somebody closes it: one that goes on after a moment did open it.
 */
export const open = Effect.fnUntraced(function*(target: string, screen: Screen) {
  if (!isAbsolute(target) && !/^(https?|file):\/\//.test(target)) {
    return yield* new Unavailable({ needs: target, says: "it is not a page or the whole path of a file" })
  }
  if (!screen["DISPLAY"] && !screen["WAYLAND_DISPLAY"]) {
    return yield* new Unavailable({ needs: "a screen", says: `this computer has none here. Open ${target} in another one` })
  }
  const code = yield* Effect.scoped(Effect.gen(function*() {
    const { exitCode } = yield* (yield* Processes).start("xdg-open", [target], { outlives: true })
    return yield* Effect.timeoutOrElse(exitCode, { duration: "5 seconds", orElse: () => Effect.succeed(0) })
  }))
  if (code !== 0) return yield* new Unavailable({ needs: target, says: `\`xdg-open\` ended with ${code}` })
})
