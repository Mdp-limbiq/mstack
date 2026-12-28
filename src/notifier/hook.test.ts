import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Schema, Stream } from "effect"
import { chmodSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { hook as contract } from "../core/program/contracts/hook.ts"
import { Place } from "../core/program/place.ts"
import { ProjectName, Time } from "../core/schema/ids.ts"
import { Locks } from "../core/services/platform.ts"
import type { Files } from "../core/services/platform.ts"
import { MachineStore } from "../core/services/store.ts"
import { pass, setClock } from "../../test/support/clock.ts"
import { layerMachineStore } from "../../test/support/store.ts"
import type { Ask } from "./ask.ts"
import { entryOf, hooksMissing, printedIn, readChat } from "./chat-file.ts"
import { asks, refusal } from "./fixtures/asked.ts"
import { makeOwner } from "./fixtures/folder.ts"
import type { Owner } from "./fixtures/folder.ts"
import { told } from "./fixtures/told.ts"
import { answerHook, waitRunning } from "./hook.ts"
import { hookEntries } from "./hook-files.ts"
import { chatFiles } from "./layers.ts"
import { wakeLine } from "./lines.ts"
import { writeRefused } from "./refused.ts"
import { runsWait } from "./told.ts"
import { waitLease } from "./wait.ts"
import { addWake, notTaken, readInbox } from "./wakes.ts"

const facturas = ProjectName.make("facturas")
const line = "En marcha: 3 (fechas, PDF, impuestos) · Terminado hoy: 2 · Espera por ti: 1 (proveedor de facturas)"

const item = (id: string, more: object = {}) => ({
  project: "facturas",
  mark: `decision/${id}@${"0".repeat(16)}`,
  class: "decision",
  text: `¿Qué proveedor de facturas usamos?\nHoy una factura cuesta $1500.\nA. El actual (recomiendo)`,
  since: "2026-12-23T10:00:00.000Z",
  next: `mstack answer ${id} --option A`,
  ...more
})
const decision = item("2026-12-23-invoice-provider")
const finished = item("2026-12-23-dates", { class: "request-done", mark: `request/2026-12-23-dates@${"a".repeat(16)}`, text: "Las fechas están listas." })

let owner: Owner
let others: ReturnType<typeof asks>
beforeEach(() => {
  owner = makeOwner()
  others = asks()
  others.answers["brief"] = () => Stream.make("You are the owner's chat for Facturas.")
  others.answers["progress"] = () => Stream.make({ project: "facturas", line })
  others.answers["inbox"] = () => Stream.empty
})
afterEach(() => owner.remove())

const hook = (folder: string, event: "start" | "prompt" | "stop", tool: "claude" | "codex", given: unknown) =>
  answerHook(event, tool, typeof given === "string" ? given : JSON.stringify(given)).pipe(Effect.provideService(Place, owner.place(folder)))

const test = (name: string, body: () => Effect.Effect<void, unknown, MachineStore | Files | Locks | Ask>) =>
  it.effect(name, () =>
    Effect.andThen(setClock(), body()).pipe(Effect.provide(Layer.mergeAll(layerMachineStore, chatFiles, Layer.suspend(() => others.layer)))))

/** What Codex 0.180.0-alpha.5 has in its program as the schema of each answer: anything else in it is refused. */
const added = (event: string) =>
  Schema.fromJsonString(Schema.Struct({ hookSpecificOutput: Schema.Struct({ hookEventName: Schema.Literal(event), additionalContext: Schema.String }) }))
const block = Schema.fromJsonString(Schema.Struct({ decision: Schema.Literal("block"), reason: Schema.String }))
const strictly = { onExcessProperty: "error" } as const

const textIn = (output: string, event: string) =>
  Schema.decodeUnknownSync(added(event), strictly)(output).hookSpecificOutput.additionalContext
const reasonIn = (output: string) => Schema.decodeUnknownSync(block, strictly)(output).reason

describe.each(["claude", "codex"] as const)("the chat starts, in %s", (tool) => {
  test("gets the brief, also when it is opened again or was compacted", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      for (const source of ["startup", "resume", "clear", "compact", "fork"]) {
        expect(textIn(yield* hook(folder, "start", tool, told[tool].start("chat-1", source)), "SessionStart")).toBe("You are the owner's chat for Facturas.")
      }
      expect(others.asked[0]).toMatchObject({ name: "brief", given: { address: "controller" }, project: undefined })
    }))

  test("gets nothing when it is not the registered one, and the start of the chat says how it gets to be", () =>
    Effect.gen(function*() {
      const other = tool === "claude" ? "codex" : "claude"
      const folders = [
        owner.project("facturas", { tool, id: "chat-1" }),
        owner.project("other", null),
        // The same id in the other application is another chat
        owner.project("third", { tool: other, id: "chat-2" }),
        owner.root
      ]
      for (const [index, folder] of folders.entries()) {
        const start = yield* hook(folder, "start", tool, told[tool].start("chat-2", "clear"))
        // Where no chat is registered there is nobody to take the place of
        if (index === 1 || index === 3) expect(start).toBe("")
        else expect(textIn(start, "SessionStart")).toContain(`run \`mstack controller here --tool ${tool}\``)
        expect(yield* hook(folder, "start", tool, { ...told[tool].start("chat-2", "clear"), agent_id: "a1" })).toBe("")
        expect(yield* hook(folder, "prompt", tool, told[tool].prompt("chat-2"))).toBe("")
        const stop = tool === "claude" ? told.claude.stop("chat-2", "Listo.", []) : told.codex.stop("chat-2", "Listo.")
        expect(yield* hook(folder, "stop", tool, stop)).toBe("")
      }
      expect(others.asked).toEqual([])
    }))

  test("gets a line when the brief cannot be printed", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      others.answers["brief"] = () => Stream.fail(refusal)
      const text = textIn(yield* hook(folder, "start", tool, told[tool].start("chat-1")), "SessionStart")
      expect(text).toContain("it is not")
      expect(text).toContain("`mstack brief controller`")
    }))
})

