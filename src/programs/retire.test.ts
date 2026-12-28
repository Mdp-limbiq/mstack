import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Fiber, Layer, Stream } from "effect"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { outsideTemporary } from "../../test/support/world.ts"
import type { Caller } from "../core/program/caller.ts"
import { program } from "../core/program/contract.ts"
import { Place } from "../core/program/place.ts"
import { retire as contract } from "../core/program/contracts/retire.ts"
import { printYaml } from "../core/schema/codec.ts"
import { Commit } from "../core/schema/ids.ts"
import { Files, Git, Platform, Processes } from "../core/services/platform.ts"
import { Records } from "../core/services/records.ts"
import { Store } from "../core/services/store.ts"
import { Workspaces } from "../core/services/workspaces.ts"
import { callProgram, generalCto, owner, refusalOf, role } from "../core/tree/fixtures/call.ts"
import { layerQueueOf, layerShop, recordsOf, Shop } from "../core/tree/fixtures/shop.ts"
import type { ShopOptions } from "../core/tree/fixtures/shop.ts"
import { DshProgram } from "../dsh/supervisor/outside/dsh-program.ts"
import { supervise } from "../dsh/supervisor/outside/supervise.ts"
import { modeWanted, wantMode } from "../dsh/supervisor/wanted.ts"
import { Ask } from "../notifier/ask.ts"
import { chatFiles } from "../notifier/layers.ts"
import { layerSystem } from "../platform/layer.ts"
import { layerMac, Mac } from "../platform/macos/fixtures/mac.ts"
import answer from "./answer.ts"
import askOwner from "./ask-owner.ts"
import inbox from "./inbox.ts"
import retireProgram from "./retire.ts"
import { installService } from "./setup/services.ts"
import { Installed } from "./setup/installed.ts"

const options = [
  { key: "A", text: "Se termina", cost: "No cuesta dinero", recommended: true, sets: { retire: true } },
  { key: "B", text: "Sigue", cost: "No cuesta dinero" }
]
/** As in the project: the general CTO asks, and the owner's chat shows it and says what they answered. */
const decides = Effect.fnUntraced(function*(option: "A" | "B" = "A") {
  const { answers: [asked] } = yield* callProgram(askOwner, generalCto, { kind: "product", question: `¿Se termina el proyecto? (${option})`, case: "Ya nadie lo usa.", options })
  const { answers: [item] } = yield* callProgram(inbox, controller, {})
  yield* callProgram(inbox, controller, { shown: item!["mark"] })
  yield* callProgram(answer, controller, { decision: asked!["id"], option, words: "Eso" })
  return item!["text"] as string
})
const costs = (how_to_close: string | null) => ({
  "costs.md": `---\n${printYaml({ format: "2.0", rev: 1, services: [
    { name: "Servidor", paid_by_month: 12, account: "la de la empresa", how_to_close },
    { name: "Dominio de prueba", paid_by_month: 0, account: "la de la empresa", how_to_close: null }
  ] })}---\n# Costos\n`
})

const controller: Caller = { _tag: "Controller", tool: "claude", chat: "chat-1" }
/** For what is only of one project that is here. */
const asksNobody = Layer.succeed(Ask, { ask: () => Stream.die("no other program is asked"), sendKept: () => Effect.succeed([]), keepPorts: () => Effect.void })

/** The program with a launchd that only writes down. */
const retire = program(contract, retireProgram.handlers as never, Layer.empty as never)

const retireTest = (name: string, recordFiles: Readonly<Record<string, string>>, test: Effect.Effect<unknown, unknown, any>, mstackYaml: ShopOptions["mstackYaml"] = {}) =>
  it.live(name, () => {
    // Its launchd, and not its programs: the ones of the project are real
    const mac = Layer.unwrap(Effect.gen(function*() {
      const its = yield* Layer.build(layerMac((yield* Shop).home))
      return Layer.merge(Layer.succeed(Platform, Context.get(its, Platform)), Layer.succeed(Mac, Context.get(its, Mac)))
    }))
    const base = layerShop({ recordFiles, mstackYaml, inside: outsideTemporary })
    const layer = Layer.mergeAll(mac, chatFiles, asksNobody).pipe(Layer.provideMerge(base))
    return test.pipe(Effect.provide(layer)) as Effect.Effect<any, any>
  }, 120_000)

const projectsYaml = Effect.map(Shop, ({ mstackHome }) => join(mstackHome, "projects.yaml"))
const isKnown = Effect.gen(function*() {
  const { project } = yield* Shop
  const path = join(project, "..", "other")
  mkdirSync(path, { recursive: true })
  const both = [{ name: "facturas", path: project, host: null, controller: null }, { name: "other", path, host: null, controller: null }]
  yield* (yield* Files).write(yield* projectsYaml, printYaml({ format: "2.0", projects: both }))
})
const its = Effect.map(projectsYaml, (path) => readFileSync(path, "utf8"))

