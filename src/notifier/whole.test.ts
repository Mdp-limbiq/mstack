import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Scope } from "effect"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { layerSystem } from "../platform/layer.ts"
import type { OpenChat, Options } from "./fixtures/application.ts"
import { build, makeComputer } from "./fixtures/computer.ts"
import { itemFile, requestFile } from "../programs/owner-side/fixtures/desk.ts"
import { replacedLine, wakeLine } from "./lines.ts"

// The waking from end to end: what was built, as real processes, over a real project. The application is a stand-in.

const scope = Effect.runSync(Scope.make())
let dist: string
beforeAll(async () => {
  dist = await Effect.runPromise(build.pipe(Effect.provideService(Scope.Scope, scope), Effect.provide(layerSystem)))
}, 120_000)
afterAll(() => Effect.runPromise(Scope.close(scope, Exit.void)))

const ofOwner = "{\n\t\"hooks\": { \"Stop\": [ {\"hooks\": [ {\"type\": \"command\", \"command\": \"true\"} ]} ] }\n}"

/** How many times the chat was woken, less the ones that only said that another wait took the place of one. */
const wakes = ({ lines }: OpenChat) => lines.filter(({ by, text }) => by === "wake" && text === wakeLine).length
const timesSaid = ({ lines }: OpenChat, thing: string) => lines.filter(({ by, text }) => by === "chat" && text.startsWith(`A ti: ${thing}@`)).length
const wasSaid = (chat: OpenChat, ...things: ReadonlyArray<string>) =>
  Effect.promise(async () => {
    await chat.until(() => things.every((thing) => timesSaid(chat, thing) > 0))
    await chat.rest()
  })
/** The text of a turn that a hook gave. */
const fromHooks = ({ lines }: OpenChat) => lines.filter(({ by, turn }) => by === "hook" && turn === lines.at(-1)!.turn).map(({ text }) => text).join("\n")

