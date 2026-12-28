import { Effect } from "effect"
import { spawn } from "node:child_process"
import { Unavailable } from "../core/schema/errors.ts"

/**
 * Runs a small program of the system and gives what it printed. It is under `Processes`, which needs `ps` to know its
 * own children, so it has no group, no limit of time and no marker.
 */
export const capture = (
  program: string,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {}
): Effect.Effect<{ readonly exitCode: number; readonly stdout: string }, Unavailable> =>
  Effect.callback((resume) => {
    const child = spawn(program, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"] })
    const parts: Array<Buffer> = []
    child.stdout.on("data", (part: Buffer) => parts.push(part))
    child.once("error", (error) => resume(Effect.fail(new Unavailable({ needs: program, says: error.message }))))
    child.once("close", (code) =>
      resume(Effect.succeed({ exitCode: code ?? 1, stdout: Buffer.concat(parts).toString("utf8") })))
    return Effect.sync(() => {
      child.kill("SIGKILL")
    })
  })
