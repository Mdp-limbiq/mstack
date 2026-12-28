import { Effect } from "effect"
import { join } from "node:path"
import { Processes } from "../../services/platform.ts"
import { Shop } from "./shop.ts"

// A pipe with a name, so that a test knows that a program got to a point, or holds it there. Nobody looks at a clock.

export const makeSignal = Effect.fnUntraced(function*(name: string) {
  const path = join((yield* Shop).root, name)
  const processes = yield* Processes
  yield* processes.run("mkfifo", [path])
  return {
    /** For the shell of the program: it says it, and goes on when somebody has heard it. */
    say: `echo here > '${path}'`,
    /** For the shell of the program: it goes on when somebody says it. */
    hear: `cat '${path}' > /dev/null`,
    heard: Effect.asVoid(processes.run("cat", [path])),
    said: Effect.asVoid(processes.run("sh", ["-c", `echo go > "$0"`, path]))
  }
})
