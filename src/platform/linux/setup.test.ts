import { describe, expect, it } from "@effect/vitest"
import { Console, Effect, Layer, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Call } from "../../core/program/contract.ts"
import { findPlace } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import { printYaml } from "../../core/schema/codec.ts"
import type { Uuid } from "../../core/schema/ids.ts"
import { Stores } from "../../core/services/store.ts"
import { layerStores } from "../../core/state/index.ts"
import { ownerText } from "../../owner-text/index.ts"
import setup from "../../programs/setup.ts"
import { storeOf } from "../../programs/setup/copies.ts"
import { Installed } from "../../programs/setup/installed.ts"
import { Isolation } from "../../programs/setup/isolation.ts"
import type { Row } from "../../programs/setup/look.ts"
import { ToStart } from "../../programs/setup/services.ts"
import { layerSystem } from "../layer.ts"
import { layerLinux, Linux } from "./fixtures/linux.ts"

// `mstack setup`, as it is, on a server that has a project: only what is of the system is another one.

const label = "mstack@facturas.service"

const makeServer = Effect.gen(function*() {
  const root = realpathSync(yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "mstack a server "))),
    (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true }))
  ))
  const [home, bin, release, project] = ["home", "bin", "release", "projects/facturas"].map((name) => join(root, name)) as [string, string, string, string]
  for (const folder of [bin, join(release, "dist"), join(home, ".mstack"), join(project, ".mstack", "state")]) mkdirSync(folder, { recursive: true, mode: 0o700 })
  const script = (path: string, text: string) => writeFileSync(path, `#!/bin/sh\n${text}\n`, { mode: 0o755 })
  script(join(bin, "node"), "echo v26.13.1")
  script(join(bin, "git"), "echo git version 2.47.3")
  script(join(bin, "npm"), "if [ \"$1\" = pack ]; then echo x > \"$4/mstack.tgz\"; else echo 12.0.0; fi")
  script(join(release, "dist", "mstack.mjs"), "exit 0")
  writeFileSync(join(release, "package.json"), JSON.stringify({ name: "mstack", version: "2.0.0" }))
  writeFileSync(join(home, ".mstack", "projects.yaml"), printYaml({ format: "2.0", projects: [{ name: "facturas", path: project, host: null, controller: null }] }))
  yield* Effect.flatMap(Stores, (stores) => stores.open(project)).pipe(Effect.scoped, Effect.provide(layerStores.pipe(Layer.provide(layerSystem))))

  const linux = yield* Layer.build(layerLinux(home))
  const its = yield* Effect.provideContext(Linux, linux)
  const wanted = () => {
    try {
      return readFileSync(join(project, ".mstack", "host", "wanted"), "utf8").trim()
    } catch {
      return "run"
    }
  }
  // The `supervise` of this server: it ends by itself when it is asked to, and its dsh writes that it is there
  its.goesOn = (text) => !text.includes("\"supervise\"") || wanted() !== "stop"
  its.onStart = (text) => {
    if (!text.includes("\"supervise\"")) return
    const db = new DatabaseSync(storeOf(project), { timeout: 2000 })
    db.prepare("insert or replace into service (name, pid, pid_started_at, seen_at) values ('dsh', 1, 'now', ?)").run(new Date().toISOString())
    db.close()
  }

  const isolation = { broken: undefined as string | undefined }
  const quiet: Console.Console = Object.assign(Object.create(console) as Console.Console, { error: () => {} })
  const run = (flags: { readonly install?: true; readonly remove?: true } = {}) => {
    const call: Call = { caller: { _tag: "Owner", inputIsTerminal: true }, requestId: randomUUID() as Uuid }
    const layer = layerStores.pipe(
      Layer.provideMerge(Layer.mergeAll(
        // The last one wins: its `Processes` is only for what is of the system
        Layer.succeedContext(linux),
        layerSystem,
        ownerText("es"),
        Layer.succeed(Installed, { release: { version: "2.0.0", root: release, program: join(release, "dist", "mstack.mjs") }, nodeVersion: "26.13.1", node: join(bin, "node") }),
        Layer.succeed(Isolation, { attempt: () => Effect.sync(() => ({ open: [], broken: isolation.broken, writer: true })) })
      )),
      Layer.provideMerge(Layer.effect(Place, findPlace({ folder: project, project: undefined, env: { HOME: home, PATH: bin, LANG: "es_ES.UTF-8" } })))
    )
    return Stream.runCollect(setup.run("only", flags, call) as Stream.Stream<Row, any, any>).pipe(
      Effect.provide(layer),
      Effect.provideService(ToStart, "1 second"),
      Effect.provideService(Console.Console, quiet)
    ) as unknown as Effect.Effect<ReadonlyArray<Row>, Error>
  }
  return { home, isolation, its, project, run, units: join(home, ".config", "systemd", "user"), wanted }
})

const of = (rows: ReadonlyArray<Row>, what: string) => rows.find((row) => row.what.includes(what))!

describe("mstack setup on a server", () => {
  it.live("shows the unit, installs it, finds it there, and takes it out with all that it brought", () =>
    Effect.gen(function*() {
      const { home, its, project, run, units, wanted } = yield* makeServer
      const inHome = () => readdirSync(home, { recursive: true, encoding: "utf8" }).sort()
      const before = inHome()

      const first = of(yield* run(), "el servicio de facturas")
      expect(first.state).toBe("missing")
      expect(first.says).toContain(join(units, label))
      expect(first.says).toContain(`"supervise" "--project" "${project}"`)
      expect(its.asked).toEqual([])

      const installed = yield* run({ install: true })
      expect(["el servicio de facturas", "el servicio de avisos"].map((what) => of(installed, what).state)).toEqual(["written", "written"])
      expect(of(installed, "el servicio de facturas").says).toContain("el computador arranca")
      expect([...its.runs.keys()].sort()).toEqual([label, "mstack@notifier.service"])
      expect(its.files.has("/var/lib/systemd/linger/ana")).toBe(true)

      const after = yield* run()
      expect(after.filter(({ state, what }) => state === "missing" && what.includes("servicio"))).toEqual([])
      const asked = its.asked.length
      yield* run({ install: true })
      expect(its.asked).toHaveLength(asked)

      const removed = yield* run({ remove: true })
      expect(["el servicio de facturas", "el servicio de avisos"].map((what) => of(removed, what).state)).toEqual(["removed", "removed"])
      expect(its.runs.size).toBe(0)
      expect(its.files.has("/var/lib/systemd/linger/ana")).toBe(false)
      expect(wanted()).toBe("run")
      expect(inHome()).toEqual(before)
    }).pipe(Effect.scoped))

  it.live("says the command that opens the sandbox, and installs nothing without it", () =>
    Effect.gen(function*() {
      const { isolation, its, run } = yield* makeServer
      isolation.broken = "bwrap: setting up uid map: Permission denied"
      its.refuses.set("bwrap", { says: isolation.broken, left: 1 })
      its.files.set("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "1\n")
      const rows = yield* run()
      expect(of(rows, "el aislamiento")).toMatchObject({ state: "missing", fix: expect.stringContaining("apparmor_parser") })
      expect(rows.filter(({ fix, says }) => /Mac\b|macOS|xcode/.test(`${says} ${fix ?? ""}`))).toEqual([])
      expect((yield* Effect.flip(run({ install: true }))).message).toContain("Permission denied")
      expect(its.runs.size).toBe(0)
    }).pipe(Effect.scoped))
})
