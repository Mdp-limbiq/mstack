import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Result } from "effect"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { decodeWith, parseYaml } from "../../src/core/schema/codec.ts"
import { Projects } from "../../src/core/schema/machine/machine.ts"
import { Milestones } from "../../src/core/schema/records/milestones.ts"
import { MstackYaml } from "../../src/core/schema/records/mstack-yaml.ts"
import { Project } from "../../src/core/schema/records/project.ts"
import { Files, Git, Processes } from "../../src/core/services/platform.ts"
import type { ProcessId } from "../../src/core/services/platform.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { now, pass, setClock, someDay } from "./clock.ts"
import { makeWorld, outsideTemporary, recordsBranch } from "./world.ts"

describe("a world", () => {
  it.live("has files that the schemas read", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const world = yield* makeWorld({ project: { name: "Otra" }, records: { "notes/x.md": "x" } })
      const read = Effect.fnUntraced(function*(path: string) {
        return Result.getOrThrow(parseYaml(yield* files.read(path)))
      })
      expect(Result.getOrThrow(decodeWith(MstackYaml, "test")(yield* read(join(world.project, "mstack.yaml")))).base).toBe("main")
      expect(Result.getOrThrow(decodeWith(Project, "test")(yield* read(join(world.records, "project.yaml")))).name).toBe("Otra")
      Result.getOrThrow(decodeWith(Milestones, "test")(yield* read(join(world.records, "milestones.yaml"))))
      const projects = decodeWith(Projects, "test")(yield* read(join(world.mstackHome, "projects.yaml")))
      expect(Result.getOrThrow(projects).projects[0]!.path).toBe(world.project)
      expect(yield* files.read(join(world.records, "notes/x.md"))).toBe("x")
    }).pipe(Effect.provide(layerSystem)))

  it.live("has a space in its path, as the folder of a person may", () =>
    Effect.gen(function*() {
      expect((yield* makeWorld()).project).toContain(" ")
      expect((yield* makeWorld({ inside: outsideTemporary })).project).toContain(" ")
    }).pipe(Effect.provide(layerSystem)))

  it.live("starts clean, with the records on a branch that has no history of the product", () =>
    Effect.gen(function*() {
      const git = yield* Git
      const world = yield* makeWorld()
      expect(yield* git.dirtyFiles(world.project)).toEqual([])
      expect(yield* git.mergeBase(world.project, "main", recordsBranch)).toBeUndefined()
      const before = yield* git.resolve(world.project, recordsBranch)
      const after = yield* world.commitRecords({ "notes/y.md": "y" })
      expect((yield* git.commit(world.project, recordsBranch)).commit).toBe(after)
      expect((yield* git.commit(world.project, after)).parents).toEqual([before])
      expect(yield* git.resolve(world.project, "main")).toBe(world.base)
    }).pipe(Effect.provide(layerSystem)))

  it.live("one where mstack never was has nothing of it", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ bare: true, files: { "docs/use.md": null } })
      expect(yield* world.git("ls-files")).toBe("README.md\ncheck.sh\nsrc/dates.txt")
      expect(existsSync(join(world.project, ".mstack"))).toBe(false)
      expect(existsSync(world.mstackHome)).toBe(false)
    }).pipe(Effect.provide(layerSystem)))

  it.live("removes its folders and ends its programs, also the ones that outlive who started them", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const { left, root } = yield* Effect.scoped(Effect.gen(function*() {
        const world = yield* makeWorld()
        const left: ProcessId = yield* Effect.scoped(
          processes.start(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], {
            cleanEnv: true,
            env: world.env,
            outlives: true
          })
        )
        expect(yield* processes.isAlive(left)).toBe(true)
        return { left, root: world.root }
      }))
      expect(yield* processes.isAlive(left)).toBe(false)
      expect(existsSync(root)).toBe(false)
    }).pipe(Effect.provide(layerSystem)))

  it.live("can be outside of the folders that every sandbox opens", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const root = yield* Effect.scoped(Effect.gen(function*() {
        const world = yield* makeWorld({ inside: outsideTemporary })
        for (const open of ["/tmp", "/private/tmp", tmpdir(), yield* files.real(tmpdir())]) {
          expect(world.root.startsWith(`${open}/`)).toBe(false)
        }
        return world.root
      }))
      expect(existsSync(root)).toBe(false)
    }).pipe(Effect.provide(layerSystem)))
})

describe("the clock", () => {
  it.effect("moves only when the test says", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* now).toBe(someDay)
      const waiting = yield* Effect.forkChild(Effect.andThen(Effect.sleep("30 minutes"), now), { startImmediately: true })
      expect(yield* pass("1 hour")).toBe("2026-12-23T13:00:00.000Z")
      expect(yield* Fiber.join(waiting)).toBe("2026-12-23T12:30:00.000Z")
    }))
})
