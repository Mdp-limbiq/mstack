import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Files, Processes } from "../../../src/core/services/platform.ts"
import { endBoards } from "../../../src/dsh/supervisor/board-left.ts"
import { prepareDsh } from "../../path/dsh.ts"
import type { World } from "../../support/world.ts"
import type { Step } from "./inside.ts"
import type { Line, Listed } from "./lines.ts"
import { patchOf } from "./rows.ts"
import type { Rows } from "./rows.ts"

// The real dsh with the profile of mstack and the rows of the trial, that is killed as a crash does.

const guard = join(import.meta.dirname, "net-guard.mjs")

export interface TrialDsh {
  /** Undefined: the profile of mstack as it is. */
  readonly rows?: Rows
  /** What runs in the place of the supervisor. Without it, the whole supervisor of mstack. */
  readonly step?: Step
}

const readLines = <A>(file: string): ReadonlyArray<A> => {
  // The last one may be half written
  const text = readFileSync(file, "utf8")
  return text.slice(0, text.lastIndexOf("\n") + 1).split("\n").filter(Boolean).map((line) => JSON.parse(line) as A)
}

/** What the step wrote. */
export const seenIn = (world: World) =>
  Effect.map(Effect.flatMap(Files, (files) => files.read(join(world.state, "seen.json"))), (text) => JSON.parse(text) as unknown)

/** Nothing tells that a file of the trial has something new, so it is looked at again. */
export const until = <A>(look: () => A | undefined) =>
  Effect.promise(async (signal) => {
    for (;;) {
      const found = look()
      if (found !== undefined || signal.aborted) return found as A
      await new Promise((done) => setTimeout(done, 20))
    }
  })

let starts = 0

export const startTrial = Effect.fnUntraced(function*(world: World, model: string, { rows, step }: TrialDsh) {
  const files = yield* Files
  const processes = yield* Processes
  const at = (name: string) => join(world.root, `${name}-${starts}`)
  starts += 1
  const [lines, net, log, patch] = [at("lines"), at("net"), at("log"), at("patch.yml")]
  yield* Effect.forEach([lines, net], (file) => files.write(file, ""))
  if (rows !== undefined) yield* files.write(patch, patchOf(rows))
  const { args, env, program } = yield* prepareDsh(world, model, step === undefined ? undefined : join(import.meta.dirname, "inside.ts"), {
    entry: "../../live/auto-resume/plugin",
    env: { TRIAL_LINES: lines, ...step === undefined ? {} : { TRIAL_STEP: step }, NODE_OPTIONS: `--import ${guard}`, A0_NET: net }
  })
  const running = yield* processes.start(program, [...args, ...rows === undefined ? [] : ["--patch", patch]], { cwd: world.project, cleanEnv: true, env, logTo: log })
  const ended = Effect.flatMap(Effect.all([running.exitCode, files.read(log)]), ([code, text]) => Effect.die(new Error(`dsh ended with ${code}:\n${text}`)))
  return {
    pid: running.pid,
    did: () => readLines<Line | Listed>(lines).filter((line) => line.what !== "listed"),
    /** How a session went in the list of the package. Empty when the package is not there. */
    listed: (session: string) =>
      readLines<Line | Listed>(lines).flatMap((line) => line.what === "listed" ? [line.items.find((one) => one.session === session)?.status ?? "not in its list"] : []),
    /** What its JavaScript opened: net-guard.mjs, beside this file. */
    net: () => readLines<{ readonly pid: number; readonly ev: string; readonly what: string }>(net),
    unlessItEnds: <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.raceFirst(work, ended).pipe(
        Effect.timeoutOrElse({
          duration: "3 minutes",
          orElse: () => Effect.flatMap(files.read(log), (text) => Effect.die(new Error(`nothing came in three minutes. dsh said:\n${text.slice(-4000)}\n${JSON.stringify(readLines(lines), null, 1)}`)))
        })
      ),
    /** Only dsh, with no time to write anything. Then what it left, as `mstack supervise` does before the next one. */
    kill: Effect.gen(function*() {
      yield* Effect.sync(() => process.kill(running.pid, "SIGKILL"))
      yield* running.exitCode
      yield* endBoards(world.project)
      for (const left of yield* processes.orphansIn(world.project)) yield* processes.endGroup(left, 0)
    })
  }
})
export type Started = Effect.Success<ReturnType<typeof startTrial>>

/** The sockets of the internet of a program and of all below it, as the system has them. */
export const socketsOf = Effect.fnUntraced(function*(pid: number) {
  const { run } = yield* Processes
  const table = (yield* run("/bin/ps", ["-axo", "pid=,ppid="])).stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
  const pids = [pid]
  for (const one of pids) for (const [child, parent] of table) if (parent === one) pids.push(child!)
  // It ends with 1 when there is none
  const { stdout } = yield* run("/usr/sbin/lsof", ["-nP", "-a", "-i", "-p", pids.join(",")])
  return stdout.trim().split("\n").slice(1).map((line) => line.trim().split(/\s+/).slice(7).join(" ")).filter(Boolean)
})