describe.each(["claude", "codex"] as const)("the owner writes, in %s", (tool) => {
  const text = (folder: string, chat = "chat-1") =>
    // With nothing to add the hook prints nothing at all
    Effect.map(hook(folder, "prompt", tool, told[tool].prompt(chat)), (output) => output === "" ? "" : textIn(output, "UserPromptSubmit"))

  test("the chat gets the first thing that waits, whole and once, and no line of progress", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      others.answers["inbox"] = () => Stream.make(decision)
      const first = yield* text(folder)
      expect(first).not.toContain(line)
      expect(first).toContain(decision.text)
      expect(first).toContain(`mstack inbox --shown ${decision.mark}`)
      expect(first).toContain(decision.next)
      expect(yield* text(folder)).toBe("")

      // Its text changed, so it has another mark
      others.answers["inbox"] = () => Stream.make({ ...decision, mark: decision.mark.replace("@0", "@1"), text: "Ahora cuesta $1800." })
      expect(yield* text(folder)).toContain("Ahora cuesta $1800.")
    }))

  test("what `mstack inbox` printed in this chat is not printed again, nor counted", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      yield* text(folder)
      yield* addWake(facturas, "chat-1", 7)
      // As the program reads it when a chat that was woken runs it
      const inbox = (id: string) =>
        readInbox({ _tag: "Controller", tool, chat: id }, ["facturas"], Effect.succeed({ items: [decision, finished], unread: [] })).pipe(
          Effect.provideService(Place, owner.place(folder))
        )
      expect((yield* inbox("chat-1")).items).toEqual([decision, finished])
      expect(yield* notTaken("chat-1", ["facturas"])).toEqual([])
      others.answers["inbox"] = () => Stream.make(decision, finished)
      expect(yield* text(folder)).toBe("")

      // Its turn comes, and it was read too. What is new is printed
      others.answers["inbox"] = () => Stream.make(finished)
      expect(yield* text(folder)).toBe("")
      const next = item("2026-12-23-tax", { text: "¿Con impuestos?" })
      others.answers["inbox"] = () => Stream.make(next, finished)
      expect(yield* text(folder)).toContain("¿Con impuestos?")
    }))

  test("a request that came back and is finished again with the same evidence is printed again", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      others.answers["inbox"] = () => Stream.make(decision, finished)
      yield* text(folder)
      others.answers["inbox"] = () => Stream.make(finished)
      yield* text(folder)
      expect(yield* text(folder)).toBe("")
      // Marking it does not make it forget which one it was
      yield* printedIn({ _tag: "Controller", tool, chat: "chat-1" }, [{ project: "facturas", mark: finished.mark }]).pipe(
        Effect.provideService(Place, owner.place(folder))
      )
      expect(yield* text(folder)).toBe("")

      const again = { ...finished, since: "2026-12-23T11:00:00.000Z" }
      others.answers["inbox"] = () => Stream.make(decision, again)
      expect(yield* text(folder)).toContain("Hay una cosa más que espera.")
      others.answers["inbox"] = () => Stream.make(again)
      expect(yield* text(folder)).toContain(finished.text)
      expect(yield* text(folder)).toBe("")
    }))

  test("what arrives while `mstack inbox` reads was not taken with what it prints", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      yield* addWake(facturas, "chat-1", 7)
      const read = Effect.as(addWake(facturas, "chat-1", 8), { items: [decision], unread: [] })
      yield* readInbox({ _tag: "Controller", tool, chat: "chat-1" }, ["facturas"], read).pipe(Effect.provideService(Place, owner.place(folder)))
      expect((yield* notTaken("chat-1", ["facturas"])).map(({ event_seq }) => event_seq)).toEqual([8])
    }))

  test("a wake that calls this hook gets nothing: the chat runs `mstack inbox`, that still has to print it", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      yield* addWake(facturas, "chat-1", 7)
      others.answers["inbox"] = () => Stream.make(decision)
      for (const prompt of [wakeLine, `<task>\n<output>${wakeLine}</output>\n</task>`]) {
        expect(yield* hook(folder, "prompt", tool, told[tool].prompt("chat-1", prompt))).toBe("")
      }
      expect(yield* notTaken("chat-1", ["facturas"])).toHaveLength(1)
      // The owner asks what that line is
      const asked = yield* hook(folder, "prompt", tool, told[tool].prompt("chat-1", `¿Qué es esto: ${wakeLine} ?`))
      expect(textIn(asked, "UserPromptSubmit")).toContain(decision.text)
    }))

  test("nor what another program printed whole, such as the draft of a request", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      const printed = (id: string) =>
        printedIn({ _tag: "Controller", tool, chat: id }, [finished]).pipe(Effect.provideService(Place, owner.place(folder)))
      others.answers["inbox"] = () => Stream.make(finished)
      yield* printed("chat-2")
      expect(yield* text(folder)).toContain(finished.text)
      others.answers["inbox"] = () => Stream.make({ ...finished, mark: decision.mark }, finished)
      yield* text(folder)
      others.answers["inbox"] = () => Stream.make(finished)
      expect(yield* text(folder)).toBe("")
    }))

  test("the hook does not read the inbox as the chat, that would keep all of it as printed", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      others.answers["inbox"] = () => Stream.make(decision)
      yield* text(folder)
      expect(others.asked.filter(({ name }) => name === "inbox").map(({ caller }) => caller._tag)).toEqual(["Service"])
    }))

  test("another chat that takes its place gets it again", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      others.answers["inbox"] = () => Stream.make(decision)
      yield* text(folder)
      owner.register(folder, { tool, id: "chat-2" })
      expect(yield* text(folder, "chat-2")).toContain(decision.text)
    }))

  test("the rest is counted, once, and is printed whole when its turn comes", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      others.answers["inbox"] = () => Stream.make({ ...decision, more: 2 }, finished)
      const first = yield* text(folder)
      expect(first).toContain("Hay 3 cosas más que esperan.")
      expect(first).not.toContain(finished.text)
      expect(yield* text(folder)).toBe("")

      // One that arrives behind something that was printed already
      const third = { ...finished, mark: `request/2026-12-23-pdf@${"b".repeat(16)}` }
      others.answers["inbox"] = () => Stream.make(decision, finished, third)
      expect(yield* text(folder)).toContain("Hay una cosa más que espera.")

      others.answers["inbox"] = () => Stream.make(finished)
      expect(yield* text(folder)).toContain(finished.text)
    }))

  test("what woke the chat was taken, and what arrives meanwhile was not", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      const machine = yield* MachineStore
      yield* addWake(facturas, "chat-1", 7)
      others.answers["inbox"] = () =>
        Stream.unwrap(Effect.as(Effect.provideService(addWake(facturas, "chat-1", 8), MachineStore, machine), Stream.make(decision)))
      yield* text(folder)
      expect((yield* notTaken("chat-1", ["facturas"])).map(({ event_seq }) => event_seq)).toEqual([8])
    }))

  test("a server that does not answer is said, and nothing is taken", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" }, "server")
      yield* addWake(facturas, "chat-1", 7)
      others.answers["inbox"] = () => Stream.fail(refusal)
      expect(yield* text(folder)).toContain("Ahora no se puede leer qué espera por ti ni cómo va el trabajo.")
      expect(yield* notTaken("chat-1", ["facturas"])).toHaveLength(1)
      others.answers["inbox"] = () => Stream.make(decision)
      expect(yield* text(folder)).toContain(decision.text)
    }))

  test("after a compaction what waits is printed again, and not when the chat is only opened again", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      others.answers["inbox"] = () => Stream.make(decision, finished)
      yield* text(folder)
      yield* hook(folder, "start", tool, told[tool].start("chat-1", "resume"))
      expect(yield* text(folder)).toBe("")
      yield* hook(folder, "start", tool, told[tool].start("chat-1", "compact"))
      const again = yield* text(folder)
      expect(again).toContain(decision.text)
      expect(again).toContain("Hay una cosa más que espera.")
      expect(yield* text(folder)).toBe("")
    }))

  test("a portfolio gets one thing that waits, with the name of its project, and no line of progress", () =>
    Effect.gen(function*() {
      const folder = owner.portfolio(["facturas", "agenda"], { tool, id: "chat-1" })
      others.answers["progress"] = (_, project) => Stream.make({ project: project!.name, line })
      // The same words and the same mark in both
      others.answers["inbox"] = (_, project) => Stream.make({ ...decision, project: "as the server calls it", since: project!.name === "agenda" ? "2026-12-22T10:00:00.000Z" : decision.since })
      const first = yield* text(folder)
      expect(first).not.toContain("Line of progress")
      expect(first).toContain(`Proyecto: agenda\n\n${decision.text}`)
      expect(first).toContain(`mstack inbox --shown ${decision.mark} --project agenda`)
      expect(first).toContain(`${decision.next} --project agenda`)
      expect(first).toContain("Hay una cosa más que espera.")
      expect(yield* text(folder)).not.toContain(decision.text)
      // The one of the other project is another one
      others.answers["inbox"] = (_, project) => project!.name === "agenda" ? Stream.empty : Stream.make(decision)
      expect(yield* text(folder)).toContain(`Proyecto: facturas\n\n${decision.text}`)
    }))

  test("a project that does not answer is said, hides no other one, and still has to wake the chat", () =>
    Effect.gen(function*() {
      const folder = owner.portfolio(["facturas", "agenda"], { tool, id: "chat-1" })
      yield* addWake(facturas, "chat-1", 7)
      yield* addWake(ProjectName.make("agenda"), "chat-1", 3)
      others.answers["inbox"] = (_, project) => project!.name === "agenda" ? Stream.fail(refusal) : Stream.make(decision)
      const first = yield* text(folder)
      expect(first).toContain(decision.text)
      expect(first).toContain("Ahora no se puede leer qué espera por ti ni cómo va el trabajo en agenda.")
      expect(yield* notTaken("chat-1", ["facturas", "agenda"])).toMatchObject([{ project: "agenda" }])

      others.answers["inbox"] = () => Stream.fail(refusal)
      others.answers["progress"] = () => Stream.fail(refusal)
      expect(yield* text(folder)).toContain("Ahora no se puede leer qué espera por ti ni cómo va el trabajo.")
    }))

  test("what a server refused is printed too, although the server does not know it", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" }, "casa")
      yield* writeRefused("facturas", { request_id: "r-1", program: "answer", arguments: ["2026-12-20-precio"], input: "Dale, $1500\n", says: "refused: already-answered", at: Time.make("2026-12-23T11:00:00.000Z") }).pipe(
        Effect.provideService(Place, owner.place(folder))
      )
      others.answers["inbox"] = () => Stream.make(finished)
      const first = yield* text(folder)
      expect(first).toContain("El servidor casa no aceptó una respuesta tuya")
      expect(first).toContain("Dale, $1500")
      expect(first).toContain("mstack inbox --shown refused/r-1@")
    }))

  test("what a server refused is printed also when that server does not answer now, or never ends its answer", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" }, "casa")
      yield* addWake(facturas, "chat-1", 7)
      const refuse = (request_id: string) =>
        writeRefused("facturas", { request_id, program: "answer", arguments: ["2026-12-20-precio"], input: "Dale, $1500\n", says: "refused: already-answered", at: Time.make("2026-12-23T11:00:00.000Z") }).pipe(
          Effect.provideService(Place, owner.place(folder))
        )
      yield* refuse("r-1")
      others.answers["inbox"] = () => Stream.fail(refusal)
      others.answers["progress"] = () => Stream.fail(refusal)
      const first = yield* text(folder)
      expect(first).toContain("Ahora no se puede leer qué espera por ti ni cómo va el trabajo en facturas.")
      expect(first).toContain("Dale, $1500")
      expect(first).toContain("mstack inbox --shown refused/r-1@")
      // What is on the server was not read, so it still has to wake the chat
      expect(yield* notTaken("chat-1", ["facturas"])).toHaveLength(1)
      expect(yield* text(folder)).not.toContain("Dale, $1500")

      yield* hook(folder, "start", tool, told[tool].start("chat-1", "compact"))
      others.asked.length = 0
      others.answers["inbox"] = () => Stream.never
      others.answers["progress"] = () => Stream.never
      const running = yield* Effect.forkChild(text(folder), { startImmediately: true })
      while (others.asked.length < 1) yield* Effect.promise(() => new Promise<void>((done) => setImmediate(done)))
      yield* pass("9 seconds")
      expect(yield* Fiber.join(running)).toContain("Dale, $1500")
    }))

  test("a portfolio is not told of what waits in a project that it only reads", () =>
    Effect.gen(function*() {
      const folder = owner.portfolio(["facturas", "agenda"], { tool, id: "chat-1" })
      owner.giveTo("agenda", join(owner.root, "otro chat"))
      others.answers["progress"] = (_, project) => Stream.make({ project: project!.name, line })
      others.answers["inbox"] = (_, project) =>
        project!.name === "agenda" ? Stream.make({ ...decision, text: "De agenda", since: "2026-12-01T10:00:00.000Z" }) : Stream.make(decision)
      const first = yield* text(folder)
      expect(first).not.toContain("Line of progress")
      expect(first).toContain(`Proyecto: facturas\n\n${decision.text}`)
      expect(first).not.toContain("De agenda")
      expect(first).not.toContain("más que espera")
    }))

  test("a subagent gets nothing", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      expect(yield* hook(folder, "prompt", tool, { ...told[tool].prompt("chat-1"), agent_id: "a1", agent_type: "scout" })).toBe("")
    }))
})

