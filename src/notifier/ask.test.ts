import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer, Stream } from "effect"
import { inbox } from "../core/program/contracts/inbox.ts"
import { progress } from "../core/program/contracts/progress.ts"
import { record } from "../core/program/contracts/record.ts"
import { release } from "../core/program/contracts/release.ts"
import { program } from "../core/program/contract.ts"
import { Place } from "../core/program/place.ts"
import { DatedId } from "../core/schema/ids.ts"
import type { Project } from "../core/program/place.ts"
import type { ExitCode } from "../core/schema/errors.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { Remote } from "../core/services/remote.ts"
import type { RemoteCommand, RemoteOutput } from "../core/services/remote.ts"
import { Forwards } from "../remote/forwards-service.ts"
import { Ask, layerAskFrom } from "./ask.ts"
import { makeOwner } from "./fixtures/folder.ts"
import type { Owner } from "./fixtures/folder.ts"

/** As a program has the store of its project: from its layer, that looks at the place. */
class Own extends Context.Service<Own, { readonly name: string }>()("test/Own") {}
const ofItsProject = program(progress, {
  only: { run: () => Stream.fromEffect(Effect.map(Own, ({ name }) => ({ project: name, line: `line of ${name}` }))) }
}, Layer.effect(Own, Effect.gen(function*() {
  return { name: (yield* (yield* Place).project).name }
})))

const no = () => Effect.die("nobody asks for it here")
const ofSeveral = program(record, {
  get: { run: no },
  list: {
    run: ({ kind }) =>
      Stream.fromEffect(Effect.map(Effect.flatMap(Place, (place) => place.project), ({ name }) => ({ id: "WEB-1", title: `${kind} of ${name}`, header: {} })))
  },
  put: { run: no },
  log: { run: no },
  check: { run: () => Stream.empty }
}, Layer.empty)

const caller = { _tag: "Service" } as const

let owner: Owner
let sent: Array<RemoteCommand>
let answers: ReadonlyArray<RemoteOutput>
let built: number
beforeEach(() => {
  owner = makeOwner()
  owner.project("facturas", null)
  owner.project("agenda", null)
  owner.project("far", null, "server")
  sent = []
  answers = []
  built = 0
})
afterEach(() => owner.remove())

const remote = Layer.effect(Remote, Effect.sync(() => {
  built += 1
  return Remote.of({
    run: (command) => {
      sent.push(command)
      return Stream.fromIterable(answers)
    },
    version: () => Effect.succeed("2.0.0"),
    sendPending: () => Effect.succeed([{ requestId: "one", program: "answer", says: "no" }])
  })
}))

const modules: Record<string, object> = {
  "programs/progress": { default: ofItsProject },
  "programs/record": { default: ofSeveral },
  "remote/index": { default: remote }
}
const test = (name: string, body: Effect.Effect<void, unknown, Ask | Place>, its = modules) =>
  it.effect(name, () =>
    body.pipe(
      Effect.provide(layerAskFrom((path) => (path in its ? Promise.resolve(its[path]!) : undefined))),
      Effect.provide(Layer.sync(Place, () => owner.place(owner.root)))
    ))
const project = (name: string) =>
  Effect.gen(function*() {
    return (yield* (yield* Place).projects).find((one): one is Project => one.name === name)!
  })
const bytes = (text: string) => new TextEncoder().encode(text)
const out = (text: string): RemoteOutput => ({ _tag: "Out", bytes: bytes(text) })
const end = (code: ExitCode): RemoteOutput => ({ _tag: "End", code })

