import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { layerSystem } from "../../platform/layer.ts"
import type { MemoryNow } from "../services/platform.ts"
import { MachineStore } from "../services/store.ts"
import { layerMachineStore } from "../state/index.ts"
import { gibibyte, takes } from "./fixtures/office.ts"
import { placeIn } from "./fixtures/real.ts"
import { waitsForPlace } from "./index.ts"

// Two projects with real processes and real stores, in a computer with made-up numbers.

interface Said {
  readonly what: "began" | "ended"
  readonly project: string
  readonly name: string
  readonly port_base?: number | null
}

const program = join(import.meta.dirname, "fixtures/project.ts")

/** Two folders, one `machine.db`, and what the processes of both say. */
const twoProjects = Effect.gen(function*() {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "mstack two ")))),
    (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true }))
  )
  const mstackHome = join(root, "home", ".mstack")
  const numbers = join(root, "computer.json")
  /** 18 cores with so much load that only one run of the checks may start. */
  const pressure = (its: MemoryNow["pressure"]) => {
    writeFileSync(`${numbers}.new`, JSON.stringify({ memory: { total: 8 * gibibyte, free: 0, pressure: its }, load: { cores: 18, lastMinute: 90 } }))
    renameSync(`${numbers}.new`, numbers)
  }
  pressure("none")

  const said: Array<Said> = []
  const errors: Array<string> = []
  const looks = new Set<() => void>()
  /** Looks again each time that one of them says something. */
  const until = <A>(found: () => A | undefined) =>
    Effect.callback<A>((resume) => {
      const look = () => {
        const one = found()
        if (one === undefined) return
        looks.delete(look)
        resume(Effect.succeed(one))
      }
      looks.add(look)
      look()
      return Effect.sync(() => void looks.delete(look))
    })

  const start = (name: string, asks: ReadonlyArray<string>) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const folder = join(root, name)
        mkdirSync(folder)
        writeFileSync(join(folder, "mstack.yaml"), "format: \"2.0\"\n")
        const child = spawn(process.execPath, [program, folder, mstackHome, numbers, ...asks], { stdio: ["pipe", "pipe", "pipe"] })
        child.stderr.on("data", (text: Buffer) => errors.push(String(text)))
        const its = { exit: undefined as number | string | undefined }
        createInterface({ input: child.stdout }).on("line", (line) => {
          said.push(JSON.parse(line) as Said)
          for (const look of [...looks]) look()
        })
        child.on("close", (code, signal) => {
          its.exit = code ?? signal ?? undefined
          for (const look of [...looks]) look()
        })
        return {
          end: (one: string) => child.stdin.write(`end ${one}\n`),
          kill: () => child.kill("SIGKILL"),
          exit: until(() => its.exit)
        }
      }),
      ({ exit, kill }) => Effect.andThen(Effect.sync(kill), exit)
    )

  const store = yield* Layer.build(layerMachineStore.pipe(Layer.provide(placeIn(join(root, "none"), mstackHome)), Layer.provide(layerSystem)))
  const machine = yield* Effect.provide(MachineStore, store)
  const waits = Effect.forEach(["facturas", "catalogo"], (name) =>
    waitsForPlace.pipe(Effect.map((all) => all.map((one) => ({ project: name, ...one }))), Effect.provide(placeIn(join(root, name), mstackHome)))
  ).pipe(Effect.map((all) => all.flat()), Effect.provideService(MachineStore, machine))
  /** Until what waits is as it says. */
  const waiting = (isSo: (all: Effect.Success<typeof waits>) => boolean) =>
    machine.waitFor(Effect.map(waits, (all) => isSo(all) ? all : undefined))

  const running = () => said.filter(({ name, project, what }) => what === "began" && !said.some((one) => one.what === "ended" && one.project === project && one.name === name))
  return { errors, machine, pressure, running, said, start, store, until, waiting }
})

const ofKind = (all: ReadonlyArray<Said>, kind: string) => all.filter(({ name }) => name.startsWith(kind))

