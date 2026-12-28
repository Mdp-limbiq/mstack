import { Effect } from "effect"
import { Unavailable } from "../core/schema/errors.ts"
import type { ProcessId } from "../core/services/platform.ts"
import { processTable, treeOf } from "./process-table.ts"

// The waits here are of the real clock and not of Effect's: a test with a clock of its own still has to end its children.

const wait = (millis: number) => Effect.promise(() => new Promise<void>((done) => setTimeout(done, millis)))

/** False when nobody has that pid, or that group when it is negative. */
export const signal = (pid: number, name: NodeJS.Signals | 0): boolean => {
  try {
    process.kill(pid, name)
    return true
  } catch (error) {
    // EPERM on macOS is a group where all ended and nobody collected them yet.
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

const untilGone = Effect.fnUntraced(function*(isThere: Effect.Effect<boolean, Unavailable>, millis: number) {
  const until = performance.now() + millis
  let pause = 2
  while (yield* isThere) {
    if (performance.now() >= until) return false
    yield* wait(pause)
    pause = Math.min(pause * 2, 50)
  }
  return true
})

const endAll = Effect.fnUntraced(function*(
  send: (name: NodeJS.Signals) => void,
  isThere: Effect.Effect<boolean, Unavailable>,
  endAfter: number
) {
  send("SIGTERM")
  if (yield* untilGone(isThere, endAfter)) return
  send("SIGKILL")
  if (yield* untilGone(isThere, 10_000)) return
  return yield* new Unavailable({ needs: "end a process", says: "it is still there ten seconds after it was killed" })
})

/** Ends a group whose identity is already known. */
export const endOwnGroup = (group: number, endAfter: number) =>
  endAll((name) => signal(-group, name), Effect.sync(() => signal(-group, 0)), endAfter)

const isAlive = (id: ProcessId) => Effect.map(processTable.row(id.pid), (row) => row?.startedAt === id.startedAt)

export const endGroupOf = Effect.fnUntraced(function*(id: ProcessId, endAfter: number) {
  const rows = yield* processTable.rows
  const leader = rows.find((row) => row.pid === id.pid)
  if (leader !== undefined && leader.startedAt !== id.startedAt) return false
  if (leader === undefined) {
    // It ended, and what it started may go on. No new process gets the number of a group that has members.
    if (!rows.some((row) => row.group === id.pid) || !(yield* processTable.sinceBoot(id.startedAt))) return false
    yield* endOwnGroup(id.pid, endAfter)
    return true
  }
  if (rows.find((row) => row.pid === process.pid)?.group !== leader.group) {
    yield* endOwnGroup(leader.group, endAfter)
    return true
  }
  // It never led a group, and it shares ours: only it and what is below it.
  const targets = treeOf(rows, leader.pid).filter((row) => row.pid !== process.pid)
  yield* endAll(
    (name) => targets.forEach((row) => signal(row.pid, name)),
    Effect.map(Effect.forEach(targets, isAlive), (alive) => alive.includes(true)),
    endAfter
  )
  return true
})
