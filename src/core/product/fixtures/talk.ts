import { Effect, Fiber, Layer, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { pass } from "../../../../test/support/clock.ts"
import { layerPlatform } from "../../../../test/support/platform.ts"
import { startingRecords } from "../../../../test/support/world.ts"
import { Ask } from "../../../notifier/ask.ts"
import inbox from "../../../programs/inbox.ts"
import product from "../../../programs/product.ts"
import request from "../../../programs/request.ts"
import { one } from "../../architectures/fixtures/programs.ts"
import type { Caller } from "../../program/caller.ts"
import type { AnyProgram } from "../../program/contract.ts"
import { execute } from "../../program/execute.ts"
import { traceOf } from "../../program/trace.ts"
import { Uuid } from "../../schema/ids.ts"
import { Records } from "../../services/records.ts"
import { Store } from "../../services/store.ts"
import { cto, layerTeam } from "../../stages/fixtures/team.ts"
import type { Asked } from "../../stages/fixtures/team.ts"
import { productOf } from "../now.ts"
import { sheet } from "./sheet.ts"

// The owner's chat, the general CTO and the product role, talking a sheet through with the programs.

export const started = startingRecords({ lines: ["web"], started_on: "2.0" })

/** The project of the team, with what the programs of the chat ask of the computer. */
export const layerTalk = (files: Readonly<Record<string, string>> = {}, base = started) =>
  Layer.merge(layerTeam({ records: { files: { ...base, ...files } } }), layerPlatform({ home: "/home" }))

export const controller: Caller = { _tag: "Controller", tool: "claude", chat: "chat-1" }
interface Chatting extends Asked {
  readonly caller?: Caller
}

/** What a program prints for the chat of the owner, or the text that a person reads. */
const says = Effect.fnUntraced(function*(program: AnyProgram, word: string, given: Readonly<Record<string, unknown>>, format: "json" | "text", { caller = controller, requestId }: Chatting) {
  const id = requestId ?? Uuid.make(randomUUID())
  const parts: Array<string> = []
  yield* execute(program, {
    word,
    given,
    call: { caller, requestId: id },
    format,
    repeatable: requestId !== undefined,
    trace: traceOf({ requestId: id, program: program.name, startedAt: performance.now() }, given),
    warn: () => Effect.void
  }, (text) => Effect.sync(() => void parts.push(text))).pipe(
    Effect.provideService(Ask, { ask: () => Stream.die("no other program is asked"), sendKept: () => Effect.succeed([]), keepPorts: () => Effect.void })
  ) as Effect.Effect<unknown, { readonly _tag: string; readonly rule?: string; readonly says?: string }, any>
  return parts.join("")
})
export const chats = (program: AnyProgram, word: string, given: Readonly<Record<string, unknown>> = {}, as: Chatting = {}) =>
  Effect.map(says(program, word, given, "json", as), (text) => text.split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as any))
export const chat = (...args: Parameters<typeof chats>) => Effect.map(chats(...args), ([first]) => first)
export const chatReads = (program: AnyProgram, word: string, given: Readonly<Record<string, unknown>> = {}, as: Chatting = {}) => says(program, word, given, "text", as)

// ---------------------------------------------------------------- the owner

/** What the owner asks for, confirmed. */
export const asksFor = Effect.fnUntraced(function*(text: string, header: Readonly<Record<string, unknown>> = {}) {
  const { hash, id } = yield* chat(request, "draft", { text, ...header })
  yield* chat(request, "confirm", { id, text: hash })
  yield* pass("1 minute")
  return id as string
})