describe("the answer ends", () => {
  it("asks with code 0, so the program has no refusal of its own", () => expect(contract.forms.only.refusals).toEqual([]))

  const good = `Las fechas ya salen bien.\n\n${line}`

  test("nothing is asked when the wait runs, with a line of progress in the answer or without it", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
      expect(yield* hook(folder, "stop", "claude", told.claude.stop("chat-1", good))).toBe("")
      expect(yield* hook(folder, "stop", "claude", told.claude.stop("chat-1", "Listo."))).toBe("")
    }))

  test("only the wait that is missing is asked for, and never a line of progress", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
      const stop = (answer: string, tasks?: ReadonlyArray<unknown>) => Effect.map(hook(folder, "stop", "claude", told.claude.stop("chat-1", answer, tasks)), reasonIn)
      expect(yield* stop(good, [])).toBe(waitRunning)
      expect(yield* stop(good, [told.shell("npm run dev"), { id: "a", type: "subagent", status: "running", description: "mstack wait" }])).toBe(waitRunning)
      expect(yield* stop("Listo.", [])).toBe(waitRunning)
    }))

  test("it is asked once: the second time it lets the answer go", () =>
    Effect.gen(function*() {
      const claude = owner.project("facturas", { tool: "claude", id: "chat-1" })
      expect(yield* hook(claude, "stop", "claude", told.claude.stop("chat-1", "Listo.", [], true))).toBe("")
      const codex = owner.project("other", { tool: "codex", id: "chat-1" })
      expect(yield* hook(codex, "stop", "codex", told.codex.stop("chat-1", "Listo.", true))).toBe("")
      expect(others.asked).toEqual([])
    }))

  test("a chat of Codex has no wait, and is asked for nothing", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "codex", id: "chat-1" })
      expect(yield* hook(folder, "stop", "codex", told.codex.stop("chat-1", good))).toBe("")
      expect(yield* hook(folder, "stop", "codex", told.codex.stop("chat-1", null))).toBe("")
      expect(yield* hook(folder, "stop", "codex", told.codex.stop("chat-1", "Listo."))).toBe("")
    }))

  test("without the list of what runs in the background, the lease of the wait says it", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
      const { background_tasks: _, ...older } = told.claude.stop("chat-1", good)
      expect(reasonIn(yield* hook(folder, "stop", "claude", older))).toBe(waitRunning)
      const { transaction } = yield* MachineStore
      yield* transaction((tx) => tx.put("lease", { name: waitLease("chat-1"), holder: "one", expires_at: "2026-12-23T12:01:00.000Z" as typeof tx.at }))
      expect(yield* hook(folder, "stop", "claude", older)).toBe("")
    }))

  test("the end of an answer asks no program for a line of progress, also when the answer has none", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "codex", id: "chat-1" })
      yield* hook(folder, "prompt", "codex", told.codex.prompt("chat-1"))
      expect(others.asked.map(({ name }) => name)).toEqual(["inbox"])
      others.asked.length = 0
      expect(yield* hook(folder, "stop", "codex", told.codex.stop("chat-1", "Listo."))).toBe("")
      expect(others.asked).toEqual([])
    }))

  test("a line of progress that cannot be read changes nothing at the end of an answer", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
      others.answers["progress"] = () => Stream.fail(refusal)
      expect(yield* hook(folder, "stop", "claude", told.claude.stop("chat-1", "Listo."))).toBe("")
      others.answers["progress"] = () => Stream.empty
      expect(yield* hook(folder, "stop", "claude", told.claude.stop("chat-1", "Listo."))).toBe("")
    }))

  it("knows its own wait however the chat wrote it", () => {
    const runs = (command: string) => runsWait([told.shell(command)])
    for (const command of ["mstack wait", "cd /a && mstack wait --timeout 2h", "\"/Users/ana maria/bin/mstack\" wait", "node /opt/dist/mstack.mjs wait", "mstack wait; echo"]) {
      expect(runs(command), command).toBe(true)
    }
    for (const command of ["mstack inbox", "mstack waiting", "echo wait", "amstack wait"]) expect(runs(command), command).toBe(false)
  })
})

