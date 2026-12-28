import { Effect, Layer, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { layerRecords, RecordFiles } from "../../../../test/support/records.ts"
import { layerPlatform } from "../../../../test/support/platform.ts"
import { layerMachineStore, layerStore } from "../../../../test/support/store.ts"
import type { Caller } from "../../../core/program/caller.ts"
import { commandOf } from "../../../core/program/contract.ts"
import type { AnyProgram } from "../../../core/program/contract.ts"
import { execute } from "../../../core/program/execute.ts"
import { Place } from "../../../core/program/place.ts"
import type { ControllerFolder, Project } from "../../../core/program/place.ts"
import { traceOf } from "../../../core/program/trace.ts"
import { ChangeName, Commit, Line, Time, Uuid } from "../../../core/schema/ids.ts"
import { Address } from "../../../core/schema/address.ts"
import { printYaml } from "../../../core/schema/codec.ts"
import { Refused } from "../../../core/schema/errors.ts"
import type { ChangeRow } from "../../../core/schema/tables/index.ts"
import { Store } from "../../../core/services/store.ts"
import { Ask } from "../../../notifier/ask.ts"
import { chatFiles } from "../../../notifier/layers.ts"
import { ownerText } from "../../../owner-text/index.ts"

// The owner's side with the state and the records in memory. Each call goes through the frame, as a command does.

export const controller: Caller = { _tag: "Controller", tool: "claude", chat: "chat-1" }
export const chat: Caller = { _tag: "Chat", chats: [{ tool: "claude", id: "chat-2" }] }
export const generalCto: Caller = { _tag: "Role", role: "general-cto", address: "general-cto", session: "s-1" }

export const project: Project = { name: "facturas", path: "/facturas", host: null, controller: "/chat" }

export const layerPlace = (folder: Partial<ControllerFolder> = {}) =>
  Layer.succeed(Place, {
    project: Effect.succeed(project),
    projects: Effect.succeed([project]),
    controller: Effect.succeed({ folder: "/chat", chat: undefined, projects: [project], isPortfolio: false, ...folder }),
    folder: "/chat",
    mstackHome: "/home/.mstack",
    env: {}
  })

/** The stand-in deletes an intent when it is settled. The real store keeps it, with `done_at`. */
const layerKeepsIntents = Layer.effect(Store, Effect.map(Store, (store) =>
  Store.of({
    ...store,
    transaction: (body) =>
      store.transaction((tx) => body({ ...tx, settle: (id) => Effect.asVoid(tx.update("intent", { id, done_at: null }, { done_at: tx.at })) }))
  }))).pipe(Layer.provideMerge(layerStore))

/** For what is only of one project that is here. */
const asksNobody = Layer.succeed(Ask, { ask: () => Stream.die("no other program is asked"), sendKept: () => Effect.succeed([]), keepPorts: () => Effect.void })

export const desk = (files: Readonly<Record<string, string>> = {}, folder: Partial<ControllerFolder> = {}) =>
  Layer.mergeAll(
    layerKeepsIntents,
    layerMachineStore,
    layerRecords({ files }),
    layerPlatform({ home: "/home" }),
    ownerText("es"),
    chatFiles,
    asksNobody,
    layerPlace(folder)
  )

export interface As {
  readonly caller?: Caller
  /** Whoever repeats a call gives the same one. */
  readonly id?: Uuid
}

const run = Effect.fnUntraced(function*(program: AnyProgram, word: string, given: object, format: "json" | "text", { caller = controller, id }: As) {
  const requestId = id ?? Uuid.make(randomUUID())
  const parts: Array<string> = []
  const code = yield* execute(program, {
    word,
    given: given as Record<string, unknown>,
    call: { caller, requestId },
    format,
    repeatable: id !== undefined,
    trace: traceOf({ requestId, program: commandOf(program.name, word), startedAt: 0 }, given),
    warn: () => Effect.void
  }, (text) => Effect.sync(() => void parts.push(text)))
  return { code, text: parts.join("") }
})

/** What a program gives, one for each line of its JSON. */
export const act = (program: AnyProgram, word: string, given: object, as: As = {}) =>
  Effect.map(run(program, word, given, "json", as), ({ text }) =>
    text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, any>))

export const actOnce = (program: AnyProgram, word: string, given: object, as: As = {}) =>
  Effect.map(act(program, word, given, as), ([first]) => first!)

/** What a person or an agent reads. */
export const read = (program: AnyProgram, word: string, given: object, as: As = {}) =>
  Effect.map(run(program, word, given, "text", as), ({ text }) => text)

/** The rule that said no. Anything else that it does is a failure of the test. */
export const refusal = (program: AnyProgram, word: string, given: object, as: As = {}) =>
  Effect.flip(run(program, word, given, "json", as)).pipe(
    Effect.flatMap((error) => (error instanceof Refused ? Effect.succeed(error.rule) : Effect.die(error)))
  )

export const fileOf = (path: string) => Effect.map(RecordFiles, ({ files }) => files.get(path))

export const messages = Effect.flatMap(Store, (store) => store.rows("outbox"))

const page = (header: object, body: string) => `---\n${printYaml(header)}---\n\n${body}\n`

export const requestFile = (header: object = {}, text = "Quiero facturas con fecha.", title = "Facturas con fecha") =>
  page({ format: "2.0", rev: 1, state: "draft", items: [], limit: null, limit_draft: null, evidence: null, tried: null, ...header }, `# ${title}\n\n## Pedido\n\n${text}`)

export const itemFile = (id: string, header: object = {}, title = `Título de ${id}`) =>
  page({
    format: "2.0",
    rev: 1,
    id,
    line: "web",
    milestone: "m1",
    priority: 1,
    state: "open",
    request: null,
    after: [],
    blocked_by: null,
    serves: "La fecha",
    opens: "cto",
    ...header
  }, `# ${title}\n\nFalta.`)

export const decisionFile = (header: object = {}, title = "¿Qué precio tiene el plan?") =>
  page({
    format: "2.0",
    rev: 1,
    kind: "product",
    state: "asked",
    asked_by: "line-cto/web",
    blocks: [],
    options: [
      { key: "A", text: "Un precio fijo", cost: "nada" },
      { key: "B", text: "Un precio por factura", cost: "USD 20 al mes", recommended: true }
    ],
    answer: null,
    ...header
  }, `# ${title}\n\n## Caso\n\nUn estudio con 300 facturas al mes.`)

export const noticeFile = (kind: string, title: string, header: object = {}) =>
  page({ format: "2.0", rev: 1, kind, ...header }, `# ${title}\n\nEl detalle.`)

export const changeRow = (name: string, more: Partial<ChangeRow> = {}): ChangeRow => ({
  name: ChangeName.make(name),
  item: null,
  line: Line.make("web"),
  kind: "feature",
  writer: Address.make(`writer/${name}`),
  opened_base: Commit.make("a".repeat(40)),
  into: null,
  swarm: false,
  state: "open",
  touches: "unknown",
  opened_at: Time.make("2026-12-23T10:00:00.000Z"),
  ended_at: null,
  ...more
})

/** The plugin of dsh said a moment ago that it is there. */
export const teamIsThere = (at = "2026-12-23T12:00:00.000Z") =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) => tx.put("service", { name: "dsh", port: null, pid: null, pid_started_at: null, seen_at: Time.make(at) })))