describe.concurrent.each(["claude", "codex"] as const)("a message wakes a chat of %s once", (tool) => {
  it.live.each([false, true])("whatever happens to the notifier and to the chat. A wake calls the hook of the prompt: %s", (wakesCallPrompt) =>
    Effect.gen(function*() {
      const computer = yield* makeComputer(dist)
      const { home, project } = computer.world
      mkdirSync(join(home, ".claude"))
      mkdirSync(join(home, ".codex"))
      const file = join(home, ".codex", "hooks.json")
      writeFileSync(file, ofOwner)
      expect((yield* computer.hooks.put).map(({ state }) => state)).toEqual(["written", "written"])

      let [busy, isBusy] = [() => {}, false]
      const chat = yield* computer.chat({
        tool,
        wakesCallPrompt,
        obeys: async (words, { run }) => {
          if (words === "Sé el controlador.") {
            await run(`controller here --tool ${tool} --project '${project}'`)
            await run("brief controller")
          }
          if (words.startsWith("Dale")) await run(`answer ${/\d{4}-\S+/.exec(words)![0]} --option A`, "Dale")
          if (words === "Trabaja.") {
            const work = new Promise<void>((done) => (busy = done))
            isBusy = true
            await run("progress")
            await work
          }
        }
      })
      const write = (words: string) => Effect.promise(() => chat.write(words))
      yield* computer.launchNotifier
      yield* Effect.promise(() => chat.open())
      yield* write("Sé el controlador.")
      yield* write("¿Están los hooks?")
      const here = yield* computer.mstack(join(computer.world.root, `${tool} chat`), "controller", "here", "--tool", tool)
      // Without the id of a chat it is refused, and nothing changes: only a chat registers itself
      expect(here.exitCode).toBe(1)
      expect(chat.background()).toEqual(tool === "claude" ? ["mstack wait"] : [])

      const first = yield* computer.asks("¿Mandamos un aviso el día antes?")
      yield* wasSaid(chat, first)
      expect(wakes(chat)).toBe(1)
      yield* write(`Dale a ${first.slice("decision/".length)}`)
      // The hook did not say it again
      expect(fromHooks(chat)).not.toContain("¿Mandamos")

      // It is dead when the message arrives. The next one has to wait for the lease of the one that was killed
      computer.killNotifier()
      const second = yield* computer.tells("Se detuvo el cobro\n\nFalta la clave.")
      yield* wasSaid(chat, second)
      expect(wakes(chat)).toBe(2)

      // Two while the chat is at work
      const working = yield* Effect.forkChild(write("Trabaja."), { startImmediately: true })
      yield* Effect.promise(() => chat.until(() => isBusy))
      const more = [yield* computer.tells("Se detuvo el envío\n\nFalta un permiso."), yield* computer.tells("Se detuvo la copia\n\nNo hay lugar.")]
      yield* computer.arrived(chat.id(), 4)
      busy()
      yield* Effect.promise(() => chat.until(() => more.every((one) => timesSaid(chat, one) > 0)))
      yield* Effect.promise(() => chat.rest())
      expect(working.pollUnsafe()).toBeDefined()
      expect(wakes(chat)).toBe(3)

      // The question was read, and it still waits when the chat forgets what it read
      const open = yield* computer.asks("¿El precio incluye impuestos?")
      yield* wasSaid(chat, open)
      expect(wakes(chat)).toBe(4)
      yield* write("Hola")
      expect(fromHooks(chat)).not.toContain("¿El precio incluye impuestos?")
      yield* Effect.promise(() => chat.compact())
      expect(chat.lines.at(-1)!.text).toContain("Facturas")
      expect(chat.lines.at(-1)!.text).toContain(tool === "claude" ? "`mstack wait`" : "there is nothing to leave running")
      yield* write("Hola")
      expect(fromHooks(chat)).toContain("¿El precio incluye impuestos?")
      yield* write("Hola")
      expect(fromHooks(chat)).not.toContain("¿El precio incluye impuestos?")
      const afterCompaction = yield* computer.tells("Se detuvo la prueba\n\nNo abre.")
      yield* wasSaid(chat, afterCompaction)
      expect(wakes(chat)).toBe(5)

      // Its new id is of nobody until it is registered. What arrives meanwhile waits for it
      const old = chat.id()
      yield* Effect.promise(() => chat.clear())
      expect(chat.lines.at(-1)!.text).toContain("this chat is not the registered one")
      const meanwhile = yield* computer.tells("Se detuvo el informe\n\nFalta un dato.")
      if (tool === "codex") yield* write("Hola")
      yield* wasSaid(chat, meanwhile)
      expect(chat.id()).not.toBe(old)
      const last = yield* computer.tells("Se detuvo la firma\n\nVenció.")
      yield* wasSaid(chat, last)
      if (tool === "claude") expect(chat.background()).toEqual(["mstack wait"])

      // The last one came after all the others, so nothing is on its way. Nothing was lost or said twice
      expect(yield* computer.waiting(chat.id())).toEqual([])
      expect(wakes(chat)).toBe(7)
      expect(chat.lines.filter(({ by, text }) => by === "wake" && text !== wakeLine).every(({ text }) => text === replacedLine)).toBe(true)
      for (const one of [first, second, ...more, afterCompaction, meanwhile, last]) expect({ one, times: timesSaid(chat, one) }).toEqual({ one, times: 1 })
      // Once in each conversation that did not have it
      expect(timesSaid(chat, open)).toBe(3)

      yield* computer.hooks.remove(tool)
      if (tool === "codex") expect(readFileSync(file, "utf8")).toBe(ofOwner)
      else expect(existsSync(join(home, ".claude", "skills", "mstack"))).toBe(false)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 180_000)
})

/** A chat that registers itself when the owner says so, and gives back a request with what it saw. */
const registers = (project: string): NonNullable<Options["obeys"]> => async (words, { run }) => {
  if (words === "Sé el controlador.") await run(`controller here --tool claude --project '${project}'`)
  if (words.startsWith("Devuelve ")) await run(`request return ${words.slice("Devuelve ".length)}`, "Abrí la 2 y no tiene fecha")
}

describe.concurrent("a chat of Claude", () => {
  it.live("is woken each time that a request is finished, also with the same evidence", () =>
    Effect.gen(function*() {
      const id = "2026-12-20-facturas"
      const computer = yield* makeComputer(dist, {
        records: {
          [`requests/${id}.md`]: requestFile({ state: "taken", items: ["WEB-1"] }),
          "backlog/WEB-1.md": itemFile("WEB-1", { state: "done", request: id })
        }
      })
      mkdirSync(join(computer.world.home, ".claude"))
      yield* computer.hooks.put
      const chat = yield* computer.chat({ tool: "claude", obeys: registers(computer.world.project) })
      const write = (words: string) => Effect.promise(() => chat.write(words))
      const isWoken = (times: number) => Effect.promise(() => chat.until(() => wakes(chat) === times).then(chat.rest))
      yield* computer.launchNotifier
      yield* Effect.promise(() => chat.open())
      yield* write("Sé el controlador.")

      yield* computer.finishes(id, "npm test: 12 passed")
      yield* isWoken(1)
      yield* write(`Devuelve ${id}`)
      yield* computer.finishes(id, "npm test: 12 passed")
      yield* isWoken(2)
      expect(chat.lines.filter(({ by, text }) => by === "command" && text.includes(`[request/${id}@`))).toHaveLength(2)
      yield* write("¿Cómo va?")
      expect(fromHooks(chat)).not.toContain(id)
      expect(wakes(chat)).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 120_000)

  it.live("has its wait ended when another chat takes its place, with nothing waiting", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer(dist)
      mkdirSync(join(computer.world.home, ".claude"))
      yield* computer.hooks.put
      const open = Effect.gen(function*() {
        const chat = yield* computer.chat({ tool: "claude", obeys: registers(computer.world.project) })
        yield* Effect.promise(() => chat.open())
        yield* Effect.promise(() => chat.write("Sé el controlador."))
        yield* computer.waits(chat.id())
        return chat
      })
      yield* computer.launchNotifier
      const first = yield* open
      expect(first.background()).toEqual(["mstack wait"])
      const second = yield* open
      yield* Effect.promise(() => first.until(() => first.lines.some(({ by }) => by === "wake")).then(first.rest))
      expect(first.lines.filter(({ by }) => by === "wake").map(({ text }) => text)).toEqual([replacedLine])
      expect(first.background()).toEqual([])
      expect(second.background()).toEqual(["mstack wait"])
      expect(wakes(second)).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
})