describe("two projects that ask for more than fits", () => {
  it.live("neither stops, each has its turn, and each wait has its reason", () =>
    Effect.gen(function*() {
      const { errors, machine, pressure, running, said, start, store, until, waiting } = yield* twoProjects
      yield* Effect.provide(takes(2), store)
      const asks = ["check-1", "check-2", "check-3", "turn-4", "turn-5", "turn-6"]
      const projects = new Map([["facturas", yield* start("facturas", asks)], ["catalogo", yield* start("catalogo", asks)]])

      // One run and two turns are at work, and the other nine say why they are not
      const nine = yield* waiting((all) => all.length === 9)
      expect(ofKind(running(), "check")).toHaveLength(1)
      expect(ofKind(running(), "turn")).toHaveLength(2)
      expect(nine.filter(({ purpose }) => purpose === "check")).toHaveLength(5)
      for (const { purpose, says, waits_for } of nine) {
        expect(waits_for).toBe(purpose === "check" ? "check slot" : "account")
        expect(says).toMatch(purpose === "check" ? /^the checks of (facturas|catalogo) are running, and / : /^main has 2 at work, and it takes 2 at once$|^it is the turn of /)
      }
      expect(new Set(nine.map(({ project }) => project)).size).toBe(2)

      // The computer is short of memory: what runs goes on, nothing begins, and the reason is another one
      pressure("high")
      const short = yield* waiting((all) => all.length === 9 && all.every(({ waits_for }) => waits_for === "memory"))
      expect(new Set(short.map(({ says }) => says))).toEqual(new Set(["the computer is short of memory"]))
      for (const { name, project } of running()) projects.get(project)!.end(name)
      yield* until(() => running().length === 0 ? true : undefined)
      expect(yield* machine.rows("slot")).toEqual([])
      pressure("none")

      let ended = 3
      while (ended < 12) {
        const [one] = yield* until(() => running().length > 0 ? running() : undefined)
        const slots = yield* machine.rows("slot")
        expect(slots.filter(({ purpose }) => purpose === "check").length).toBeLessThanOrEqual(1)
        expect(slots.filter(({ purpose }) => purpose === "session").length).toBeLessThanOrEqual(2)
        projects.get(one!.project)!.end(one!.name)
        yield* until(() => said.some(({ name, project, what }) => what === "ended" && project === one!.project && name === one!.name) ? true : undefined)
        ended += 1
      }
      for (const { exit } of projects.values()) expect(yield* exit).toBe(0)
      expect(errors).toEqual([])

      // Each run had its ports, and the projects took turns
      const runs = ofKind(said, "check").filter(({ what }) => what === "began")
      expect(runs.every(({ port_base }) => typeof port_base === "number")).toBe(true)
      expect(runs).toHaveLength(6)
      for (const [at, { project }] of runs.entries()) if (at > 0) expect(project).not.toBe(runs[at - 1]!.project)
      expect(ofKind(said, "turn").filter(({ what }) => what === "ended")).toHaveLength(6)
      expect(yield* machine.rows("slot")).toEqual([])
      expect(yield* machine.rows("waiting")).toEqual([])
    }).pipe(Effect.scoped), 120_000)

  it.live("the checks of one that take most of the memory and the product of the other do not stop each other", () =>
    Effect.gen(function*() {
      const { errors, machine, running, said, start, until, waiting } = yield* twoProjects
      const y = yield* start("catalogo", ["serve-1", "check-1", "turn-6"])
      yield* until(() => said.length === 3 ? true : undefined)
      const x = yield* start("facturas", ["took-3500", "check-1", "check-2"])
      const names = () => running().map(({ name, project }) => `${name} of ${project}`).sort()
      expect((yield* waiting((all) => all.length === 2)).map(({ project, waits_for }) => [project, waits_for])).toEqual([["facturas", "memory"], ["facturas", "memory"]])
      // The product goes on all the time: it ends when its change does
      y.end("check-1")
      const first = yield* until(() => running().find(({ project }) => project === "facturas"))
      expect(names()).toEqual([`${first.name} of facturas`, "serve-1 of catalogo", "turn-6 of catalogo"])
      x.end(first.name)
      const second = yield* until(() => running().find(({ name, project }) => project === "facturas" && name !== first.name))
      x.end(second.name)
      expect(yield* x.exit).toBe(0)
      y.end("turn-6")
      y.end("serve-1")
      expect(yield* y.exit).toBe(0)
      expect(yield* machine.rows("slot")).toEqual([])
      expect(yield* machine.rows("waiting")).toEqual([])
      expect(errors).toEqual([])
    }).pipe(Effect.scoped), 60_000)

  it.live("the place of a process that is killed goes to the other one", () =>
    Effect.gen(function*() {
      const { errors, machine, said, start, until, waiting } = yield* twoProjects
      const one = yield* start("facturas", ["check-1", "turn-6"])
      yield* until(() => said.length === 2 ? true : undefined)
      const other = yield* start("catalogo", ["check-1", "turn-6"])
      expect((yield* waiting((all) => all.length === 2)).map(({ project, waits_for }) => [project, waits_for]).sort()).toEqual([["catalogo", "account"], ["catalogo", "check slot"]])
      one.kill()
      expect(yield* one.exit).toBe("SIGKILL")
      yield* until(() => said.length === 4 ? true : undefined)
      expect((yield* machine.rows("slot")).map(({ project }) => project)).toEqual(["catalogo", "catalogo"])
      other.end("check-1")
      other.end("turn-6")
      expect(yield* other.exit).toBe(0)
      expect(yield* machine.rows("slot")).toEqual([])
      expect(errors).toEqual([])
    }).pipe(Effect.scoped), 60_000)
})