describe.each(["claude", "codex"] as const)("a program that never answers, in %s", (tool) => {
  /** The limit of the application less a second, when what the hook says still arrives. */
  const inTime = (folder: string, event: "start" | "prompt" | "stop", name: string, given: unknown) =>
    Effect.gen(function*() {
      const seconds = hookEntries(tool)[name]![0]!.hooks[0]!.timeout
      const running = yield* Effect.forkChild(hook(folder, event, tool, given), { startImmediately: true })
      // It reads files before it asks, and the clock does not move until then
      while (others.asked.length === 0) yield* Effect.promise(() => new Promise<void>((done) => setImmediate(done)))
      yield* pass(`${seconds - 1} seconds`)
      // One that goes on after that never ends, because nobody moves the clock again
      return yield* Fiber.join(running)
    })

  test("is said before the application cuts the hook", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool, id: "chat-1" })
      others.answers["brief"] = () => Stream.never
      expect(textIn(yield* inTime(folder, "start", "SessionStart", told[tool].start("chat-1")), "SessionStart")).toContain("did not answer in 20 seconds")
      others.asked.length = 0
      others.answers["inbox"] = () => Stream.never
      expect(textIn(yield* inTime(folder, "prompt", "UserPromptSubmit", told[tool].prompt("chat-1")), "UserPromptSubmit")).toContain("facturas: it did not answer in 8 seconds")
      others.asked.length = 0
      others.answers["progress"] = () => Stream.never
      // The end of an answer asks no program, so one that never answers cannot hold it. The wait is still asked for
      const stop = yield* hook(folder, "stop", tool, tool === "claude" ? told.claude.stop("chat-1", "Listo.", []) : told.codex.stop("chat-1", "Listo."))
      expect(others.asked).toEqual([])
      expect(tool === "claude" ? reasonIn(stop) : stop).toBe(tool === "claude" ? waitRunning : "")
    }))
})

