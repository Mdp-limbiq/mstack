import { Effect } from "effect"
import { randomBytes } from "node:crypto"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Processes } from "../../src/core/services/platform.ts"
import type { FoundProcess } from "../../src/core/services/platform.ts"
import type { Chance } from "./chance.ts"
import { query } from "./now.ts"

// Who is killed. Only programs of mstack, dsh, the server of the bus and the supervisor: a check of the project whose own
// test runner is killed has failed, and that is told to the writer as it is.

export type Whom = "supervisor" | "dsh" | "bus" | "program"

const isOf: Readonly<Record<Whom, (command: string) => boolean>> = {
  supervisor: (command) => command.endsWith("mstack.mjs supervise"),
  dsh: (command) => command.includes("dsh/lib/bin.js"),
  bus: (command) => command.includes("board/dist/cli.mjs"),
  program: (command) => command.includes("mstack.mjs") && !/ supervise( --stop)?$/.test(command)
}

/**
 * What a role or the supervisor asks of mstack runs inside dsh, so a kill of dsh is in the middle of it. The programs that
 * are apart are the ones of the owner's chat. dsh takes some seconds to be of use, so it goes less than the rest.
 */
const turns: ReadonlyArray<Whom> = [...Array<Whom>(7).fill("program"), "bus", "bus", "dsh", "supervisor"]

export interface KillsOptions {
  /** The mark of the world. */
  readonly world: string
  readonly project: string
  readonly chance: Chance
  readonly print: (text: string) => Effect.Effect<void>
  /** While it holds, dsh and the supervisor are left alone: somebody else is killing them. */
  readonly spares: () => boolean
  /** How much the team did so far. */
  readonly work: () => number
  /** Only dsh and the supervisor die, and they are not waited for. */
  readonly onlyDsh: boolean
  /** One program of the owner's chat, that writes: for when there is none to kill. */
  readonly another: Effect.Effect<unknown>
}

/** Between two deaths of dsh or the supervisor in the short trial, in milliseconds. */
const shortest = 2000
const longest = 90_000

