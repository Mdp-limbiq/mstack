import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Stream } from "effect"
import type { Scope } from "effect"
import { TestClock } from "effect/testing"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { readSessionMark, writeSessionMark } from "../core/program/caller.ts"
import { Files, Processes } from "../core/services/platform.ts"
import type { ProcessId } from "../core/services/platform.ts"
import { layer as filesLayer } from "./files.ts"
import { parseStat } from "./linux/process-table.ts"
import { findMarker, parseRows } from "./macos/process-table.ts"
import { layer } from "./process.ts"

const node = process.execPath
const parentProgram = join(import.meta.dirname, "../../test/support/programs/starts-a-child.ts")

const lines = <E>(stream: Stream.Stream<Uint8Array, E>) => stream.pipe(Stream.decodeText(), Stream.splitLines)
const firstLine = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Effect.map(Stream.runCollect(Stream.take(lines(stream), 1)), (all) => all[0]!)

const test = (name: string, body: () => Effect.Effect<void, unknown, Processes | Files | Scope.Scope>) =>
  it.live(name, () => body().pipe(Effect.provide([layer, filesLayer])))

describe("run", () => {
  test("gives both outputs and the code, and a code that is not 0 is a result", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const result = yield* processes.run("sh", ["-c", "cat; echo no >&2; exit 7"], { stdin: "$1500 'as it is'\n" })
      expect(result).toEqual({ exitCode: 7, stdout: "$1500 'as it is'\n", stderr: "no\n" })
    }))

  test("says 128 plus the signal", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      expect((yield* processes.run("sh", ["-c", "kill -9 $$"])).exitCode).toBe(137)
    }))

  test("a program or a folder that is not there could not run", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      expect((yield* Effect.flip(processes.run("no-such-program", []))).says).toContain("ENOENT")
      expect((yield* Effect.flip(processes.run("ls", [], { cwd: "/no/such/folder" }))).says).toContain("/no/such/folder")
    }))

  test("does not wait for what the program left running, and ends it", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const { stdout } = yield* processes.run("sh", ["-c", "sleep 600 & echo $!"])
      expect(yield* processes.identify(Number(stdout))).toBeUndefined()
    }))

  test("a program that does not read its input is not an error", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      expect((yield* processes.run("true", [], { stdin: "x".repeat(5_000_000) })).exitCode).toBe(0)
    }))

  test("refuses more output than its limit, and ends the program", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const marker = randomUUID()
      const error = yield* Effect.flip(processes.run(node, ["-e", "setInterval(() => console.log('x'.repeat(1000)))"], {
        maxOutput: 10_000,
        env: { MSTACK_SESSION: marker }
      }))
      expect(error.says).toContain("10000 bytes")
      expect(yield* processes.withMarker("MSTACK_SESSION", marker)).toEqual([])
    }))

  test("cleanEnv leaves only what was given", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const { stdout } = yield* processes.run("/usr/bin/env", [], { cleanEnv: true, env: { ONLY: "this" } })
      expect(stdout).toBe("ONLY=this\n")
    }))

  it.effect("past its time the whole group ends", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const files = yield* Files
      const log = join(yield* files.temporaryFolder("time-"), "pid")
      const run = yield* processes.run("sh", ["-c", `sleep 600 & echo $! > ${log}; wait`], { timeout: "20 minutes" }).pipe(
        Effect.flip,
        Effect.forkChild
      )
      const pid = yield* Effect.repeat(files.readIfThere(log), { until: (text) => text?.endsWith("\n") === true })
      yield* TestClock.adjust("20 minutes")
      expect((yield* Fiber.join(run)).says).toBe("it did not end in 20m")
      expect(yield* processes.identify(Number(pid))).toBeUndefined()
    }).pipe(Effect.provide([layer, filesLayer])))
})

