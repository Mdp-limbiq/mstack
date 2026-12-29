import { Context, Duration, Effect, Fiber, Layer } from "effect"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { findPlace } from "../../src/core/program/find-place.ts"
import { Place } from "../../src/core/program/place.ts"
import type { InboxItem } from "../../src/core/program/contracts/inbox.ts"
import { printYaml } from "../../src/core/schema/codec.ts"
import { Address } from "../../src/core/schema/address.ts"
import { Uuid } from "../../src/core/schema/ids.ts"
import { Files } from "../../src/core/services/platform.ts"
import { MachineStore, Store } from "../../src/core/services/store.ts"
import { layerMachineStore } from "../../src/core/state/index.ts"
import { openChat } from "../../src/notifier/fixtures/application.ts"
import type { Ran } from "../../src/notifier/fixtures/application.ts"
import { runsAlways } from "../../src/notifier/fixtures/launchd.ts"
import { ownerText } from "../../src/owner-text/index.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { putHooks } from "../../src/programs/setup/install.ts"
import { makeComputer } from "../live/first-change/computer.ts"
import { asked } from "../live/first-change/trial.ts"
import { call, makeModelServer } from "../support/model-server/index.ts"
import type { ModelRequest, ScriptedSession, Step } from "../support/model-server/index.ts"
import { endConnections, host, makeSshServer } from "../support/ssh.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { buildWith } from "./built.ts"
import { makeGates, teamOf } from "./first-change.ts"
import { layerStoresOf } from "./layer.ts"
import { alreadySignedInto, redirect } from "./signed-in.ts"

// The owner's computer and a server, and the network between them that is cut while everybody works. On the server there is
// a real dsh with its bus and its supervisor, and a scripted model. On the owner's one, the notifier, that somebody starts
// again when it ends, and a chat that does what its hooks and mstack tell it. What goes between them is the `ssh` and the
// `sshd` of this computer. Everything is `mstack` as it was built.

type Item = typeof InboxItem.Type

/** What the owner wrote with no connection, and that is not of the change that the team is doing. */
export const said = { hello: "¿Cómo va el vencimiento?", second: "Quiero exportar las facturas a un archivo.", other: "Mejor con palabras." }

/** The general CTO of the first change, that also answers what the owner asked once it gets there. */
const alsoAnswers = ({ turns, ...session }: ScriptedSession): ScriptedSession => ({
  ...session,
  turns: (request) => {
    const texts = request.conversation.filter(({ kind }) => kind === "user").map(({ text }) => text).join("\n")
    const [before, after] = texts.split(said.hello)
    const did = request.conversation.some(({ kind, tool }) => kind === "call" && tool === "send")
    if (after !== undefined && !did) {
      return call("send", { address: "controller", reply_to: [...before!.matchAll(/id ([0-9a-f-]{36})/g)].at(-1)![1], text: "Ya se puede usar." })
    }
    return (turns as (request: ModelRequest) => Step)(request)
  }
})

export interface Options {
  /** The least that the network is cut. The work that goes on there may take longer. */
  readonly lasts: Duration.Input
  readonly print?: (text: string) => void
}