describe("what the hooks remember of a chat", () => {
  test("says which ones ran in it, also before it was registered", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", null)
      const missing = hooksMissing("claude", "chat-1").pipe(Effect.provideService(Place, owner.place(folder)))
      expect(yield* missing).toEqual(["start", "prompt", "stop"])
      yield* hook(folder, "start", "claude", told.claude.start("chat-1"))
      expect(yield* missing).toEqual(["prompt", "stop"])
      yield* hook(folder, "prompt", "claude", told.claude.prompt("chat-1"))
      yield* hook(folder, "stop", "claude", told.claude.stop("chat-1", "Listo."))
      expect(yield* missing).toEqual([])
      expect(readdirSync(join(owner.home, ".mstack", "chats"))).toEqual(["claude-chat-1.json"])
    }))

  it.live("loses nothing when several write at once, and one that waits too long writes too", () =>
    Effect.gen(function*() {
      const place = Effect.provideService(Place, owner.place(owner.project("facturas", null)))
      const all = Array.from({ length: 20 }, (_, index) => ({ project: "facturas", mark: `notice/${index}@${"0".repeat(16)}` }))
      const caller = { _tag: "Controller", tool: "claude", chat: "chat-1" } as const
      yield* Effect.forEach(all, (mark) => printedIn(caller, [mark]).pipe(place), { concurrency: "unbounded" })
      expect([...(yield* readChat("claude", "chat-1").pipe(place)).printed].sort()).toEqual(all.map(entryOf).sort())

      const late = { project: "facturas", mark: `notice/late@${"0".repeat(16)}` }
      yield* Effect.scoped(Effect.gen(function*() {
        yield* (yield* Locks).tryHold(join(owner.home, ".mstack", "chats.lock"))
        yield* printedIn(caller, [late]).pipe(place)
      }))
      expect((yield* readChat("claude", "chat-1").pipe(place)).printed).toContain(entryOf(late))
    }).pipe(Effect.provide(chatFiles)))

  test("does not stop a hook when it is damaged or cannot be written", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
      const chats = join(owner.home, ".mstack", "chats")
      owner.write(join(chats, "claude-chat-1.json"), "{\"printed\":")
      others.answers["inbox"] = () => Stream.make(decision)
      expect(textIn(yield* hook(folder, "prompt", "claude", told.claude.prompt("chat-1")), "UserPromptSubmit")).toContain(decision.text)
      chmodSync(chats, 0o500)
      // What was printed could be kept the first time. Another thing waits now, and what the chat was told cannot be written
      const next = item("2026-12-23-tax", { text: "¿Con impuestos?" })
      others.answers["inbox"] = () => Stream.make(next)
      yield* hook(folder, "prompt", "claude", told.claude.prompt("chat-1")).pipe(
        Effect.map((output) => expect(textIn(output, "UserPromptSubmit")).toContain("¿Con impuestos?")),
        Effect.ensuring(Effect.sync(() => chmodSync(chats, 0o700)))
      )
    }))
})
