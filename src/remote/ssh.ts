import { Effect, Layer } from "effect"
import { spawn } from "node:child_process"
import { join } from "node:path"
import { Place } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { sha256 } from "../core/schema/hash.ts"
import { Files, Processes } from "../core/services/platform.ts"
import { FarComputer, farScript } from "../platform/ssh-hook.ts"
import type { FarRun } from "../platform/ssh-hook.ts"

// The `ssh` of this computer, with the settings and the keys that the owner has for that server. mstack reads neither.

/**
 * One connection for each server, that the first command opens and the others share. The ones that say `ServerAlive` are how
 * a connection where nothing arrives any more ends, in half a minute, with whoever was using it.
 */
const shared = [
  ["ControlMaster", "auto"],
  ["ControlPersist", "10m"],
  ["ConnectTimeout", "10"],
  ["ServerAliveInterval", "10"],
  ["ServerAliveCountMax", "2"],
  // Nobody is there to type a password
  ["BatchMode", "yes"],
  ["LogLevel", "ERROR"],
  // What the owner may have for a person who works there, and is not for a program
  ["RemoteCommand", "none"],
  ["ClearAllForwardings", "yes"],
  ["ForwardAgent", "no"],
  ["ForwardX11", "no"]
].flatMap(([name, value]) => ["-o", `${name}=${value}`])

/**
 * The name of its socket in `~/.mstack/ssh`, where every `ssh` of here runs: a socket cannot have a long path, and a home
 * may have one.
 */
const socketOf = (host: string) => sha256(host).slice(0, 16)
const through = (host: string) => ["-o", `ControlPath=${socketOf(host)}`]

/** Made before each use, because `ssh` does not make it. */
const socketsFolder = Effect.gen(function*() {
  const folder = join((yield* Place).mstackHome, "ssh")
  yield* (yield* Files).makeFolder(folder, 0o700).pipe(Effect.mapError((error) => new Unavailable({ needs: folder, says: error.why })))
  return folder
})

export const layerSsh = Layer.effect(FarComputer, Effect.gen(function*() {
  const processes = yield* Processes
  const around = yield* Effect.context<Place | Files>()
  return FarComputer.of({
    start: Effect.fnUntraced(function*(run) {
      const script = yield* Effect.try({
        try: () => farScript(run),
        catch: (error) => new Unavailable({ needs: run.program, says: (error as Error).message })
      })
      return yield* processes.start("ssh", ["-T", ...shared, ...through(run.host), "--", run.host, script], {
        cwd: yield* Effect.provideContext(socketsFolder, around),
        stdin: run.input ?? ""
      })
    })
  })
}))

/** Whether a connection was left open, that may be one where nothing arrives any more. */
export const wasOpen = Effect.fnUntraced(function*(host: string) {
  const folder = yield* socketsFolder
  return (yield* (yield* Files).info(join(folder, socketOf(host))).pipe(Effect.orElseSucceed(() => undefined))) !== undefined
})

/** Asks something of the connection that is open: `forward` or `cancel`. It says why when it does not do it. */
export const askConnection = Effect.fnUntraced(function*(host: string, what: "forward" | "cancel", local: number, remote: number) {
  const { exitCode, stderr } = yield* (yield* Processes).run(
    "ssh",
    ["-O", what, ...through(host), "-L", `127.0.0.1:${local}:127.0.0.1:${remote}`, "--", host],
    { cwd: yield* socketsFolder, timeout: "10 seconds" }
  )
  return { isDone: exitCode === 0, says: stderr.trim() }
})

/** With the terminal of this program as its own, for what asks a person there and what is typed must not be seen. */
export const atTerminal = Effect.fnUntraced(function*(run: FarRun) {
  const folder = yield* socketsFolder
  const args = ["-tt", ...shared, ...through(run.host), "--", run.host, farScript(run)]
  return yield* Effect.callback<number, Unavailable>((resume) => {
    const child = spawn("ssh", args, { cwd: folder, stdio: "inherit" })
    child.once("error", (error) => resume(Effect.fail(new Unavailable({ needs: "ssh", says: error.message }))))
    child.once("exit", (code) => resume(Effect.succeed(code ?? 255)))
    return Effect.sync(() => void child.kill())
  })
})