export const cutTheNetwork = Effect.fnUntraced(function*({ lasts, print = () => {} }: Options) {
  const files = yield* Files

  // ---------------------------------------------------------------- the server

  const world = yield* makeWorld({ inside: outsideTemporary, bare: true })
  yield* alreadySignedInto(world.mstackHome)
  const gates = makeGates()
  const model = yield* makeModelServer({ sessions: teamOf(gates).map((one) => one.name === "general-cto" ? alsoAnswers(one) : one) })
  const servers = { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: model.url }
  const mstack = yield* buildWith(join(world.root, "mstack"), servers)
  const program = (bin: string, first = "") => {
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, "mstack"), `#!/bin/sh\n${first}exec '${process.execPath}' '${mstack}' "$@"\n`)
    chmodSync(join(bin, "mstack"), 0o755)
    return bin
  }
  const path = `${dirname(process.execPath)}:${world.env["PATH"]}`
  const there = yield* makeComputer({
    folder: join(world.root, "there"),
    home: world.home,
    mstack,
    env: { ...world.env, ...servers },
    print: (text) => Effect.sync(() => print(text))
  })
  // An answer that gets there can be held before it does anything, until the network is as the test wants it
  const [held, began] = [join(world.root, "held"), join(world.root, "began")]
  const holdsAnswer = `if [ "$1" = answer ] && [ -e '${held}' ]; then touch '${began}'; while [ -e '${held}' ]; do sleep 0.05; done; fi\n`
  const { link, bin } = yield* makeSshServer({
    folder: join(world.root, "ssh"),
    home: world.home,
    env: { ...world.env, ...servers, PATH: `${program(join(world.root, "bin"), holdsAnswer)}:${path}` }
  })

  // ---------------------------------------------------------------- the owner's computer

  const home = join(world.root, "mac", "home")
  const office = join(world.root, "mac", "facturas controller")
  yield* Effect.forEach([home, office, join(home, ".claude")], (folder) => files.makeFolder(folder, 0o700))
  const mstackHome = join(home, ".mstack")
  const env = { ...world.env, HOME: home, TZ: "America/Montevideo", PATH: `${bin}:${program(join(world.root, "mac", "bin"))}:${path}` }
  yield* Effect.addFinalizer(() => endConnections(mstackHome, bin))
  const place = Layer.effect(Place, findPlace({ folder: office, project: undefined, env: { HOME: home } }))
  yield* putHooks.pipe(Effect.provide(Layer.mergeAll(layerSystem, ownerText("es"), place)))
  const mac = Context.get(yield* Layer.build(layerMachineStore.pipe(Layer.provide(Layer.merge(layerSystem, place)))), MachineStore)
  const notifier = yield* runsAlways(join(world.root, "mac", "bin", "mstack"), ["notifier"], { cwd: home, env: { ...env, MSTACK_CALLER: "service" } })
  /** What the owner asks for in their next message, as the command that the model of the chat runs for it. */
  let next: (run: (args: string, input?: string) => Promise<Ran>) => Promise<void> = async () => {}
  const chat = yield* Effect.acquireRelease(
    Effect.sync(() => openChat({ tool: "claude", home, folder: office, env, obeys: (_, { run }) => next(run) })),
    (its) => Effect.sync(() => its.quit())
  )

  /** The owner asks for it, the chat runs it, and it has to end like this. */
  const runs = Effect.fnUntraced(function*(args: string, input = "", code = 0) {
    let ended: Ran | undefined
    next = async (run) => void (ended = await run(args, input))
    yield* Effect.promise(() => chat.write(input === "" ? "Hazlo." : input))
    if (ended === undefined) return yield* Effect.die(new Error(`the chat did not run mstack ${args}`))
    print(`$ mstack ${args}   -> ${ended.code}\n${ended.out}${ended.err}`)
    if (ended.code !== code) return yield* Effect.die(new Error(`mstack ${args} ended with ${ended.code}:\n${ended.out}${ended.err}`))
    return ended.out
  })
  const marks = (kind: string) =>
    chat.lines.flatMap(({ by, text }) => by === "chat" && text.startsWith(`A ti: ${kind}/`) ? [text.slice("A ti: ".length)] : [])
  const wasTold = (kind: string, count = 1) =>
    Effect.promise(async () => {
      await chat.until(() => marks(kind).length >= count)
      await chat.rest()
      return marks(kind)
    })
  /** As a command of the chat, that the test kills. */
  const halfway = (args: ReadonlyArray<string>, input: string) =>
    Effect.sync(() => {
      const child = spawn("mstack", args, { cwd: office, env: { ...env, CLAUDE_CODE_SESSION_ID: chat.id() }, stdio: ["pipe", "ignore", "ignore"] })
      child.stdin.end(input)
      return child
    })

  // ---------------------------------------------------------------- the project starts, from the owner's chat

  notifier.launch()
  yield* mac.waitFor(mac.row("lease", { name: "notifier" }))
  yield* Effect.promise(() => chat.open())
  yield* runs(`controller here --tool claude --host ${host} --project '${there.project}'`)
  const row = (which: string) => ({ model: which, effort: "medium", pool: "main" })
  yield* runs("init", printYaml({
    name: "Facturas",
    goal: "Que un estudio contable sepa cuándo vence cada factura.",
    reality_test: "Con la fecha de una factura y sus días, el programa dice la fecha en que vence, también cuando cae en otro mes.",
    level: "pilot",
    owner_language: "es",
    roles: { "general-cto": row("gpt-5.6-sol"), "line-cto": row("gpt-5.6-sol"), "infrastructure-cto": row("gpt-5.6-sol"), writer: row("gpt-5.6-sol"), reviewer: row("gpt-5.6-terra"), product: row("gpt-5.6-sol") }
  }))
  yield* there.describeProduct

  return yield* Effect.gen(function*() {
    const store = yield* Store
    const supervisor = yield* there.supervise
    yield* Effect.forkScoped(Effect.flatMap(supervisor.exitCode, (code) =>
      Effect.sync(() => print(`mstack supervise ended with ${code}`))))
    yield* store.waitFor(Effect.map(store.row("service", { name: "dsh" }), (one) => one?.seen_at ?? undefined))
    yield* Effect.promise(() => chat.write("Hola"))

    yield* runs("request draft", asked)
    const inbox = Effect.map(runs("inbox --json"), (out) => out.trim().split("\n").map((line) => JSON.parse(line) as Item))
    const draft = (yield* inbox).find((one) => one.class === "request-draft")!
    yield* runs(`inbox --shown ${draft.mark}`)
    yield* runs(draft.next.replace(/^mstack /, ""))
    yield* gates.take.arrived
    yield* gates.take.open
    yield* wasTold("product")
    const sheet = (yield* inbox).find((one) => one.class === "product")!
    yield* runs(`inbox --shown ${sheet.mark}`)
    yield* runs(sheet.next.split(", or mstack ")[1]!, "Sí, así. Empecemos por un uso completo.")
    const [decision] = yield* wasTold("decision")
    const id = /^decision\/(.+)@/.exec(decision!)![1]!
    yield* gates.write.arrived
    yield* runs("status")

    // -------------------------------------------------------------- the network is cut

    const cutAt = Date.now()
    const answer = [id, "--option", "A", "--request-id", randomUUID()]
    yield* files.write(held, "")
    const first = yield* halfway(["answer", ...answer], "La que recomiendas.")
    while ((yield* files.info(began)) === undefined) yield* Effect.sleep("20 millis")
    print("== nothing comes back any more: the answer got there, and nobody here hears that it was done")
    link.silence("answers")
    yield* files.remove(held)
    yield* store.waitFor(store.row("call", { request_id: Uuid.make(answer.at(-1)!) }))
    first.kill("SIGKILL")
    print("== nothing passes any more, and the answer was killed before it was heard")
    link.silence()
    notifier.kill()

    // The team goes on by itself
    const work = yield* Effect.forkChild(Effect.gen(function*() {
      for (const gate of ["write", "review", "repair", "finish"] as const) {
        yield* gates[gate].arrived
        print(`== the team is at ${gate}`)
        yield* gates[gate].open
      }
      yield* store.waitFor(store.row("outbox", { kind: "request.done" }))
      print("== the team finished what was asked")
    }))

    // The owner answers and asks. The same answer again, because nobody knew of it
    const kept = [yield* runs(`answer ${answer.join(" ")}`, "La que recomiendas.")]
    kept.push(yield* runs("send general-cto", said.hello))
    yield* Effect.promise(link.close)
    const asks = randomUUID()
    kept.push(yield* runs(`request draft --request-id ${asks}`, said.second))
    // Killed at once, wherever it is, and given again
    for (let time = 0; time < 5; time++) {
      const late = yield* halfway(["request", "draft", "--request-id", asks], said.second)
      yield* Effect.sleep(`${100 + time * 150} millis`)
      late.kill("SIGKILL")
    }
    kept.push(yield* runs(`request draft --request-id ${asks}`, said.second))
    kept.push(yield* runs(`answer ${id} --option B`, said.other))
    const old = yield* runs("status")
    const pending = yield* mac.rows("pending", {}, { order: ["at"] })
    notifier.kill()

    yield* Fiber.join(work)
    const left = Duration.toMillis(lasts) - (Date.now() - cutAt)
    if (left > 0) yield* Effect.sleep(left)

    // -------------------------------------------------------------- it is back

    const cut = Math.round((Date.now() - cutAt) / 1000)
    print(`== the network is back after ${cut} seconds`)
    yield* Effect.promise(link.mend)
    // Somebody kills the one that is sending what was kept, in the middle of it
    yield* store.waitFor(store.row("call", { request_id: pending[1]!.request_id }))
    notifier.kill()
    yield* mac.waitFor(Effect.map(mac.row("pending", {}), (one) => one === undefined ? true : undefined))
    yield* wasTold("refused")
    const [done] = yield* wasTold("request")
    const both = yield* inbox
    const now = yield* runs("status")
    yield* store.waitFor(Effect.map(store.rows("session", { state: "busy" }), (busy) => busy.length === 0 ? true : undefined))

    // What the server said to the owner's chat from its first day, as its own table has it
    const toChat = yield* store.rows("outbox", { address: Address.make("controller") })
    const wanted = (yield* store.rows("event", { kind: { in: toChat.map(({ kind }) => kind) } }, { order: ["seq"] })).map(({ kind, seq }) => ({ kind, seq }))
    const arrivedSeqs = Effect.map(mac.rows("wake", { chat: chat.id() }, { order: ["event_seq"] }), (rows) => rows.map(({ event_seq }) => event_seq))
    yield* mac.waitFor(Effect.map(arrivedSeqs, (seqs) => wanted.every(({ seq }) => seqs.includes(seq)) ? true : undefined))

    const result = {
      kept,
      old,
      now,
      pending,
      /** The marks of all that the chat was told. */
      told: { refused: marks("refused"), request: done, decision: marks("decision") },
      inbox: both,
      wakes: { wanted, arrived: yield* arrivedSeqs, waiting: (yield* mac.rows("wake", { taken_at: null })).length },
      left: { pending: yield* mac.rows("pending"), kept: yield* files.list(join(mstackHome, "remote", "facturas", "kept")).pipe(Effect.orElseSucceed(() => [])) },
      calls: yield* store.rows("call", {}, { order: ["at"] }),
      answered: yield* store.rows("outbox", { kind: "decision.answered" }),
      toCto: yield* store.rows("outbox", { address: Address.make("general-cto"), from_address: Address.make("controller") }),
      requests: yield* files.list(join(there.project, ".mstack", "records", "requests")),
      decision: yield* files.read(join(there.project, ".mstack", "records", "decisions", `${id}.md`)),
      merged: yield* there.git("log", "--format=%s", "--grep=Mstack-Change", "main"),
      starts: notifier.starts(),
      said: notifier.said,
      unexpected: model.unexpected,
      /** In seconds. */
      cut
    }
    yield* runs("supervise --stop")
    yield* supervisor.exitCode
    return result
  }).pipe(Effect.scoped, Effect.provide(layerStoresOf({ mstackHome: world.mstackHome, project: there.project })))
}, Effect.scoped)
