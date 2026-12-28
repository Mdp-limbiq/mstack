import { Deferred, Effect, Exit, Layer, Scope, Stream } from "effect"
import { randomInt } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import type { AddressInfo, Server, Socket } from "node:net"
import { connect } from "node:net"
import { join } from "node:path"
import { layerStore } from "../../../test/support/store.ts"
import { Address } from "../../core/schema/address.ts"
import { ChangeName } from "../../core/schema/ids.ts"
import { Files, Processes } from "../../core/services/platform.ts"
import type { RunningProcess } from "../../core/services/platform.ts"
import { Store } from "../../core/services/store.ts"
import type { NewMessage } from "../../core/services/store.ts"
import { layerSystem } from "../../platform/layer.ts"
import { makeBus } from "../index.ts"
import { urlOf } from "../server.ts"

// The real board in a folder of its own, with a port of its own, and who starts and kills it. Its path has a space.

export const layerParts = Layer.mergeAll(layerSystem, layerStore)

const listen = (server: Server, port: number) =>
  Effect.callback<number, Error>((resume) => {
    server.once("error", (error) => resume(Effect.fail(error)))
    server.listen(port, "127.0.0.1", () => resume(Effect.succeed((server.address() as AddressInfo).port)))
  })
const close = (server: Server) => Effect.callback<void>((resume) => void server.close(() => resume(Effect.void)))

/**
 * Below the ones that the system gives by itself: one of those can be of somebody else before the server takes it. The
 * next one is held until the test ends, and says to the other tests that this one is taken also while no server is on it.
 */
const freePort = Effect.suspend(() => {
  const port = randomInt(10_500, 19_500) * 2
  const held = createServer()
  const server = createServer()
  return listen(held, port + 1).pipe(
    Effect.andThen(listen(server, port)),
    Effect.tap(() => close(server)),
    Effect.onError(() => close(held)),
    Effect.tap(() => Effect.addFinalizer(() => close(held)))
  )
}).pipe(Effect.eventually)

export const usePort = (port: number) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) => tx.put("service", { name: "bus", port, pid: null, pid_started_at: null, seen_at: null })))

export const realBoard = Effect.gen(function*() {
  const files = yield* Files
  const processes = yield* Processes
  const store = yield* Store
  const project = yield* files.temporaryFolder("mstack bus ")
  const bus = yield* makeBus(store, files, project)
  const port = yield* freePort
  yield* usePort(port)
  const all = yield* Effect.scope
  let now: { readonly scope: Scope.Closeable; readonly running: RunningProcess } | undefined

  /** Ends when the server says that it serves: its token is on the disk then. */
  const start = Effect.gen(function*() {
    const scope = yield* Scope.fork(all)
    const { args, env, program } = bus.server(port)
    const running = yield* processes.start(program, args, {
      cwd: project,
      cleanEnv: true,
      env: { PATH: process.env["PATH"] ?? "", ...env }
    }).pipe(Effect.provideService(Scope.Scope, scope))
    const serves = yield* Deferred.make<void>()
    // It is read to the end: the server dies when it writes a line and nobody has the other side
    yield* running.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) => line.startsWith("serving a local board") ? Deferred.succeed(serves, undefined) : Effect.void),
      Effect.forkIn(scope)
    )
    const ended = Effect.flatMap(running.exitCode, (code) => Effect.die(new Error(`the board ended with ${code}, and never served on ${port}`)))
    yield* Effect.raceFirst(Deferred.await(serves), ended)
    now = { scope, running }
  })
  const end = (how: "SIGKILL" | "SIGTERM") =>
    Effect.gen(function*() {
      if (now === undefined) return
      const { running, scope } = now
      now = undefined
      process.kill(running.pid, how)
      yield* running.exitCode
      yield* Scope.close(scope, Exit.void)
    })

  const token = () => {
    const folder = join(project, ".mstack/bus/home/.config/board/local")
    const kept = readdirSync(folder).map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as { url: string; token: string })
    return kept.find(({ url }) => url === urlOf(port))!.token
  }

  /** As any program that found the token. */
  const call = (method: "GET" | "POST", path: string, body?: object) =>
    Effect.promise(async () => {
      const answer = await fetch(urlOf(port) + path, {
        method,
        headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
      return await answer.json() as any
    })

  /** Every message between roles that is on the board, in order. */
  const onBoard = Effect.gen(function*() {
    const found: Array<{ id: string; text: string; labels: Record<string, string>; channel: string; re: string | null }> = []
    let after = "0"
    while (true) {
      const { cursor, events } = yield* call("GET", `/events?after=${after}`)
      if (events.length === 0) return found
      for (const { message, type } of events) {
        if (type === "message.posted" && !String(message.labels.kind).startsWith("mstack.")) found.push(message)
      }
      after = cursor
    }
  })

  return {
    project,
    folder: join(project, ".mstack/bus"),
    port,
    bus,
    store,
    start,
    stop: end("SIGTERM"),
    kill: end("SIGKILL"),
    token,
    call,
    onBoard
  }
})
export type RealBoard = Effect.Success<typeof realBoard>

