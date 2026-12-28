import { Effect } from "effect"
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"

/** A program that somebody starts again whenever it ends, as launchd does, until the test ends. */
export const runsAlways = Effect.fnUntraced(function*(
  command: string,
  args: ReadonlyArray<string>,
  { cwd, env }: { readonly cwd: string; readonly env: Readonly<Record<string, string>> }
) {
  let child: ChildProcess | undefined
  let isWanted = false
  let starts = 0
  const said: Array<string> = []
  const start = () => {
    if (!isWanted) return
    starts += 1
    child = spawn(command, args, { cwd, env, stdio: ["ignore", "ignore", "pipe"] })
    child.stderr!.setEncoding("utf8").on("data", (part: string) => said.push(part))
    child.on("exit", () => void setTimeout(start, 1000))
  }
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      isWanted = false
      child?.kill("SIGKILL")
    })
  )
  return {
    said,
    starts: () => starts,
    launch: () => {
      isWanted = true
      start()
    },
    /** `kill -9`. */
    kill: () => void child!.kill("SIGKILL")
  }
})
