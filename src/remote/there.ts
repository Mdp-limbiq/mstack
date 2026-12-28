import { Data, Effect, Schema, Stream } from "effect"
import { callerVariable } from "../core/program/caller.ts"
import { ExitCode, Unavailable } from "../core/schema/errors.ts"
import type { RemoteOutput } from "../core/services/remote.ts"
import { FarComputer, noConnection } from "../platform/ssh-hook.ts"
import type { FarRun } from "../platform/ssh-hook.ts"
import { checkRelease, thisRelease } from "./release.ts"

// One run of `mstack` on a server, that is the one that a person finds there by its name.

/** There was no connection, or it broke. `began`: the program may have started, and nothing is known of what it did. */
export class Cut extends Data.TaggedError("Cut")<{ readonly host: string; readonly says: string; readonly began: boolean }> {}

/**
 * The connection works, and the program ended there with no result: somebody killed it, the memory ran out, or it is
 * broken. What it did before that is not known.
 */
export class Broke extends Data.TaggedError("Broke")<{ readonly host: string; readonly says: string }> {
  override get message() {
    return this.says
  }
}

export const brokeAt = ({ host, says }: Pick<Broke, "host" | "says">) => new Unavailable({ needs: `mstack in ${host}`, says })

/** For a command that writes. */
export const notKnown = "It is not known whether it was done"

export const noConnectionTo = ({ host, says }: Cut) =>
  new Unavailable({ needs: host, says: `there is no connection with it${says === "" ? "" : `: ${says}`}` })

export interface Sent {
  readonly host: string
  readonly program: string
  readonly args: ReadonlyArray<string>
  /** As `writeCaller` says it. */
  readonly caller: string
  readonly timeZone: string
  readonly input?: Uint8Array | undefined
}

const mark = "mstack-there"

/**
 * It says its version before anything else, on both outputs, and with another release it does nothing. The line is also what
 * tells apart what the program says from what `ssh` and the shell of that user print before it. The shell stays until the
 * program ends: a program that is killed in its place gives the 255 of `ssh`, as when the connection breaks.
 */
const script = [
  "its=$(mstack --version </dev/null) || exit 127",
  "echo \"$0 $its\"; echo \"$0 $its\" >&2",
  "case $its in \"mstack $1.\"*) shift; mstack \"$@\"; exit $?;; esac",
  "exit 3"
].join("\n")

const farRun = ({ args, caller, host, input, program, timeZone }: Sent): FarRun => ({
  host,
  // `--project` says which one it is. In its folder, one that was moved would look like a refusal of the shell
  folder: "/",
  program: "sh",
  args: ["-c", script, mark, thisRelease, program, ...args],
  env: { TZ: timeZone, [callerVariable]: caller },
  ...(input === undefined ? {} : { input })
})

/** The same, with no line before what the program says, because it is a person who reads it. */
export const farRunAtTerminal = (sent: Sent): FarRun => ({ ...farRun(sent), args: ["-c", "mstack \"$@\"; exit $?", mark, sent.program, ...sent.args] })

/** What arrives in one output, less all that comes before the mark. */
const afterMark = () => {
  let before = Buffer.alloc(0)
  let version: string | undefined
  return {
    take: (bytes: Uint8Array): Uint8Array => {
      if (version !== undefined) return bytes
      before = Buffer.concat([before, bytes])
      const text = before.toString("latin1")
      const found = new RegExp(`(?:^|\\n)${mark} mstack (\\S+)\\n`).exec(text)
      if (found === null) return new Uint8Array()
      version = found[1]!
      const rest = before.subarray(found.index + found[0].length)
      before = before.subarray(0, found.index)
      return rest
    },
    before: () => before.toString("utf8").trim(),
    version: () => version
  }
}

/** A shell says so of a program that a signal ended. */
export const howItEnded = (code: number) => code > 128 ? `was killed there (signal ${code - 128})` : `ended there with ${code}`

const lastLine = (text: string) => text.trim().split("\n").at(-1)!.trim()
export const isExitCode = Schema.is(ExitCode)

const notThere = (host: string, said: string) =>
  new Unavailable({
    needs: `mstack in ${host}`,
    says: `\`ssh ${host} mstack --version\` has to work${said === "" ? "" : `, and it says: ${said}`}. What ssh runs there finds only the programs of a short PATH: a link to mstack and to node in /usr/local/bin is enough`
  })

/** Nothing is given until the program started there. The last one is its end, or it fails. */
export const runThere = (sent: Sent): Stream.Stream<RemoteOutput, Broke | Cut | Unavailable, FarComputer> =>
  Stream.unwrap(Effect.gen(function*() {
    const { host } = sent
    const { exitCode, stderr, stdout } = yield* (yield* FarComputer).start(farRun(sent))
    const [out, err] = [afterMark(), afterMark()]
    let last = ""
    const outs = stdout.pipe(Stream.map((bytes): RemoteOutput => ({ _tag: "Out", bytes: out.take(bytes) })))
    const errs = stderr.pipe(Stream.map((bytes): RemoteOutput => {
      const its = err.take(bytes)
      last = lastLine(Buffer.from(its).toString("utf8")) || last
      return { _tag: "Err", bytes: its }
    }))
    const end = Effect.gen(function*() {
      const code = yield* exitCode
      const version = out.version() ?? err.version()
      if (version !== undefined) yield* checkRelease(host, version)
      if (code === noConnection) return yield* new Cut({ host, says: version === undefined ? lastLine(err.before()) : last, began: version !== undefined })
      if (version === undefined) return yield* notThere(host, lastLine(err.before()))
      if (isExitCode(code)) return { _tag: "End", code } satisfies RemoteOutput
      return yield* new Broke({ host, says: `\`mstack ${sent.program}\` ${howItEnded(code)}${last === "" || code > 128 ? "" : `: ${last}`}` })
    })
    return Stream.concat(
      Stream.merge(outs, errs).pipe(Stream.filter((one) => one._tag === "End" || one.bytes.length > 0)),
      Stream.fromEffect(end)
    )
  }))