/**
 * Between the client and the board, and the bus uses its port from then on. `cutAnswers` lets that many posts arrive,
 * closes each one before its answer, and ends when it did.
 */
export const forwarder = Effect.fnUntraced(function*(board: RealBoard) {
  const open = new Set<Socket>()
  let toCut = 0
  let allCut = () => {}
  const server = createServer((client) => {
    const far = connect(board.port, "127.0.0.1")
    let cutting = false
    open.add(client).add(far)
    client.on("data", (part) => {
      if (toCut > 0 && part.includes("POST ")) {
        toCut -= 1
        cutting = true
      }
      far.write(part)
    })
    far.on("data", (part) => {
      if (!cutting) return client.write(part)
      cutting = false
      client.destroy()
      if (toCut === 0) allCut()
    })
    for (const [one, other] of [[client, far], [far, client]] as const) {
      one.on("error", () => {})
      one.on("close", () => {
        open.delete(one)
        // It ended before the board answered, so another post is cut in its place
        if (cutting) toCut += 1
        cutting = false
        other.destroy()
      })
    }
  })
  const port = yield* listen(server, 0).pipe(Effect.orDie)
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    server.close()
    for (const socket of open) socket.destroy()
  }))
  yield* usePort(port)
  /** The server writes the token for its own address, so after each start the one of this address is written beside it. */
  const giveToken = Effect.sync(() => writeToken(board.project, port, board.token()))
  yield* giveToken
  return {
    giveToken,
    cutAnswers: (count: number) =>
      Effect.callback<void>((resume) => {
        toCut = count
        allCut = () => resume(Effect.void)
      }),
    cutNow: Effect.sync(() => {
      for (const socket of open) socket.destroy()
    })
  }
})

export const writeToken = (project: string, port: number, token: string) => {
  const folder = join(project, ".mstack/bus/home/.config/board/local")
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, `test-${port}.json`), JSON.stringify({ url: urlOf(port), token, handle: "test" }))
}

export const writer = Address.make("writer/late")
export const cto = Address.make("line-cto/web")
export const late = ChangeName.make("late")

export const directed = (text: string, more: Partial<NewMessage> = {}) =>
  ({ kind: "change.directed", from: cto, to: writer, subject: "late", change: late, body: { text }, ...more }) as NewMessage

export const send = (message: NewMessage) => Effect.flatMap(Store, (store) => store.transaction((tx) => tx.send(message)))

/** Ends when `count` rows of `inbox` are there. */
export const arrived = (count: number) =>
  Effect.flatMap(Store, (store) =>
    store.waitFor(Effect.map(store.rows("inbox"), (rows) => rows.length >= count ? rows : undefined)))