describe("retire", () => {
  retireTest("refuses with an open change, with a service that nobody can close, and for whoever is not on the side of the owner", {
    ...recordsOf("dates")
  }, Effect.gen(function*() {
    yield* isKnown
    expect(yield* refusalOf(retire, generalCto, {})).toBe("not-yours")
    expect(yield* refusalOf(retire, role("writer", "writer/dates", { change: "dates" }), {})).toBe("not-yours")
    // The store does not know it: its record does
    expect(yield* refusalOf(retire, owner, {})).toBe("open-change")
    expect(yield* its).toContain("facturas")
    expect(yield* modeWanted).toBe("run")
  }))

  retireTest("refuses while a paid service does not say how it is closed", costs(null), Effect.gen(function*() {
    expect(yield* refusalOf(retire, owner, {})).toBe("service-without-close")
  }))

  retireTest("refuses when the owner did not decide it, whatever their words were", costs("En el panel"), Effect.gen(function*() {
    expect(yield* refusalOf(retire, owner, {})).toBe("no-decision")
    expect(yield* decides("B")).toContain("A. (recomiendo) Se termina. Costo: No cuesta dinero. Termina el proyecto, sin borrar nada.")
    expect(yield* refusalOf(retire, owner, {})).toBe("no-decision")
    expect(yield* modeWanted).toBe("run")
  }))

  retireTest("with the supervisor stopped: saves, takes out the service and the project, deletes nothing and says where all is", {
    ...costs("En el panel, «Cerrar cuenta»")
  }, Effect.gen(function*() {
    yield* decides()
    const { base, home, mstackHome, project } = yield* Shop
    yield* isKnown
    const mac = yield* Mac
    const folder = yield* (yield* Workspaces).make("ended-dates" as never, Commit.make(base))
    writeFileSync(join(folder, "half.txt"), "half")
    // What a supervisor that was killed leaves: nobody has the lease, and a program is still at work in a folder of it
    const processes = yield* Processes
    const left = yield* processes.start("sleep", ["600"], { cwd: folder, outlives: true })
    yield* (yield* Store).transaction((tx) => tx.insert("process", {
      id: crypto.randomUUID() as never, purpose: "check", session: null, marker: "dates", group: null, pid: left.pid, pid_started_at: left.startedAt, state: "running"
    } as never))
    const release = { version: "2.0.0", root: home, program: join(home, "mstack.mjs") }
    yield* installService({ name: "facturas", path: project }, release.program).pipe(
      Effect.provideService(Installed, { release, nodeVersion: "26.13.1", node: process.execPath })
    )
    expect([...mac.loaded.keys()]).toEqual(["com.mstack.facturas"])
    yield* wantMode("stop")
    mac.goesOn = () => false

    const { answers, code } = yield* callProgram(retire, owner, {})
    expect(code).toBe(0)
    const where = Object.fromEntries(answers.map((one) => [one["what"], one["where"]]))
    expect(where).toMatchObject({
      "the product": project,
      "the records": `the branch mstack/records of ${project}`,
      "the store, the conversations and the logs": join(project, ".mstack"),
      "to close by the owner, Servidor": "En el panel, «Cerrar cuenta». USD 12 each month, of the account la de la empresa"
    })
    expect(yield* (yield* Git).readFile(project, "refs/mstack/saves/ended-dates", "half.txt")).toBe("half")
    expect(yield* processes.isAlive(left)).toBe(false)
    expect([...mac.loaded.keys()]).toEqual([])
    expect(yield* its).not.toContain("facturas")
    expect(yield* its).toContain("other")
    for (const one of [folder, join(project, ".mstack", "state", "state.db"), join(project, "mstack.yaml"), mstackHome]) expect(existsSync(one), one).toBe(true)

    // Again, as after one that was killed before its answer
    expect((yield* callProgram(retire, owner, {})).answers).toEqual(answers)
  }))

  retireTest("finishes what a program that was killed left halfway, because nobody will after it", {}, Effect.gen(function*() {
    yield* isKnown
    yield* decides()
    const store = yield* Store
    const records = yield* Records
    // The answer to another one is cut: the store has what it was going to write, and the records do not
    const { answers: [other] } = yield* callProgram(askOwner, generalCto, {
      kind: "product", question: "¿Se guarda el dominio?", case: "Vence en marzo.", options: [{ key: "A", text: "Sí", cost: "USD 12", recommended: true }, { key: "B", text: "No", cost: "Nada" }]
    })
    const { answers: [item] } = yield* callProgram(inbox, controller, {})
    yield* callProgram(inbox, controller, { shown: item!["mark"] })
    const dies = Records.of({ ...records, write: () => Effect.die("it was killed") })
    yield* Effect.exit(callProgram(answer, controller, { decision: other!["id"], option: "A", words: "Sí" }).pipe(Effect.provideService(Records, dies)))
    const stateOf = Effect.map(records.get("decision", other!["id"] as string), ({ value }) => value.header.state)
    expect(yield* stateOf).not.toBe("answered")
    expect(yield* store.rows("intent", { done_at: null })).toMatchObject([{ kind: "answer", subject: other!["id"] }])

    expect((yield* callProgram(retire, owner, {})).code).toBe(0)
    expect(yield* stateOf).toBe("answered")
    expect(yield* store.rows("intent", { done_at: null })).toEqual([])
  }))

  retireTest("sends the records that no program sent", {}, Effect.gen(function*() {
    yield* isKnown
    const { git, project, root } = yield* Shop
    // Decided by programs that ended when there was no remote, so nobody that is alive has a reason to send it
    const place = yield* Place
    yield* decides().pipe(Effect.provide(layerQueueOf.pipe(Layer.provideMerge(Layer.succeed(Place, place)), Layer.provideMerge(layerSystem)), { local: true }))
    const remote = join(root, "remote.git")
    yield* git("init", "--quiet", "--bare", remote)
    yield* git("remote", "add", "origin", remote)
    expect((yield* callProgram(retire, owner, {})).code).toBe(0)
    const at = (repo: string) => Effect.flatMap(Git, (its) => its.resolve(repo, "refs/heads/mstack/records"))
    yield* Effect.repeat(Effect.andThen(Effect.sleep("50 millis"), at(remote)), { until: (theirs) => theirs !== undefined })
    expect(yield* at(remote)).toBe(yield* at(project))
  }), { merge: { push: "origin" } })

  retireTest("with the supervisor at work: it is quiet first, it ends, and what was opened meanwhile gives all back", {}, Effect.gen(function*() {
    yield* decides()
    const { env, mstackHome, project } = yield* Shop
    yield* isKnown
    const store = yield* Store
    const running = yield* Effect.forkChild(supervise({}, { _tag: "Service" }).pipe(
      Effect.provideService(DshProgram, {
        prepare: Effect.succeed({ program: process.execPath, args: [join(import.meta.dirname, "../dsh/supervisor/fixtures/acts-as-dsh.ts"), project, mstackHome], env })
      })
    ))
    const orItsEnd = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.raceFirst(work, Effect.andThen(Fiber.join(running), Effect.die("it ended")))
    const dsh = yield* orItsEnd(store.waitFor(Effect.map(store.row("service", { name: "dsh" }), (row) => row?.pid == null ? undefined : row)))

    // Its CTO opens one while it is being asked to be quiet
    const files = yield* Files
    const opensOne = Effect.succeed({ ...files, write: (path: string, ...rest: [string, number?]) =>
      Effect.andThen(
        path.endsWith("/host/wanted") && rest[0].startsWith("pause")
          ? Effect.orDie(store.transaction((tx) => tx.insert("change", {
            name: "late", item: null, line: "web", kind: "fix", writer: "writer/late", opened_base: "1".repeat(40), into: null, swarm: false,
            state: "opening", touches: [], opened_at: "2026-12-22T10:00:00.000Z", ended_at: null
          } as never)))
          : Effect.void,
        files.write(path, ...rest)
      ) } as Files["Service"])
    expect(yield* refusalOf(retire, owner, {}).pipe(Effect.provide(Layer.effect(Files, opensOne)))).toBe("open-change")
    expect(yield* modeWanted).toBe("run")
    expect(yield* its).toContain("facturas")

    yield* store.transaction((tx) => tx.remove("change", { name: "late" as never }))
    expect((yield* orItsEndOrDone(running, callProgram(retire, owner, {}))).code).toBe(0)
    expect(yield* Fiber.join(running)).toEqual({ state: "stopped" })
    expect(yield* (yield* Processes).isAlive({ pid: dsh.pid!, startedAt: dsh.pid_started_at! })).toBe(false)
    expect(yield* its).not.toContain("facturas")
    // It does not start again with the computer
    expect(yield* modeWanted).toBe("stop")
  }))
})

/** The supervisor ends well while this is at work, and if it fails that is the end of the test. */
const orItsEndOrDone = <A, E, R, B, E2>(running: Fiber.Fiber<B, E2>, work: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(work, Effect.andThen(Fiber.join(running), Effect.never))
