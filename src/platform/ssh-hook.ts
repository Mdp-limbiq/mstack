import { Context, Effect, Layer, Stream } from "effect"
import type { Scope } from "effect"
import { Unavailable } from "../core/schema/errors.ts"
import { Processes } from "../core/services/platform.ts"

/** One program on another computer. Nothing here knows what mstack is: `src/remote` (C3) says what to run. */
export interface FarRun {
  readonly host: string
  /** A folder of the other computer. */
  readonly folder: string
  readonly program: string
  readonly args: ReadonlyArray<string>
  /** Only what is not a secret: other users of that computer can see it. */
  readonly env?: Readonly<Record<string, string>>
  /** Standard input, byte for byte. Without it, standard input is closed. */
  readonly input?: Uint8Array
}

export interface FarProcess {
  readonly stdout: Stream.Stream<Uint8Array, Unavailable>
  readonly stderr: Stream.Stream<Uint8Array, Unavailable>
  /** The code of the program, as it is. `noConnection` when there was none, and then nothing is known. */
  readonly exitCode: Effect.Effect<number, Unavailable>
}

/** What `ssh` ends with when it could not connect or the connection broke. No program of mstack ends with it. */
export const noConnection = 255

/** The place where C3 puts `ssh`, with its one connection for each host. Closing the scope ends the program there. */
export class FarComputer extends Context.Service<FarComputer, {
  readonly start: (run: FarRun) => Effect.Effect<FarProcess, Unavailable, Scope.Scope>
}>()("mstack/FarComputer") {}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/**
 * `ssh` joins its arguments with spaces and gives them to the shell of the other side, so what it gets has to be one
 * text where each part is quoted. This is that text. It goes inside another `sh`, because the shell of the user there
 * may not be one that understands `cd … && exec …`.
 */
export const farScript = ({ args, env = {}, folder, program }: FarRun) => {
  const settings = Object.entries(env).map(([name, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`"${name}" is not the name of a variable`)
    return `${name}=${quoted(value)}`
  })
  const words = [...(settings.length === 0 ? [] : ["env", ...settings]), ...[program, ...args].map(quoted)]
  return `exec sh -c ${quoted(`cd ${quoted(folder)} && exec ${words.join(" ")}`)}`
}

/**
 * Another computer that is this one: the same text goes through `sh`, as it would after `ssh`. `isConnected` is what a
 * test uses to cut the connection: false before it starts gives `noConnection`.
 */
export const layerSameComputer = (options: { readonly isConnected?: () => boolean } = {}) =>
  Layer.effect(FarComputer, Effect.gen(function*() {
    const processes = yield* Processes
    return FarComputer.of({
      start: Effect.fnUntraced(function*(run) {
        if (options.isConnected?.() === false) {
          return { stdout: Stream.empty, stderr: Stream.empty, exitCode: Effect.succeed(noConnection) }
        }
        const script = yield* Effect.try({
          try: () => farScript(run),
          catch: (error) => new Unavailable({ needs: run.program, says: (error as Error).message })
        })
        const { exitCode, stderr, stdout } = yield* processes.start("sh", ["-c", script], {
          cwd: "/",
          stdin: run.input ?? ""
        })
        return { stdout, stderr, exitCode }
      })
    })
  }))