const sheetIn = Effect.map(chats(inbox, "only"), (all) => all.find((one) => one.class === "product"))
/** What the inbox has of the sheet, marked as shown. Gives its hash. */
export const isShown = Effect.gen(function*() {
  const its = yield* sheetIn
  if (its === undefined) return undefined
  yield* chats(inbox, "only", { shown: its.mark })
  return / --text (\w+)$/.exec(its.next as string)![1]!
})
export { sheetIn }
/** The marks for which the chat is woken when somebody begins to follow. */
export const signals = Effect.gen(function*() {
  const lines: Array<any> = []
  const its = yield* Effect.forkChild(Stream.runForEach(
    inbox.run("only", { follow: true }, { caller: { _tag: "Service" }, requestId: Uuid.make("00000000-0000-4000-8000-000000000009") }),
    (line) => Effect.sync(() => void lines.push(line))
  ))
  yield* pass("1 minute")
  yield* Fiber.interrupt(its)
  return lines.filter((line) => line.kind === "product.answered").map(({ mark, wakes }) => ({ mark, wakes }))
})

export const replies = (id: string, words: string, more: Readonly<Record<string, unknown>> = {}, as: Chatting = {}) =>
  Effect.tap(chat(product, "reply", { id, words, ...more }, as), () => pass("1 minute"))
export const closes = (id: string, text: string | undefined, words = "Sí, así.", more: Readonly<Record<string, unknown>> = {}, as: Chatting = {}) =>
  Effect.tap(chat(product, "close", { id, text: text ?? "aaaaaaaa", words, ...more }, as), () => pass("1 minute"))
export const withdraws = (id: string, as: Chatting = {}) => Effect.tap(chat(request, "withdraw", { id }, as), () => pass("1 minute"))

// ---------------------------------------------------------------- the general CTO

export const takes = (id: string, given: Readonly<Record<string, unknown>>, asked: Asked = {}) => Effect.tap(one(cto, request, "take", { id, ...given }, asked), () => pass("1 minute"))
export const asksSheet = (its: string, slug = "cenas", asked: Asked = {}, what = "La ficha de este pedido. Mira cada receta.") =>
  Effect.tap(one(cto, product, "ask", { slug, for: "sheet", what, request: its }, asked), () => pass("1 minute"))
/** The request goes to the product role. Gives the id of the ask. */
export const sends = (its: string, slug = "cenas") => Effect.map(asksSheet(its, slug), ({ id }) => id as string)

// ---------------------------------------------------------------- the product role

export { sheet }
export const answers = Effect.fnUntraced(function*(id: string, over: Readonly<Record<string, unknown>> = {}, asked: Asked = {}) {
  const its = yield* one(productOf(id), product, "answer", { ...sheet, ...over }, { ...asked, filled: { id } })
  yield* pass("1 minute")
  return its
})

/** From a request to a sheet that the owner closed. */
export const closesSheet = Effect.fnUntraced(function*(its: string, slug?: string) {
  const id = yield* sends(its, slug)
  yield* answers(id)
  yield* closes(id, yield* isShown, "Sí, así. Empecemos por las fuentes.")
  return id
})

// ---------------------------------------------------------------- what is written

export const headerOf = (kind: "product" | "product-ask" | "request" | "backlog", id?: string) =>
  Effect.map(Effect.flatMap(Records, (records) => records.get(kind as "request", id)), ({ value }) => value.header as Record<string, any>)
export const valueOf = (kind: "product" | "product-ask" | "request", id?: string) =>
  Effect.map(Effect.flatMap(Records, (records) => records.get(kind as "request", id)), ({ value }) => value)
/** The messages of one kind, with their body, the oldest first. */
export const sentOf = (kind: string) =>
  Effect.gen(function*() {
    const store = yield* Store
    const events = yield* store.rows("event", { kind: kind as "duty" }, { order: ["seq"] })
    return yield* Effect.forEach(events, Effect.fnUntraced(function*({ data }) {
      const row = (yield* store.row("outbox", { message: (data as { readonly message: Uuid }).message }))!
      return { to: row.address as string, subject: row.subject, text: yield* store.readText({ path: row.body_path, sha256: row.body_sha256 }) }
    }))
  })
