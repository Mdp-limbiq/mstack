import { NodeStream } from "@effect/platform-node"
import { Deferred, Duration, Effect, Exit, Layer, Ref, Schedule, Stream } from "effect"
import { spawn } from "node:child_process"
import type { ChildProcess, StdioOptions } from "node:child_process"
import { closeSync, constants, existsSync, openSync } from "node:fs"
import { access, realpath } from "node:fs/promises"
import { constants as os } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path"
import type { Readable } from "node:stream"
import { Unavailable } from "../core/schema/errors.ts"
import { Processes } from "../core/services/platform.ts"
import type { FoundProcess, ProcessId, RunningProcess, RunOptions, StartOptions } from "../core/services/platform.ts"
import { endGroupOf, endOwnGroup, signal } from "./process-group.ts"
import { processTable, treeOf } from "./process-table.ts"
import type { ProcessRow } from "./process-table.ts"

/** The variable that says which session, or which row of `process`, a program belongs to. */
export const marker = "MSTACK_SESSION"

const endAfterDefault = Duration.seconds(5)
const maxOutputDefault = 64 * 1024 * 1024

interface Child {
  readonly node: ChildProcess
  readonly pid: number
  readonly exitCode: Deferred.Deferred<number, Unavailable>
  /** Set when the program ended and left nobody in its group. Its number may be of somebody else from then on. */
  readonly group: { gone: boolean }
}

const environment = (options: RunOptions) => options.cleanEnv ? { ...options.env } : { ...process.env, ...options.env }

/** `sh -c <script>` gets a name with the marker, because on a Mac nobody can read the environment of `sh`. */
const named = (program: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv) => {
  const value = env[marker]
  const isScript = /(?:^|\/)(?:ba|z)?sh$/.test(program) && args.length === 2 && args[0] === "-c"
  return isScript && value
    ? [...args, ...processTable.shellName(`${marker}=${value}`)]
    : args
}

const withSpace = (name: string) =>
  new Unavailable({ needs: name, says: "its value has a space, and then nobody could find the program by it" })

const spawnChild = (program: string, args: ReadonlyArray<string>, options: RunOptions, stdio: StdioOptions) =>
  Effect.callback<Child, Unavailable>((resume) => {
    const env = environment(options)
    if (/\s/.test(env[marker] ?? "")) return resume(Effect.fail(withSpace(marker)))
    const failed = (error: unknown) => {
      const noFolder = options.cwd !== undefined && !existsSync(options.cwd)
      const says = noFolder ? `the folder ${options.cwd} does not exist` : (error as Error).message
      resume(Effect.fail(new Unavailable({ needs: program, says })))
    }
    try {
      const node = spawn(program, named(program, args, env), { cwd: options.cwd, env, stdio, detached: true })
      node.once("error", failed)
      if (node.pid === undefined) return
      const pid = node.pid
      const exitCode = Deferred.makeUnsafe<number, Unavailable>()
      const group = { gone: false }
      node.once("exit", (code, name) => {
        group.gone = !signal(-pid, 0)
        Deferred.doneUnsafe(exitCode, Effect.succeed(code ?? 128 + os.signals[name!]))
      })
      // A program may end without reading what it was given, and that is its right.
      node.stdin?.on("error", () => {})
      resume(Effect.succeed({ node, pid, exitCode, group }))
    } catch (error) {
      failed(error)
    }
  })

const endChild = (child: Child, endAfter: Duration.Input) =>
  Effect.suspend(() =>
    child.group.gone ? Effect.void : endOwnGroup(child.pid, Duration.toMillis(endAfter))
  )

const timedOut = (program: string, timeout: Duration.Input) =>
  new Unavailable({ needs: program, says: `it did not end in ${Duration.format(Duration.fromInputUnsafe(timeout))}` })

