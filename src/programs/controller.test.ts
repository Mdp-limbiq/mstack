import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect } from "effect"
import { TestClock } from "effect/testing"
import { chmodSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { makeWorld } from "../../test/support/world.ts"
import type { World } from "../../test/support/world.ts"
import type { Caller } from "../core/program/caller.ts"
import { refuseIfNotYours } from "../core/owner/index.ts"
import { findPlace } from "../core/program/find-place.ts"
import { Place } from "../core/program/place.ts"
import { parseYaml, printYaml } from "../core/schema/codec.ts"
import { Files, Locked, Locks, Processes } from "../core/services/platform.ts"
import { hookAnswered } from "../notifier/chat-file.ts"
import type { HookEvent } from "../notifier/chat-file.ts"
import { layerSystem } from "../platform/layer.ts"
import controller from "./controller.ts"
import { actOnce, refusal } from "./owner-side/fixtures/desk.ts"

const caller: Caller = { _tag: "Chat", chats: [] }

type Where = Pick<World, "root" | "home">

const folderOf = (world: Where, name = "chat") =>
  Effect.gen(function*() {
    const folder = join(world.root, name)
    yield* (yield* Files).makeFolder(folder)
    return folder
  })

/** From that folder, in the shell of that chat. */
const from = (world: Where, folder: string, env: Record<string, string> = { CLAUDE_CODE_SESSION_ID: "chat-1" }) =>
  Effect.provideServiceEffect(Place, findPlace({ folder, project: undefined, env: { HOME: world.home, ...env } }))

const yamlOf = (path: string) =>
  Effect.flatMap(Files, (files) => Effect.flatMap(files.read(path), (text) => Effect.fromResult(parseYaml(text)))) as Effect.Effect<any, any, Files>

describe("controller here", () => {
  it.live("registers the chat of a folder, says what it lacks, and changes nothing the second time", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      const files = yield* Files
      const chat = yield* folderOf(world)
      const here = (given: object) => actOnce(controller, "here", { tool: "claude", ...given }, { caller }).pipe(from(world, chat))

      const first = yield* here({ project: [world.project] })
      expect(first).toMatchObject({ projects: ["facturas"], chat: "chat-1", replaced: null })
      expect(first["missing"]).toHaveLength(2)
      expect(first["missing"][0].fix).toContain("mstack brief controller")
      expect(first["missing"][1]).toEqual({ what: "`start`, `prompt`, `stop`: hooks that did not run in this chat", fix: "mstack setup --install, and open the chat again" })
      expect(yield* yamlOf(join(chat, "controller.yaml"))).toMatchObject({ project: world.project, host: null, chat: { tool: "claude", id: "chat-1" } })
      expect((yield* yamlOf(join(world.home, ".mstack", "projects.yaml"))).projects).toEqual([
        { name: "facturas", path: world.project, host: null, controller: yield* files.real(chat) }
      ])

      yield* files.write(join(chat, "CLAUDE.md"), "Al empezar, corre `mstack brief controller`.\n")
      const before = yield* files.read(join(chat, "controller.yaml"))
      const answered = (event: HookEvent) => hookAnswered("claude", "chat-1", event).pipe(from(world, chat))
      yield* answered("start")
      yield* answered("prompt")
      const [stop, ...none] = (yield* here({}))["missing"]
      expect(none).toEqual([])
      expect(stop).toMatchObject({ what: expect.stringContaining("`stop`"), fix: expect.stringContaining("nothing in the first answer of a chat") })
      yield* answered("stop")
      expect(yield* here({})).toEqual({ ...first, missing: [] })
      expect(yield* files.read(join(chat, "controller.yaml"))).toBe(before)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("takes a project that was named by a link, with its real path", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      const chat = yield* folderOf(world)
      symlinkSync(world.project, join(world.root, "enlace"))
      const given = { tool: "claude", project: [join(world.root, "enlace")] }
      expect(yield* actOnce(controller, "here", given, { caller }).pipe(from(world, chat))).toMatchObject({ projects: ["facturas"] })
      expect(yield* yamlOf(join(chat, "controller.yaml"))).toMatchObject({ project: world.project, host: null })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("replaces the chat of the folder, and the one of another folder", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      const given = { tool: "claude", project: [world.project] }
      const one = yield* folderOf(world, "one")
      const two = yield* folderOf(world, "two")
      yield* actOnce(controller, "here", given, { caller }).pipe(from(world, one))
      expect(yield* actOnce(controller, "here", given, { caller }).pipe(from(world, one, as("chat-2")))).toMatchObject({ chat: "chat-2", replaced: "chat-1" })
      expect(yield* actOnce(controller, "here", given, { caller }).pipe(from(world, two, as("chat-3")))).toMatchObject({ chat: "chat-3", replaced: "chat-2" })
      expect((yield* yamlOf(join(one, "controller.yaml"))).chat).toBeNull()
      expect((yield* yamlOf(join(two, "controller.yaml"))).chat.id).toBe("chat-3")
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("keeps the rows of two chats that register at once", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      const names = ["uno", "dos", "tres"]
      yield* Effect.forEach(names, (name) =>
        Effect.gen(function*() {
          const path = yield* folderOf(world, name)
          const chat = yield* folderOf(world, `chat de ${name}`)
          yield* actOnce(controller, "here", { tool: "claude", project: [path] }, { caller }).pipe(from(world, chat))
        }), { concurrency: "unbounded" })
      const { projects } = yield* yamlOf(join(world.home, ".mstack", "projects.yaml"))
      expect(projects.map(({ name }: { name: string }) => name).sort()).toEqual(["dos", "facturas", "tres", "uno"])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("says to run mstack init with or without an old mstack/charter.md", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ bare: true })
      const files = yield* Files
      const chat = yield* folderOf(world)
      const missing = actOnce(controller, "here", { tool: "claude", project: [world.project] }, { caller }).pipe(
        from(world, chat),
        Effect.map((one) => one["missing"][1].fix as string)
      )
      const fix = "mstack init, with `project.yaml` on standard input"
      expect(yield* missing).toBe(fix)
      yield* files.write(join(world.project, "mstack", "charter.md"), "# Facturas\n")
      expect(yield* missing).toBe(fix)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})

/** The chat of each folder that the programs take for the controller. */
const registered = (...folders: ReadonlyArray<string>) =>
  Effect.forEach(folders, (folder) =>
    Effect.gen(function*() {
      const isThere = (yield* (yield* Files).info(join(folder, "controller.yaml"))) !== undefined
      return isThere ? ((yield* yamlOf(join(folder, "controller.yaml"))).chat?.id ?? null) : null
    }))

const as = (id: string) => ({ CLAUDE_CODE_SESSION_ID: id })

/** A home and the folder of a project, with no git: registering a chat asks nothing of it. */
const smallWorld = Effect.gen(function*() {
  const files = yield* Files
  const root = yield* files.temporaryFolder("mstack chats ")
  const [home, project] = [join(root, "home"), join(root, "project")]
  yield* files.makeFolder(home)
  yield* files.write(join(project, "mstack.yaml"), "")
  return { root, home, mstackHome: join(home, ".mstack"), project }
})

describe("one registered chat for each project", () => {
  const program = fileURLToPath(new URL("./owner-side/fixtures/register.ts", import.meta.url))

  // It writes the file of the other folder, `projects.yaml` and its own
  for (const write of [1, 2, 3]) {
    for (const next of ["the same chat repeats it", "the chat that was there comes back"]) {
      it.live(`holds when it is killed after its write ${write} and ${next}`, () =>
        Effect.gen(function*() {
          const world = yield* smallWorld
          const [one, two] = [yield* folderOf(world, "chat uno"), yield* folderOf(world, "chat dos")]
          const here = (folder: string, id: string) =>
            actOnce(controller, "here", { tool: "claude", project: [world.project] }, { caller }).pipe(from(world, folder, as(id)))
          yield* here(one, "chat-1")

          const killed = yield* (yield* Processes).run(process.execPath, [program, "here", "--tool", "claude", "--project", world.project], {
            cwd: two,
            cleanEnv: true,
            env: { HOME: world.home, ...as("chat-2"), DIES_AFTER: String(write) }
          })
          expect(killed).toMatchObject({ exitCode: 137, stdout: "" })
          expect((yield* registered(one, two)).filter((id) => id !== null).length).toBeLessThan(2)

          if (next === "the same chat repeats it") {
            expect(yield* here(two, "chat-2")).toMatchObject({ chat: "chat-2" })
            expect(yield* registered(one, two)).toEqual([null, "chat-2"])
          } else {
            expect(yield* here(one, "chat-1")).toMatchObject({ chat: "chat-1" })
            expect(yield* registered(one, two)).toEqual(["chat-1", null])
          }
        }).pipe(Effect.scoped, Effect.provide(layerSystem)))
    }
  }

  it.live("holds when two folders register the same project at once", () =>
    Effect.gen(function*() {
      const world = yield* smallWorld
      const files = yield* Files
      const locks = yield* Locks
      const [one, two] = [yield* folderOf(world, "chat uno"), yield* folderOf(world, "chat dos")]
      const here = (folder: string, id: string) =>
        actOnce(controller, "here", { tool: "claude", project: [world.project] }, { caller }).pipe(from(world, folder, as(id)))
      const aboutToWrite = yield* Deferred.make<void>()
      const theOther = yield* Deferred.make<void>()

      // The first one stops before its own file, until the second one ends or has to wait for it
      const first = here(one, "chat-1").pipe(Effect.provideService(Files, Files.of({
        ...files,
        write: (path, ...rest) =>
          (path === join(one, "controller.yaml") ? Effect.andThen(Deferred.succeed(aboutToWrite, undefined), Deferred.await(theOther)) : Effect.void).pipe(
            Effect.andThen(files.write(path, ...rest))
          )
      })))
      const second = Deferred.await(aboutToWrite).pipe(
        Effect.andThen(here(two, "chat-2")),
        Effect.provideService(Locks, Locks.of({
          tryHold: (path) => {
            expect(path).toBe(join(world.mstackHome, "projects.yaml.lock"))
            return Effect.tapError(locks.tryHold(path), () => Deferred.succeed(theOther, undefined))
          }
        })),
        Effect.ensuring(Deferred.succeed(theOther, undefined))
      )
      const [, last] = yield* Effect.all([first, second], { concurrency: "unbounded" })
      expect(last).toMatchObject({ chat: "chat-2", replaced: "chat-1" })
      expect(yield* registered(one, two)).toEqual([null, "chat-2"])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("holds when the folder of the other chat cannot be written: nothing changes, and it says what to do", () =>
    Effect.gen(function*() {
      const world = yield* smallWorld
      const files = yield* Files
      const [one, two] = [yield* folderOf(world, "chat uno"), yield* folderOf(world, "chat dos")]
      const here = (folder: string, id: string) =>
        actOnce(controller, "here", { tool: "claude", project: [world.project] }, { caller }).pipe(from(world, folder, as(id)))
      yield* here(one, "chat-1")
      const before = yield* files.read(join(world.mstackHome, "projects.yaml"))
      const file = join(yield* files.real(one), "controller.yaml")
      yield* closed(one, Effect.gen(function*() {
        const error = yield* Effect.flip(here(two, "chat-2"))
        expect(error).toMatchObject({ _tag: "Unavailable", needs: file })
        expect(String(error)).toContain("chat: null")
      }))
      expect(yield* registered(one, two)).toEqual(["chat-1", null])
      expect(yield* files.read(join(world.mstackHome, "projects.yaml"))).toBe(before)

      // As a person writes it, with less than what mstack writes
      yield* files.write(file, `project: ${world.project}\nchat: { tool: claude, id: chat-1 }\n`)
      expect(yield* here(two, "chat-2")).toMatchObject({ replaced: "chat-1" })
      expect(yield* registered(one, two)).toEqual([null, "chat-2"])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("knows its own folder when the row of the project has it by another path", () =>
    Effect.gen(function*() {
      const world = yield* smallWorld
      const files = yield* Files
      const chat = yield* folderOf(world)
      symlinkSync(chat, join(world.root, "enlace"))
      const here = actOnce(controller, "here", { tool: "claude", project: [world.project] }, { caller }).pipe(from(world, chat))
      yield* here
      const file = join(world.mstackHome, "projects.yaml")
      yield* files.write(file, (yield* files.read(file)).replace(yield* files.real(chat), join(world.root, "enlace")))
      expect(yield* here).toMatchObject({ chat: "chat-1", replaced: null })
      expect(yield* registered(chat)).toEqual(["chat-1"])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("a folder has one project, also when two are registered from it at once", () =>
    Effect.gen(function*() {
      const world = yield* smallWorld
      const chat = yield* folderOf(world)
      const other = yield* folderOf(world, "otro")
      const here = (project: string) =>
        Effect.exit(actOnce(controller, "here", { tool: "claude", project: [project] }, { caller }).pipe(from(world, chat)))
      const both = yield* Effect.all([here(world.project), here(other)], { concurrency: "unbounded" })
      expect(both.map(({ _tag }) => _tag).sort()).toEqual(["Failure", "Success"])
      const { project } = yield* yamlOf(join(chat, "controller.yaml"))
      const { projects } = yield* yamlOf(join(world.mstackHome, "projects.yaml"))
      expect(projects.filter((one: { controller: string | null }) => one.controller !== null).map(({ path }: { path: string }) => path)).toEqual([project])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.effect("says who is writing and what to do, when another process does not let go of the lock", () =>
    Effect.gen(function*() {
      const world = yield* smallWorld
      const chat = yield* folderOf(world)
      const lock = join(world.mstackHome, "projects.yaml.lock")
      const here = actOnce(controller, "here", { tool: "claude", project: [world.project] }, { caller }).pipe(from(world, chat))
      const error = yield* Effect.flip(here).pipe(
        Effect.provideService(Locks, Locks.of({ tryHold: (path) => Effect.fail(new Locked({ path })) })),
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second")))
      )
      expect(error).toMatchObject({ _tag: "Unavailable", needs: lock })
      expect(error.message).toMatch(/`mstack controller here` or `mstack init`.*Nothing was changed\. Repeat this/)
      expect(yield* registered(chat)).toEqual([null])
      expect(yield* here).toMatchObject({ chat: "chat-1" })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  for (const [what, text] of [["empty", ""], ["not YAML", "project: x\n  chat: [\n"], ["of another shape", "chat: chat-1\n"]] as const) {
    it.live(`says how to go on when a file that it reads is ${what}, and changes nothing`, () =>
      Effect.gen(function*() {
        const world = yield* smallWorld
        const files = yield* Files
        const [one, two] = [yield* folderOf(world, "chat uno"), yield* folderOf(world, "chat dos")]
        const here = (folder: string, id: string) =>
          actOnce(controller, "here", { tool: "claude", project: [world.project] }, { caller }).pipe(from(world, folder, as(id)))
        yield* here(one, "chat-1")
        const other = join(yield* files.real(one), "controller.yaml")
        const projects = join(world.mstackHome, "projects.yaml")
        const good = yield* files.read(projects)

        yield* files.write(other, text)
        const error = yield* Effect.flip(here(two, "chat-2"))
        expect(error).toMatchObject({ _tag: "Unavailable", needs: other })
        expect(error.message).toContain("Correct that file, or remove it if it is empty, and repeat this")
        expect(yield* files.read(projects)).toBe(good)
        expect(yield* registered(two)).toEqual([null])

        // What it says to do is enough
        yield* files.remove(other)
        expect(yield* here(two, "chat-2")).toMatchObject({ chat: "chat-2" })

        // Finding the project does not look at the format of this one, and writing in it does
        yield* files.write(projects, "projects: []\n")
        const third = yield* Effect.flip(here(one, "chat-3"))
        expect(third).toMatchObject({ _tag: "Unavailable", needs: projects })
        expect(third.message).toContain("Correct that file, or remove it if it is empty, and repeat this")
      }).pipe(Effect.scoped, Effect.provide(layerSystem)))
  }
})

describe("what controller here refuses", () => {
  it.live("no-chat-id, no-project and folder-in-project, and nothing is written", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      const files = yield* Files
      const chat = yield* folderOf(world)
      const say = (folder: string, given: object, env?: Record<string, string>) =>
        refusal(controller, "here", { tool: "claude", ...given }, { caller }).pipe(from(world, folder, env))
      const project = [world.project]
      expect(yield* say(chat, { project }, {})).toBe("no-chat-id")
      expect(yield* say(chat, { project, tool: "codex" })).toBe("no-chat-id")
      expect(yield* say(chat, {})).toBe("no-project")
      expect(yield* say(chat, { project: [join(world.root, "nothing")] })).toBe("no-project")
      // In the project, inside it, and around it
      expect(yield* say(world.project, {})).toBe("folder-in-project")
      expect(yield* say(join(world.project, "src"), { project })).toBe("folder-in-project")
      expect(yield* say(world.root, { project })).toBe("folder-in-project")
      expect(yield* files.info(join(chat, "controller.yaml"))).toBeUndefined()
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("sandbox-cannot-write: a chat of Codex that cannot write where the state is, with what opens it", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      const files = yield* Files
      const chat = yield* folderOf(world)
      const state = join(world.project, ".mstack")
      const say = actOnce(controller, "here", { tool: "codex", project: [world.project] }, { caller }).pipe(
        from(world, chat, { CODEX_THREAD_ID: "thread-1" })
      )
      yield* closed(state, Effect.gen(function*() {
        const error = yield* Effect.flip(say)
        expect(error).toMatchObject({ _tag: "Refused", rule: "sandbox-cannot-write" })
        expect(String((error as { satisfy?: string }).satisfy)).toContain(
          `writable_roots = [${JSON.stringify(state)}, ${JSON.stringify(join(world.home, ".mstack"))}]`
        )
        expect(yield* files.info(join(chat, "controller.yaml"))).toBeUndefined()
      }))
      expect(yield* say).toMatchObject({ chat: "thread-1" })
      expect((yield* files.list(state)).filter((name) => name.startsWith(".probe"))).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("the trial of the sandbox takes out only what it put", () =>
    Effect.gen(function*() {
      const world = yield* smallWorld
      const files = yield* Files
      const [one, two] = [yield* folderOf(world, "chat uno"), yield* folderOf(world, "chat dos")]
      const other = yield* folderOf(world, "otro")
      // Another chat registers the first project of this computer just before the trial cleans up
      const theOther = (yield* Effect.cached(
        actOnce(controller, "here", { tool: "claude", project: [other] }, { caller }).pipe(from(world, two), Effect.provideService(Files, files), Effect.orDie)
      )) as Effect.Effect<unknown>
      yield* actOnce(controller, "here", { tool: "codex", project: [world.project] }, { caller }).pipe(
        from(world, one, { CODEX_THREAD_ID: "thread-1" }),
        Effect.provideService(Files, Files.of({
          ...files,
          remove: (path) => (path.startsWith(world.mstackHome) ? theOther : Effect.void).pipe(Effect.andThen(files.remove(path)))
        }))
      )
      const { projects } = yield* yamlOf(join(world.mstackHome, "projects.yaml"))
      expect(projects.map(({ name }: { name: string }) => name).sort()).toEqual(["otro", "project"])
      expect((yield* files.list(world.mstackHome)).filter((name) => name.startsWith(".probe"))).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("the folder of another project, and what it cannot know which project it is of", () =>
    Effect.gen(function*() {
      const world = yield* smallWorld
      const files = yield* Files
      const chat = yield* folderOf(world)
      const other = yield* folderOf(world, "other")
      const run = (given: object) => actOnce(controller, "here", { tool: "claude", ...given }, { caller }).pipe(from(world, chat))
      const no = (given: object) => Effect.flip(run(given))
      expect(yield* no({ host: "casa" })).toMatchObject({ _tag: "Misused" })
      expect(yield* no({ project: ["facturas"], host: "casa" })).toMatchObject({ rule: "no-project" })
      expect(yield* no({ project: [world.project, join(world.root, "nothing")] })).toMatchObject({ rule: "no-project" })
      expect(yield* files.info(join(chat, "controller.yaml"))).toBeUndefined()

      yield* run({ project: [world.project] })
      expect(yield* no({ project: [other] })).toMatchObject({ _tag: "Misused" })
      // The same path, on another computer
      expect(yield* no({ project: [world.project], host: "casa" })).toMatchObject({ _tag: "Misused" })
      yield* run({ project: [world.project, other] })
      expect(yield* no({ project: [other] })).toMatchObject({ _tag: "Misused", says: expect.stringContaining("project, other") })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("sandbox-cannot-write: a chat of Codex with no network, for a project of a server", () =>
    Effect.gen(function*() {
      const world = yield* smallWorld
      const chat = yield* folderOf(world)
      const say = (env: object) =>
        actOnce(controller, "here", { tool: "codex", project: ["/srv/facturas"], host: "casa" }, { caller }).pipe(
          from(world, chat, { CODEX_THREAD_ID: "thread-1", ...env })
        )
      const error = (yield* Effect.flip(say({ CODEX_SANDBOX_NETWORK_DISABLED: "1" }))) as { rule: string; satisfy: string }
      expect(error).toMatchObject({ rule: "sandbox-cannot-write" })
      expect(error.satisfy).toContain(`writable_roots = [${JSON.stringify(world.mstackHome)}]\nnetwork_access = true`)
      expect(yield* say({})).toMatchObject({ projects: ["facturas"], chat: "thread-1" })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})

describe("a chat for several projects, or for one of a server", () => {
  const rowsOf = (world: { readonly mstackHome: string }) =>
    Effect.map(yamlOf(join(world.mstackHome, "projects.yaml")), ({ projects }) =>
      Object.fromEntries(projects.map((one: { name: string; controller: string | null }) => [one.name, one.controller])) as Record<string, string | null>)
  const here = (world: Where, folder: string, id: string, given: object = {}) =>
    actOnce(controller, "here", { tool: "claude", ...given }, { caller }).pipe(from(world, folder, as(id)))
  const three = Effect.gen(function*() {
    const world = yield* smallWorld
    const files = yield* Files
    const paths: Array<string> = []
    for (const name of ["facturas", "agenda"]) {
      yield* files.write(join(world.root, name, "mstack.yaml"), "")
      paths.push(yield* files.real(join(world.root, name)))
    }
    const [all, own] = [yield* files.real(yield* folderOf(world, "todos")), yield* files.real(yield* folderOf(world, "uno solo"))]
    return { world, files, facturas: paths[0]!, agenda: paths[1]!, all, own }
  })

  it.live("writes the names of its projects, and registers a new chat for all with nothing given", () =>
    Effect.gen(function*() {
      const { all, agenda, facturas, files, world } = yield* three
      expect(yield* here(world, all, "chat-1", { project: [facturas, agenda, facturas] })).toMatchObject({ projects: ["facturas", "agenda"], replaced: null })
      expect(yield* yamlOf(join(all, "controller.yaml"))).toMatchObject({ format: "2.0", projects: ["facturas", "agenda"], chat: { id: "chat-1" } })
      expect(yield* rowsOf(world)).toEqual({ facturas: all, agenda: all })
      // As after `/clear`
      expect(yield* here(world, all, "chat-2")).toMatchObject({ projects: ["facturas", "agenda"], chat: "chat-2", replaced: "chat-1" })
      expect((yield* yamlOf(join(all, "controller.yaml"))).projects).toEqual(["facturas", "agenda"])

      // By their names, and with one less: that one has no controller now
      yield* files.write(join(world.root, "tercero", "mstack.yaml"), "")
      expect(yield* here(world, all, "chat-2", { project: ["facturas", join(world.root, "tercero")] })).toMatchObject({ projects: ["facturas", "tercero"], replaced: null })
      expect(yield* rowsOf(world)).toEqual({ facturas: all, agenda: null, tercero: all })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("a project that gets a controller of its own leaves the portfolio, which goes on with the others and reads that one", () =>
    Effect.gen(function*() {
      const { all, agenda, facturas, own, world } = yield* three
      yield* here(world, all, "chat-1", { project: [facturas, agenda] })
      expect(yield* here(world, own, "chat-2", { project: [agenda] })).toMatchObject({ projects: ["agenda"], replaced: "chat-1" })
      expect(yield* rowsOf(world)).toEqual({ facturas: all, agenda: own })
      expect(yield* registered(all, own)).toEqual(["chat-1", "chat-2"])

      // The portfolio registers again, and takes nothing from that chat
      const again = yield* here(world, all, "chat-3")
      expect(again).toMatchObject({ projects: ["facturas", "agenda"], replaced: "chat-1" })
      expect(again["missing"]).toContainEqual({ what: expect.stringContaining(`agenda has a controller of its own in ${own}`), fix: expect.stringContaining("chat: null") })
      expect(yield* rowsOf(world)).toEqual({ facturas: all, agenda: own })
      expect(yield* registered(all, own)).toEqual(["chat-3", "chat-2"])
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("the folder of one project gets others", () =>
    Effect.gen(function*() {
      const { all, agenda, facturas, world } = yield* three
      yield* here(world, all, "chat-1", { project: [facturas] })
      expect(yield* here(world, all, "chat-1", { project: [facturas, agenda] })).toMatchObject({ projects: ["facturas", "agenda"], replaced: null })
      const file = yield* yamlOf(join(all, "controller.yaml"))
      expect(file.projects).toEqual(["facturas", "agenda"])
      expect(file).not.toHaveProperty("project")
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("a project of a server is known by its path there, and nothing here looks at it", () =>
    Effect.gen(function*() {
      const { all, agenda, files, own, world } = yield* three
      yield* files.write(join(own, "CLAUDE.md"), "Al empezar, corre `mstack brief controller`.\n")
      const first = yield* here(world, own, "chat-1", { project: ["/srv/facturas"], host: "casa" })
      expect(first).toMatchObject({ projects: ["facturas"], replaced: null })
      expect(first["missing"]).toHaveLength(1)
      expect(yield* yamlOf(join(own, "controller.yaml"))).toMatchObject({ project: "/srv/facturas", host: "casa" })
      expect((yield* yamlOf(join(world.mstackHome, "projects.yaml"))).projects).toEqual([{ name: "facturas", path: "/srv/facturas", host: "casa", controller: own }])
      // The same folder, written another way
      expect(yield* here(world, own, "chat-1", { project: ["/srv//facturas/"], host: "casa" })).toMatchObject({ projects: ["facturas"], replaced: null })
      expect(yield* rowsOf(world)).toEqual({ facturas: own })
      expect(yield* here(world, own, "chat-2")).toMatchObject({ projects: ["facturas"], replaced: "chat-1" })
      // Together with one of this computer, by its name
      expect(yield* here(world, all, "chat-3", { project: ["facturas", agenda] })).toMatchObject({ projects: ["facturas", "agenda"] })
      expect(yield* rowsOf(world)).toEqual({ facturas: own, agenda: all })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  /** The name of the project of a chat, as every program finds it from its folder. */
  const nameFrom = (world: Where, folder: string) =>
    Effect.flatMap(Place, (place) => Effect.map(place.project, ({ name }) => name as string)).pipe(from(world, folder))
  const rowFile = (path: string, host: string | null) =>
    printYaml({ format: "2.0", projects: [{ name: "cobros", path, host, controller: null }] })

  it.live("is known by a row of `projects.yaml` that was written another way, and keeps its name", () =>
    Effect.gen(function*() {
      const { agenda, files, own, world } = yield* three
      const rows = join(world.mstackHome, "projects.yaml")
      yield* files.write(rows, rowFile("/srv//facturas/", "casa"))
      expect(yield* here(world, own, "chat-1", { project: ["/srv/facturas"], host: "casa" })).toMatchObject({ projects: ["cobros"] })
      expect((yield* yamlOf(rows)).projects).toEqual([{ name: "cobros", path: "/srv/facturas", host: "casa", controller: own }])
      expect(yield* nameFrom(world, own)).toBe("cobros")

      // One of this computer, by a link to its folder
      const link = join(world.root, "enlace")
      symlinkSync(agenda, link)
      const other = yield* files.real(yield* folderOf(world, "otro chat"))
      yield* files.write(rows, rowFile(link, null))
      expect(yield* here(world, other, "chat-2", { project: [agenda] })).toMatchObject({ projects: ["cobros"] })
      expect(yield* nameFrom(world, other)).toBe("cobros")
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.live("is known by a `controller.yaml` that was written another way", () =>
    Effect.gen(function*() {
      const { files, own, world } = yield* three
      const file = join(own, "controller.yaml")
      yield* files.write(join(world.mstackHome, "projects.yaml"), rowFile("/srv/facturas", "casa"))
      yield* files.write(
        file,
        printYaml({ format: "2.0", project: "/srv//facturas/", host: "casa", chat: { tool: "claude", id: "chat-1", registered_at: "2026-12-23T10:00:00.000Z" } })
      )
      // It is the same project, so the folder is not of another one, and the same chat
      expect(yield* here(world, own, "chat-1", { project: ["/srv/facturas"], host: "casa" })).toMatchObject({ projects: ["cobros"], replaced: null })
      expect(yield* yamlOf(file)).toMatchObject({ project: "/srv/facturas", host: "casa", chat: { id: "chat-1" } })
      expect(yield* nameFrom(world, own)).toBe("cobros")
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  describe("with two rows of one project, written by hand", () => {
    type Row = readonly [name: string, path: string, controller: string | null]
    const writeRows = (world: { readonly mstackHome: string }, rows: ReadonlyArray<Row>) =>
      Effect.flatMap(Files, (files) =>
        files.write(
          join(world.mstackHome, "projects.yaml"),
          printYaml({ format: "2.0", projects: rows.map(([name, path, controller]) => ({ name, path, host: null, controller })) })
        ))
    const linked = Effect.gen(function*() {
      const its = yield* three
      const link = join(its.world.root, "enlace")
      symlinkSync(its.agenda, link)
      return { ...its, link }
    })

    it.live("keeps the one that has this folder, also when both have the same path", () =>
      Effect.gen(function*() {
        const { agenda, link, own, world } = yield* linked
        for (const path of [link, agenda]) {
          yield* writeRows(world, [["uno", path, null], ["dos", agenda, own]])
          expect(yield* here(world, own, "chat-1", { project: [agenda] })).toMatchObject({ projects: ["dos"], replaced: null })
          expect(yield* rowsOf(world)).toEqual({ uno: null, dos: own })
          // The name that every program finds from the folder is the one that was registered
          expect(yield* nameFrom(world, own)).toBe("dos")
          expect(yield* here(world, own, "chat-1")).toMatchObject({ projects: ["dos"], replaced: null })
        }
      }).pipe(Effect.scoped, Effect.provide(layerSystem)))

    it.live("takes the place of the chat of another folder, whichever row names it", () =>
      Effect.gen(function*() {
        const { all, agenda, link, own, world } = yield* linked
        yield* writeRows(world, [["dos", agenda, null]])
        yield* here(world, all, "chat-1", { project: [agenda] })
        yield* writeRows(world, [["uno", link, null], ["dos", agenda, all]])
        expect(yield* here(world, own, "chat-2", { project: [agenda] })).toMatchObject({ projects: ["dos"], replaced: "chat-1" })
        expect(yield* registered(all, own)).toEqual([null, "chat-2"])
        expect(yield* rowsOf(world)).toEqual({ uno: null, dos: own })

        // Each row with a chat of its own: only one is left
        yield* here(world, all, "chat-1", { project: [agenda] })
        yield* writeRows(world, [["uno", link, own], ["dos", agenda, all]])
        const third = yield* (yield* Files).real(yield* folderOf(world, "tercero"))
        yield* here(world, third, "chat-3", { project: [agenda] })
        expect(yield* registered(all, own)).toEqual([null, null])
        expect(yield* rowsOf(world)).toEqual({ uno: third, dos: null })
      }).pipe(Effect.scoped, Effect.provide(layerSystem)))

    it.live("keeps the one that has this folder when the first one has another", () =>
      Effect.gen(function*() {
        const { all, agenda, link, own, world } = yield* linked
        yield* here(world, all, "chat-1", { project: [agenda] })
        for (const path of [link, agenda]) {
          yield* writeRows(world, [["uno", path, all], ["dos", agenda, own]])
          expect(yield* here(world, own, "chat-2", { project: [agenda] })).toMatchObject({ projects: ["dos"] })
          expect(yield* rowsOf(world)).toEqual({ uno: null, dos: own })
          expect(yield* nameFrom(world, own)).toBe("dos")
          expect(yield* registered(all, own)).toEqual([null, "chat-2"])
        }
      }).pipe(Effect.scoped, Effect.provide(layerSystem)))

    it.live("not-yours: a portfolio that names the row that was left with no controller does not write there", () =>
      Effect.gen(function*() {
        const { all, agenda, facturas, link, own, world } = yield* linked
        /** The rule that says no to the chat of that folder, or undefined. */
        const refusedIn = (folder: string, id: string, project: string) =>
          refuseIfNotYours({ _tag: "Controller", tool: "claude", chat: id }).pipe(
            Effect.as(undefined),
            Effect.catchTag("Refused", ({ rule }) => Effect.succeed(rule)),
            Effect.provideServiceEffect(Place, findPlace({ folder, project, env: { HOME: world.home } }))
          )
        yield* here(world, all, "chat-1", { project: [agenda, facturas] })
        yield* writeRows(world, [["uno", link, all], ["agenda", agenda, all], ["facturas", facturas, all]])
        expect(yield* here(world, own, "chat-3", { project: [agenda] })).toMatchObject({ projects: ["uno"], replaced: "chat-1" })
        for (const its of ["uno", "agenda", agenda]) {
          expect([its, yield* refusedIn(all, "chat-1", its), yield* refusedIn(own, "chat-3", its)]).toEqual([its, "not-yours", undefined])
        }
        expect(yield* refusedIn(all, "chat-1", "facturas")).toBeUndefined()

        // It registers again, and only reads it by the name that is left
        expect(yield* here(world, all, "chat-1")).toMatchObject({ projects: ["uno", "facturas"], replaced: null })
        expect(yield* registered(all, own)).toEqual(["chat-1", "chat-3"])
        expect(yield* refusedIn(all, "chat-1", "agenda")).toBe("not-yours")
      }).pipe(Effect.scoped, Effect.provide(layerSystem)))

    it.live("a portfolio only reads the one that has a chat of its own, whichever row names it", () =>
      Effect.gen(function*() {
        const { all, agenda, facturas, link, own, world } = yield* linked
        yield* here(world, own, "chat-1", { project: [agenda] })
        yield* writeRows(world, [["uno", link, null], ["dos", agenda, own], ["facturas", facturas, null]])
        const its = yield* here(world, all, "chat-2", { project: [facturas, agenda] })
        expect(its).toMatchObject({ projects: ["facturas", "dos"], replaced: null })
        expect(its["missing"]).toContainEqual({ what: expect.stringContaining(`dos has a controller of its own in ${own}`), fix: expect.any(String) })
        expect(yield* registered(all, own)).toEqual(["chat-2", "chat-1"])
        expect(yield* rowsOf(world)).toEqual({ uno: null, dos: own, facturas: all })
      }).pipe(Effect.scoped, Effect.provide(layerSystem)))

    it.live("a portfolio that names both has it once when it registers again", () =>
      Effect.gen(function*() {
        const { all, agenda, facturas, files, link, world } = yield* linked
        yield* writeRows(world, [["uno", link, all], ["dos", agenda, all], ["facturas", facturas, all]])
        const file = join(all, "controller.yaml")
        yield* files.write(file, printYaml({ format: "2.0", projects: ["uno", "facturas", "dos"], chat: null }))
        expect(yield* here(world, all, "chat-1")).toMatchObject({ projects: ["uno", "facturas"] })
        expect((yield* yamlOf(file)).projects).toEqual(["uno", "facturas"])
        expect(yield* rowsOf(world)).toEqual({ uno: all, dos: null, facturas: all })
      }).pipe(Effect.scoped, Effect.provide(layerSystem)))
  })
})

/** Nobody can write in that folder while `body` runs. */
const closed = <A, E, R>(folder: string, body: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(Effect.sync(() => chmodSync(folder, 0o500)), () => body, () => Effect.sync(() => chmodSync(folder, 0o700)))