describe("what the notifier and the hooks ask of the other programs", () => {
  test("runs here with what belongs to its project, and never to the one asked before", Effect.gen(function*() {
    const { ask } = yield* Ask
    const lines = (name: string) => Effect.flatMap(project(name), (one) => Stream.runCollect(ask(progress, "only", {}, { caller, project: one })))
    expect(yield* lines("facturas")).toEqual([{ project: "facturas", line: "line of facturas" }])
    const both = yield* Effect.all([lines("agenda"), lines("facturas")], { concurrency: 2 })
    expect(both.flat().map(({ line }) => line)).toEqual(["line of agenda", "line of facturas"])
    expect(sent).toEqual([])
  }))

  test("goes to the server of its project, through one connection, with a line cut anywhere", Effect.gen(function*() {
    const { ask, sendKept } = yield* Ask
    const far = yield* project("far")
    const line = `${JSON.stringify({ project: "far", line: "En marcha: 1 (años)" })}\n`
    const whole = Buffer.from(line + line)
    const cut = whole.indexOf(Buffer.from("ñ")) + 1
    answers = [{ _tag: "Out", bytes: whole.subarray(0, cut) }, { _tag: "Err", bytes: bytes("a warning") }, { _tag: "Out", bytes: whole.subarray(cut) }, end(0)]
    const lines = yield* Stream.runCollect(ask(progress, "only", {}, { caller, project: far }))
    expect(lines.map((one) => one.line)).toEqual(["En marcha: 1 (años)", "En marcha: 1 (años)"])

    answers = [out(`{"version":"2.0.0"}\n`), end(0)]
    yield* Stream.runDrain(ask(inbox, "only", { follow: true, after: 7 }, { caller, project: far }))
    expect(sent.map(({ args, program, writes }) => ({ args, program, writes }))).toEqual([
      { program: "progress", args: ["--json"], writes: false },
      { program: "inbox", args: ["--follow", "--after", "7", "--json"], writes: false }
    ])
    expect(yield* sendKept(far)).toHaveLength(1)
    expect(built).toBe(1)
  }))

  test("asks for one form of a program that has several, here and on a server", Effect.gen(function*() {
    const { ask } = yield* Ask
    const list = (name: string) =>
      Effect.flatMap(project(name), (one) => Stream.runCollect(ask(record, "list", { kind: "backlog" }, { caller, project: one })))
    expect(yield* list("facturas")).toEqual([{ id: "WEB-1", title: "backlog of facturas", header: {} }])
    answers = [out(`{"id":"WEB-2","title":"far","header":{}}\n`), end(0)]
    expect(yield* list("far")).toEqual([{ id: "WEB-2", title: "far", header: {} }])
    expect(sent.map(({ args, program }) => [program, ...args])).toEqual([["record", "list", "backlog", "--json"]])
  }))

  test("gives a server on standard input what the owner typed, and never in the arguments", Effect.gen(function*() {
    const { ask } = yield* Ask
    const far = yield* project("far")
    const id = DatedId.make("2026-12-23-production")
    const words = "Sí, que salga"
    answers = [out(`{"release":"${id}","state":"approved","environment":"production","destructive":false}\n`), end(0)]
    expect(yield* Stream.runCollect(ask(release, "approve", { release: id, words }, { caller: { _tag: "Controller", tool: "claude", chat: "chat-1" }, project: far }))).toMatchObject([{ state: "approved" }])
    expect(sent.map(({ args, input, program }) => ({ program, args, input: new TextDecoder().decode(input as Uint8Array) }))).toEqual([{ program: "release", args: ["approve", id, "--json"], input: words }])
  }))

  test("says what the server said when it fails, and what it does not understand", Effect.gen(function*() {
    const { ask } = yield* Ask
    const far = yield* project("far")
    const failure = Effect.flip(Stream.runDrain(ask(progress, "only", {}, { caller, project: far })))
    answers = [{ _tag: "Err", bytes: bytes("mstack: there is no store\n") }, end(3)]
    expect((yield* failure).message).toContain("mstack: there is no store")
    answers = [out("Welcome to the server\n"), end(0)]
    expect(yield* failure).toBeInstanceOf(Unavailable)
  }))

  let opens = 0
  const kept: Array<ReadonlyArray<number>> = []
  const forwards = Layer.effect(Forwards, Effect.suspend(() => {
    opens += 1
    return opens === 1 ? Effect.fail(new Unavailable({ needs: "machine.db", says: "it is busy" })) : Effect.succeed(Forwards.of({
      open: no,
      close: no,
      follow: (_, serving) => Effect.sync(() => void kept.push(serving))
    }))
  }))
  test("keeps the ports of what a server serves, also when the first time it could not", Effect.gen(function*() {
    const { keepPorts } = yield* Ask
    const far = yield* project("far")
    expect((yield* Effect.flip(keepPorts(far, [4310]))).message).toContain("it is busy")
    yield* keepPorts(far, [4310])
    yield* keepPorts(far, [])
    expect({ kept, opens }).toEqual({ kept: [[4310], []], opens: 2 })
  }), { ...modules, "remote/index": { default: remote, layerForwards: forwards } })

  test("says it when this build does not have the program, or the way to a server", Effect.gen(function*() {
    const { ask } = yield* Ask
    for (const name of ["facturas", "far"]) {
      const failure = yield* Effect.flip(Stream.runDrain(ask(progress, "only", {}, { caller, project: yield* project(name) })))
      expect(failure).toMatchObject({ _tag: "Unavailable", says: "this build of mstack does not have it" })
    }
  }), {})
})