const collect = (program: string, stream: Readable, limit: number) =>
  Effect.callback<Buffer, Unavailable>((resume) => {
    const parts: Array<Buffer> = []
    let size = 0
    stream.on("data", (part: Buffer) => {
      size += part.length
      if (size > limit) {
        resume(Effect.fail(new Unavailable({ needs: program, says: `it printed more than ${limit} bytes` })))
      } else parts.push(part)
    })
    stream.once("close", () => resume(Effect.succeed(Buffer.concat(parts))))
  })

/** `run`, with what it printed as it came. */
export const runForBytes = Effect.fnUntraced(function*(
  program: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {}
) {
  const limit = options.maxOutput ?? maxOutputDefault
  const work = Effect.acquireUseRelease(
    spawnChild(program, args, options, [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"]),
    (child) => {
      const stdout = child.node.stdout!
      const stderr = child.node.stderr!
      if (options.stdin !== undefined) child.node.stdin!.end(options.stdin)
      const ended = Effect.tap(Deferred.await(child.exitCode), () =>
        // What it left running holds the pipes open, and its result is already here.
        Effect.andThen(
          endChild(child, 0),
          Effect.sync(() => {
            const last = setTimeout(() => [stdout, stderr].forEach((stream) => stream.destroy()), 1000)
            child.node.once("close", () => clearTimeout(last))
          })
        ))
      return Effect.map(
        Effect.all([ended, collect(program, stdout, limit), collect(program, stderr, limit)], { concurrency: 3 }),
        ([exitCode, out, err]) => ({ exitCode, stdout: out, stderr: err.toString("utf8") })
      )
    },
    (child, exit) => Effect.ignore(endChild(child, Exit.isSuccess(exit) ? 0 : endAfterDefault))
  )
  return yield* options.timeout === undefined
    ? work
    : Effect.timeoutOrElse(work, {
      duration: options.timeout,
      orElse: () => Effect.fail(timedOut(program, options.timeout!))
    })
})

export const run = (program: string, args: ReadonlyArray<string>, options?: RunOptions) =>
  Effect.map(runForBytes(program, args, options), (result) => ({ ...result, stdout: result.stdout.toString("utf8") }))

const openLog = (path: string | undefined) =>
  path === undefined ? Effect.succeed(undefined) : Effect.try({
    try: () => openSync(path, "a", 0o600),
    catch: (error) => new Unavailable({ needs: path, says: (error as Error).message })
  })

const readable = (program: string, stream: Readable | null): Stream.Stream<Uint8Array, Unavailable> =>
  stream === null ? Stream.empty : NodeStream.fromReadable({
    evaluate: () => stream,
    onError: (error) => new Unavailable({ needs: program, says: String(error) })
  })

/**
 * Without `stdin`, a program whose output goes to a log or that outlives us gets an empty one, and any other can be
 * written to with `write` until the scope closes.
 */
const start = Effect.fnUntraced(function*(program: string, args: ReadonlyArray<string>, options: StartOptions = {}) {
  const endAfter = options.endAfter ?? endAfterDefault
  const input = options.stdin !== undefined || (options.logTo === undefined && !options.outlives) ? "pipe" : "ignore"
  const child = yield* Effect.acquireRelease(
    Effect.acquireUseRelease(
      openLog(options.logTo),
      (log) => {
        const output = log ?? (options.outlives ? "ignore" : "pipe")
        return spawnChild(program, args, options, [input, output, output])
      },
      (log) => Effect.sync(() => log === undefined ? undefined : closeSync(log))
    ),
    (child) =>
      options.outlives ? Effect.sync(() => child.node.unref()) : Effect.ignore(endChild(child, endAfter))
  )
  if (options.stdin !== undefined) child.node.stdin!.end(options.stdin)
  if (options.timeout !== undefined) {
    const { timeout } = options
    yield* Effect.sleep(timeout).pipe(
      Effect.andThen(Deferred.fail(child.exitCode, timedOut(program, timeout))),
      Effect.andThen(Effect.ignore(endChild(child, endAfter))),
      Effect.forkScoped
    )
  }
  const row = yield* processTable.row(child.pid)
  const running: RunningProcess = {
    pid: child.pid,
    startedAt: row?.startedAt ?? "ended before it was seen",
    group: child.pid,
    stdout: readable(program, child.node.stdout),
    stderr: readable(program, child.node.stderr),
    exitCode: Deferred.await(child.exitCode),
    write: (bytes) =>
      Effect.callback((resume) => {
        const refused = (says: string) => resume(Effect.fail(new Unavailable({ needs: program, says })))
        if (!child.node.stdin?.writable) return refused("its standard input is closed")
        child.node.stdin.write(bytes, (error) => error ? refused(error.message) : resume(Effect.void))
      }),
    end: Effect.ignore(endChild(child, endAfter))
  }
  return running
})

const found = ({ parent: _, ...row }: ProcessRow): FoundProcess => row

const isAlive = (id: ProcessId) => Effect.map(processTable.row(id.pid), (row) => row?.startedAt === id.startedAt)

const withMarker = (name: string, value?: string) =>
  /\s/.test(value ?? "")
    ? Effect.fail(withSpace(name))
    : Effect.map(processTable.marked(name), (all) =>
      all.filter((each) => each.row.pid !== process.pid && (value === undefined || each.value === value))
        .map((each) => ({ ...found(each.row), value: each.value })))

/** The system gives the working folders with their links followed. The folder may be gone, and they still name it. */
const realPath = (path: string): Promise<string> =>
  realpath(path).catch(async () => dirname(path) === path ? path : join(await realPath(dirname(path)), basename(path)))

const orphansIn = Effect.fnUntraced(function*(folder: string) {
  const inside = yield* Effect.promise(() => realPath(resolve(folder)))
  const rows = yield* processTable.rows
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const orphans = rows.filter((row) => {
    const parent = byPid.get(row.parent)
    return row.pid !== process.pid && row.pid > 1 && (parent === undefined || processTable.adopts(parent))
  })
  const folders = yield* processTable.folders(orphans.map((row) => row.pid))
  return orphans.filter((row) => `${folders.get(row.pid) ?? ""}${sep}`.startsWith(`${inside}${sep}`)).map(found)
})

const ancestors = (pid: number) =>
  Effect.map(processTable.rows, (rows) => {
    const byPid = new Map(rows.map((row) => [row.pid, row]))
    const above: Array<FoundProcess> = []
    for (let next = byPid.get(byPid.get(pid)?.parent ?? 0); next !== undefined; next = byPid.get(next.parent)) {
      above.push(found(next))
    }
    return above
  })

const treeMemory = (pid: number) =>
  Effect.flatMap(processTable.rows, (rows) => processTable.memory(treeOf(rows, pid).map((row) => row.pid)))

const which = (program: string) => {
  const places = program.includes("/")
    ? [isAbsolute(program) ? program : resolve(program)]
    : (process.env["PATH"] ?? "").split(delimiter).filter(isAbsolute).map((folder) => join(folder, program))
  return Effect.promise(async () => {
    for (const place of places) {
      if (await access(place, constants.X_OK).then(() => true, () => false)) return place
    }
    return undefined
  })
}

/**
 * The most memory that a process and all below it had together, looked at every so often until the scope closes. What
 * admission reserves for the next run of the checks comes from here.
 */
export const watchPeakMemory = Effect.fnUntraced(function*(pid: number, every: Duration.Input = "1 second") {
  const peak = yield* Ref.make(0)
  yield* treeMemory(pid).pipe(
    Effect.flatMap((now) => Ref.update(peak, (most) => Math.max(most, now))),
    Effect.ignore,
    Effect.repeat(Schedule.spaced(every)),
    Effect.forkScoped
  )
  return Ref.get(peak)
})

export const layer = Layer.succeed(Processes, {
  run,
  start,
  identify: (pid) => Effect.map(processTable.row(pid), (row) => row && found(row)),
  isAlive,
  endGroup: (id, endAfter = endAfterDefault) => endGroupOf(id, Duration.toMillis(endAfter)),
  withMarker,
  orphansIn,
  ancestors,
  treeMemory,
  watchPeakMemory,
  which
})