export const makeKills = Effect.fnUntraced(function*({ another, chance, onlyDsh, print, project, spares, work, world }: KillsOptions) {
  const processes = yield* Processes
  const counts: Record<Whom, number> = { supervisor: 0, dsh: 0, bus: 0, program: 0 }
  /**
   * What ends three times in ten minutes is left down for ten, so before that whoever counts is killed too: the supervisor
   * counts for dsh, and dsh for the bus.
   */
  const since = { dsh: 0, bus: 0 }
  let nextDeath = 0
  /** Of dsh and the supervisor: when, and whether the one that died was still starting. */
  const deaths: Array<{ readonly at: number; readonly isStarting: boolean }> = []

  const hostToEnd = () => since.dsh >= 2 ? "supervisor" as const : "dsh" as const

  const boards = Effect.map(processes.withMarker("MSTACK_BOARD"), (all) => all.filter(({ value }) => decodeURIComponent(value) === project))
  const marked = processes.withMarker("MSTACK_TEST_WORLD", world)
  const find = (whom: Whom) => Effect.map(whom === "bus" ? boards : marked, (all) => all.filter(({ command }) => isOf[whom](command)))

  const ended = (whom: Whom) => {
    if (whom === "supervisor" || whom === "dsh") nextDeath = work() + (chance.between(0, 6) < 1 ? 0 : chance.between(2, 14))
    if (whom === "supervisor") since.dsh = 0
    if (whom === "supervisor" || whom === "dsh") since.bus = 0
    if (whom === "dsh" || whom === "bus") since[whom]++
  }

  /** dsh writes its row when its recovery ended, and the supervisor has its lease before it starts dsh. */
  const isStarting = (whom: Whom, pid: number) =>
    whom === "dsh"
      ? query(project, "select pid from service where name = 'dsh' and pid = ?", String(pid)).length === 0
      : query(project, "select holder from lease where name = 'supervisor' and holder like ?", `${pid}/%`).length === 0

  const kill = Effect.fnUntraced(function*(whom: Whom, { command, pid }: FoundProcess) {
    const ofHost = whom === "dsh" || whom === "supervisor"
    const starting = ofHost && isStarting(whom, pid)
    const did = yield* Effect.sync(() => {
      try {
        process.kill(pid, "SIGKILL")
        return true
      } catch {
        return false
      }
    })
    if (!did) return false
    counts[whom]++
    ended(whom)
    if (ofHost) deaths.push({ at: Date.now(), isStarting: starting })
    yield* print(`killed ${whom} ${pid}${starting ? ", while it started" : ""}${whom === "program" ? `, ${command.slice(command.indexOf("mstack.mjs") + 11).slice(0, 80)}` : ""}`)
    return true
  })

  /**
   * In a busy computer dsh takes longer to start than many turns of this, and hardly anything would be done. So it dies by
   * what the team did since its last death, and never by the hour: after some things, or one time of six while it starts.
   */
  const allowed = (drawn: Whom): Whom => {
    const orDsh = drawn === "bus" && since.bus >= 2 ? "dsh" : drawn
    const whom = orDsh === "dsh" ? hostToEnd() : orDsh
    if (whom === "program" || whom === "bus") return whom
    return work() >= nextDeath ? whom : "program"
  }

  const next = Effect.gen(function*() {
    yield* Effect.sleep(chance.between(1000, 5000))
    const whom = allowed(chance.one(turns))
    if (spares() && (whom === "dsh" || whom === "supervisor")) return
    let all = yield* find(whom)
    if (all.length === 0 && whom === "program") {
      yield* Effect.forkChild(another)
      yield* Effect.sleep(chance.between(50, 1500))
      all = yield* find(whom)
    }
    if (all.length > 0) yield* kill(whom, chance.one(all))
  })

  /**
   * With no pause that grows nothing would ever start: dsh takes longer than a few seconds in a busy computer. So each death
   * with nothing done since the one before makes the next pause half as long again, and something done makes it short.
   */
  let pause = shortest
  let done = 0
  const nextOfDsh = Effect.gen(function*() {
    yield* Effect.sleep(chance.between(pause, 2 * pause))
    const now = work()
    pause = now > done ? shortest : Math.min(pause * 1.5, longest)
    done = now
    const drawn = since.dsh >= 2 ? "supervisor" : chance.one(["dsh", "dsh", "supervisor"] as const)
    // The one that was drawn may not have started
    for (const whom of [drawn, drawn === "dsh" ? "supervisor" : "dsh"] as const) {
      const all = yield* find(whom)
      if (all.length === 0 || (whom === "dsh" && since.dsh >= 2)) continue
      return yield* kill(whom, chance.one(all))
    }
  })

  return {
    counts,
    /** The deaths of dsh and the supervisor, and the seconds between them. */
    figures: () => {
      const gaps = deaths.slice(1).map(({ at }, before) => Math.round((at - deaths[before]!.at) / 1000)).sort((one, other) => one - other)
      const under = (seconds: number) => gaps.filter((gap) => gap < seconds).length
      return `dsh or the supervisor died ${deaths.length} times, ${deaths.filter((one) => one.isStarting).length} while it started. ` +
        `Of ${gaps.length} gaps ${under(10)} were under 10 s and ${under(30)} under 30 s; the median was ${gaps[Math.floor(gaps.length / 2)] ?? 0} s and the longest ${gaps.at(-1) ?? 0} s`
    },
    /** Who dies when dsh has to: a third end of dsh with the same supervisor leaves it down for ten minutes. */
    hostToEnd,
    /** For one that somebody else killed. */
    ended,
    running: Effect.map(Effect.all([marked, boards]), (all) => all.flat()),
    /** So that all starts again: what a program left half made is finished at a start, and only there. */
    oneMoreStart: Effect.flatMap(find("supervisor"), Effect.forEach((its) => kill("supervisor", its), { discard: true })),
    /** Until somebody interrupts it. */
    atRandom: Effect.forever(onlyDsh ? nextOfDsh : next),
    /** The file of the bus is not a file of a database any more, and its server is killed, so the next one has to read it. */
    damageBus: Effect.gen(function*() {
      const file = join(project, ".mstack", "bus", "local.db")
      yield* Effect.sync(() => {
        for (const more of ["-wal", "-shm"]) rmSync(`${file}${more}`, { force: true })
        writeFileSync(file, randomBytes(8192))
      })
      yield* print("the file of the bus was damaged")
      yield* Effect.flatMap(find("bus"), Effect.forEach((its) => kill("bus", its), { discard: true }))
    })
  }
})
export type Kills = Effect.Success<ReturnType<typeof makeKills>>