describe("start", () => {
  test("streams what the program says while it runs, and takes what is written", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const child = yield* processes.start("sh", ["-c", "echo ready; read answer; echo got $answer"])
      const ready = yield* Deferred.make<void>()
      const said: Array<string> = []
      const reading = yield* lines(child.stdout).pipe(
        Stream.runForEach((line) => {
          said.push(line)
          return Deferred.succeed(ready, undefined)
        }),
        Effect.forkChild
      )
      yield* Deferred.await(ready)
      yield* child.write("this\n")
      yield* Fiber.join(reading)
      expect(said).toEqual(["ready", "got this"])
      expect(yield* child.exitCode).toBe(0)
    }))

  test("leads its own group, and closing the scope ends all of it, also what ignores the polite signal", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const [leader, below] = yield* Effect.scoped(Effect.gen(function*() {
        const child = yield* processes.start("sh", ["-c", "trap '' TERM; sh -c 'echo $$; while :; do sleep 600; done'"], {
          endAfter: "50 millis"
        })
        const below = yield* processes.identify(Number(yield* firstLine(child.stdout)))
        expect(child.group).toBe(child.pid)
        expect(below?.group).toBe(child.pid)
        expect(yield* processes.isAlive(child)).toBe(true)
        return [child as ProcessId, below!] as const
      }))
      expect(yield* processes.isAlive(leader)).toBe(false)
      expect(yield* processes.isAlive(below)).toBe(false)
    }))

  test("what outlives goes on after the scope", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const child = yield* Effect.scoped(processes.start("sleep", ["600"], { outlives: true }))
      expect(yield* processes.isAlive(child)).toBe(true)
      expect(yield* processes.endGroup(child)).toBe(true)
      expect(yield* processes.isAlive(child)).toBe(false)
    }))

  test("with a log, both outputs are appended to a private file and nothing waits for input", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const files = yield* Files
      const log = join(yield* files.temporaryFolder("log-"), "run.log")
      yield* files.write(log, "before\n")
      const child = yield* processes.start("sh", ["-c", "cat; echo out; echo err >&2; exit 3"], { logTo: log })
      expect(yield* child.exitCode).toBe(3)
      expect(yield* files.read(log)).toBe("before\nout\nerr\n")
      expect((yield* files.info(log))?.mode).toBe(0o600)
    }))

  it.effect("past its time the group ends and the code is an error", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const child = yield* processes.start("sleep", ["600"], { timeout: "1 hour" })
      yield* TestClock.adjust("1 hour")
      expect((yield* Effect.flip(child.exitCode)).says).toBe("it did not end in 1h")
      yield* child.end
      expect(yield* processes.isAlive(child)).toBe(false)
    }).pipe(Effect.provide(layer)))
})

describe("after kill -9 of the parent", () => {
  test("the child goes on, is found by its id and by its marker, and its whole group ends", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const files = yield* Files
      const log = join(yield* files.temporaryFolder("orphan-"), "child.log")
      const marker = randomUUID()
      const parent = yield* processes.start(node, [parentProgram, log, marker])
      const child: ProcessId = JSON.parse(yield* firstLine(parent.stdout))
      yield* Effect.repeat(files.read(log), { until: (text) => text === "started\n" })

      process.kill(parent.pid, "SIGKILL")
      expect(yield* parent.exitCode).toBe(137)

      expect(yield* processes.isAlive(child)).toBe(true)
      const found = yield* processes.withMarker("MSTACK_SESSION", marker)
      expect(found.map((each) => each.pid)).toContain(child.pid)
      const inGroup = (yield* processes.identify(child.pid))!.group
      expect(inGroup).toBe(child.pid)

      expect(yield* processes.endGroup(child, "50 millis")).toBe(true)
      expect(yield* processes.isAlive(child)).toBe(false)
      expect(yield* processes.withMarker("MSTACK_SESSION", marker)).toEqual([])
      // Nobody is left to end.
      expect(yield* processes.endGroup(child)).toBe(false)
    }))

  test("a program is found by the mark of its session, and says whose it is, also when the folder has a space", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const mark = { session: randomUUID(), address: "writer/late", project: "/Users/Ana María/Mis proyectos/a:b" }
      const env = { MSTACK_SESSION: writeSessionMark(mark) }
      const program = yield* processes.start(node, ["-e", "setInterval(() => {}, 1e9)"], { env })
      const shell = yield* processes.start("sh", ["-c", "read never"], { env })
      const found = (yield* processes.withMarker("MSTACK_SESSION")).filter(({ pid }) => [program.pid, shell.pid].includes(pid))
      expect(found.map(({ value }) => readSessionMark(value))).toEqual([mark, mark])
      expect(yield* processes.withMarker("MSTACK_SESSION", env.MSTACK_SESSION)).toHaveLength(2)
    }))

  test("a mark with a space is refused, because nobody would find the program", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const env = { MSTACK_SESSION: "a b" }
      expect((yield* Effect.flip(processes.run("true", [], { env }))).says).toContain("space")
      expect((yield* Effect.flip(processes.withMarker("MSTACK_SESSION", "a b"))).says).toContain("space")
    }))

  test("what a role left is found by its working folder, when it lost its parent", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const files = yield* Files
      const root = yield* files.temporaryFolder("orphans ñ ")
      const [workspaces, beside] = [join(root, "workspaces"), join(root, "workspaces-2")]
      yield* Effect.forEach([join(workspaces, "late"), beside], (folder) => files.makeFolder(folder))
      // Each one in a group of its own, as a shell with job control leaves them: ending who started it is not enough.
      const leave = Effect.fnUntraced(function*(cwd: string) {
        const script = "set -m; sleep 600 >/dev/null 2>&1 & echo $!"
        const { stdout } = yield* processes.run("/bin/bash", ["-c", script], { cwd })
        // Until it is `sleep`, it is still a copy of the shell
        const left = (yield* processes.identify(Number(stdout)).pipe(
          Effect.repeat({ until: (its) => its?.command.startsWith("sleep") ?? false })
        ))!
        yield* Effect.addFinalizer(() => Effect.ignore(processes.endGroup(left, 0)))
        return left
      })
      const mine = yield* leave(join(workspaces, "late"))
      yield* leave(beside)
      // This one has its parent.
      yield* processes.start("sleep", ["600"], { cwd: workspaces })

      expect(yield* processes.orphansIn(workspaces)).toEqual([mine])
      yield* files.remove(workspaces)
      expect(yield* processes.orphansIn(workspaces)).toEqual([mine])
      yield* processes.endGroup(mine, 0)
      expect(yield* processes.orphansIn(workspaces)).toEqual([])
    }))

  test("what a dead leader left in its group is ended too", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const files = yield* Files
      const pidFile = join(yield* files.temporaryFolder("leader-"), "pid")
      const leader = yield* Effect.scoped(
        processes.start("sh", ["-c", `sleep 600 & echo $! > ${pidFile}; read never`], { outlives: true })
      )
      const below = Number(yield* Effect.repeat(files.readIfThere(pidFile), { until: (text) => text?.endsWith("\n") === true }))
      yield* Effect.repeat(processes.isAlive(leader), { until: (alive) => !alive })
      expect((yield* processes.identify(below))?.group).toBe(leader.pid)
      expect(yield* processes.endGroup(leader)).toBe(true)
      expect(yield* processes.identify(below)).toBeUndefined()
    }))

  test("a pid with another start time is somebody else's", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const child = yield* processes.start("sleep", ["600"])
      const before = { pid: child.pid, startedAt: "Mon Jan 5 10:00:00 2026" }
      expect(yield* processes.isAlive(before)).toBe(false)
      expect(yield* processes.endGroup(before)).toBe(false)
      expect(yield* processes.isAlive(child)).toBe(true)
    }))
})

