import { Effect, Layer, Stream } from "effect"
import type { Place } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import type { Files, Locks, Platform, Processes } from "../core/services/platform.ts"
import { Remote } from "../core/services/remote.ts"
import type { RemoteCommand, RemoteOutput } from "../core/services/remote.ts"
import type { MachineStore } from "../core/services/store.ts"
import { layerPlatform, layerSystem } from "../platform/layer.ts"
import { noConnection } from "../platform/ssh-hook.ts"
import type { FarComputer } from "../platform/ssh-hook.ts"
import { aboutOf, answered, asErr, asJson, asOut, ending, isJson, readOf } from "./answered.ts"
import { layerForwards as layerForwardsOver } from "./forwards.ts"
import type { Forwards } from "./forwards-service.ts"
import { asking, askingOnce, callerOf, collected, sendAll, sentOf } from "./send.ts"
import { atTerminal, layerSsh } from "./ssh.ts"
import { statusWithout } from "./status.ts"
import { layerStoreWhenAsked } from "./store.ts"
import { Broke, brokeAt, farRunAtTerminal, howItEnded, isExitCode, noConnectionTo, runThere } from "./there.ts"
import type { Cut } from "./there.ts"
import { writing } from "./write.ts"

// The programs of a project that runs on a server, asked from the owner's computer.

type Around = Place | Files | Locks | Platform | Processes | FarComputer | MachineStore | Forwards

const failing = (host: string | null) => (error: { readonly _tag: string; readonly message: string }): Unavailable =>
  error instanceof Unavailable
    ? error
    : error instanceof Broke
    ? brokeAt(error)
    : error._tag === "Cut"
    ? noConnectionTo(error as Cut)
    : new Unavailable({ needs: host ?? "the server", says: error.message })

const versionOf = Effect.fnUntraced(function*(host: string) {
  const { out } = yield* collected(runThere({ host, program: "--version", args: [], caller: "service", timeZone: "UTC" })).pipe(
    Effect.mapError(failing(host))
  )
  return Buffer.from(out).toString("utf8").trim().replace(/^mstack /, "")
})

/**
 * The owner opens an account: it asks them for things, and a key that is typed is not seen. It gets this terminal, and it
 * is never kept: later there is nobody to answer.
 */
const isAsked = ({ args, caller, input, program }: RemoteCommand) =>
  program === "account" && args[0] === "add" && input === undefined && caller._tag === "Owner" && caller.inputIsTerminal

const askingThePerson = (command: RemoteCommand) =>
  Stream.fromEffect(Effect.gen(function*() {
    const sent = yield* sentOf(command, callerOf(command))
    yield* versionOf(sent.host)
    const code = yield* atTerminal(farRunAtTerminal(sent))
    if (code === noConnection) return yield* new Unavailable({ needs: sent.host, says: "the connection with it broke" })
    if (!isExitCode(code)) return yield* new Unavailable({ needs: `mstack in ${sent.host}`, says: `it ${howItEnded(code)}` })
    return { _tag: "End", code } satisfies RemoteOutput
  }))

/** What the server answered, or what it said the last time. */
const status = (command: RemoteCommand) =>
  Stream.unwrap(Effect.gen(function*() {
    const { args, caller, project } = command
    const sent = yield* sentOf({ ...command, args: asJson(args) }, callerOf(command))
    const ended = yield* askingOnce(project, sent).pipe(Effect.catchTag("Cut", (cut) => Effect.succeed(cut)))
    if (!("_tag" in ended)) {
      const said = ended.err.length === 0 ? [] : [{ _tag: "Err", bytes: ended.err } satisfies RemoteOutput]
      return ending(ended.code, ...said, asOut(ended.code === 0 ? yield* answered(readOf(command)!, ended.out, command) : Buffer.from(ended.out).toString("utf8")))
    }
    // The page of the owner would take what is old for what is now
    if (caller._tag === "Service") return yield* noConnectionTo(ended)
    const { knows, text } = yield* statusWithout(project.name, aboutOf(args), isJson(args))
    return ending(knows ? 0 : 3, ...(ended.says === "" ? [] : [asErr(`${ended.says}\n`)]), asOut(text))
  }))

const reading = (command: RemoteCommand) =>
  Stream.unwrap(Effect.map(sentOf(command, callerOf(command)), (sent) => asking(command.project, sent)))

const wayOf = (command: RemoteCommand) =>
  isAsked(command) ? askingThePerson(command) : command.writes ? writing(command) : command.program === "status" ? status(command) : reading(command)

const layerRemote = Layer.effect(Remote, Effect.gen(function*() {
  const around = yield* Effect.context<Around>()
  return Remote.of({
    run: (command) => wayOf(command).pipe(Stream.mapError(failing(command.project.host)), Stream.provideContext(around)),
    version: (host) => versionOf(host).pipe(Effect.provideContext(around)),
    sendPending: (project) =>
      sendAll(project).pipe(
        // Another program of this computer is sending them
        Effect.catchTag("Locked", () => Effect.succeed([])),
        Effect.mapError(failing(project.host)),
        Effect.provideContext(around)
      )
  })
}))

const connection = layerSsh.pipe(Layer.provideMerge(Layer.mergeAll(layerSystem, layerPlatform)))
const withStore = layerStoreWhenAsked.pipe(Layer.provideMerge(connection))

/** The ports of what is served there, for the notifier. */
export const layerForwards: Layer.Layer<Forwards, Unavailable, Place> = layerForwardsOver.pipe(Layer.provide(withStore))

const layer: Layer.Layer<Remote, Unavailable, Place> = layerRemote.pipe(
  Layer.provide(layerForwardsOver.pipe(Layer.provideMerge(withStore)))
)
export default layer