describe("the table of processes", () => {
  test("knows who is above, and how much memory a tree has", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const child = yield* processes.start("sh", ["-c", `"${node}" -e '
        globalThis.kept = Buffer.alloc(150e6, 1); console.log(process.pid); setInterval(() => {}, 1e9)'; true`])
      const below = Number(yield* firstLine(child.stdout))
      const above = yield* processes.ancestors(below)
      expect(above.slice(0, 2).map((each) => each.pid)).toEqual([child.pid, process.pid])
      expect(yield* processes.treeMemory(child.pid)).toBeGreaterThan(150e6)
      const peak = yield* processes.watchPeakMemory(child.pid)
      yield* Effect.repeat(peak, { until: (bytes) => bytes > 150e6 })
      yield* child.end
      expect(yield* peak).toBeGreaterThan(150e6)
    }))

  test("finds a program in the PATH", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      expect(yield* processes.which("sh")).toMatch(/^\/.*\/sh$/)
      expect(yield* processes.which("no-such-program")).toBeUndefined()
    }))

  it("on a Mac, a program that only names the marker does not have it", () => {
    const rows = parseRows(
      "  12     1    12 Ss   Wed Dec 23 11:40:14 2026     /bin/zsh -c grep MSTACK_SESSION=a\n" +
        "  13    12    12 Z    Wed Dec 23 11:40:14 2026     <defunct>\n"
    )
    expect(rows).toEqual([{
      pid: 12,
      parent: 1,
      group: 12,
      startedAt: "Wed Dec 23 11:40:14 2026",
      command: "/bin/zsh -c grep MSTACK_SESSION=a"
    }])
    const grep = "grep MSTACK_SESSION=a"
    expect(findMarker("MSTACK_SESSION", grep, `${grep} HOME=/x`)).toBeUndefined()
    expect(findMarker("MSTACK_SESSION", "node x", "node x HOME=/x MSTACK_SESSION=a Z=1")).toBe("a")
    expect(findMarker("MSTACK_SESSION", "sh -c npm test mstack:MSTACK_SESSION=a", "")).toBe("a")
  })

  it("on Linux, the name of a program may have spaces and brackets", () => {
    const stat = `41 (a) b) S 7 41 41 0 -1 4194560 1 2 3 4 5 6 7 8 20 0 1 0 98765 1000 10`
    expect(parseStat(stat, "boot", "node\0x y\0")).toEqual({
      pid: 41,
      parent: 7,
      group: 41,
      startedAt: "boot/98765",
      command: "node x y"
    })
    expect(parseStat(stat.replace(" S ", " Z "), "boot", "")).toBeUndefined()
  })
})
