import { Clock, Effect, Schedule, Stream } from "effect"
import { join } from "node:path"
import { writeCaller } from "../core/program/caller.ts"
import { Place } from "../core/program/place.ts"
import type { Project } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import type { ExitCode } from "../core/schema/errors.ts"
import type { Time } from "../core/schema/ids.ts"
import type { PendingRow } from "../core/schema/tables/index.ts"
import { Files, Locks, Platform } from "../core/services/platform.ts"
import type { RemoteCommand, RemoteOutput } from "../core/services/remote.ts"
import { MachineStore } from "../core/services/store.ts"
import { remoteFolder } from "./folder.ts"
import { connectionBack, connectionLost, now, timeOf } from "./lost.ts"
import { keptFor, readKept, sweep, takeOut, writeBeside } from "./pending.ts"
import { wasOpen } from "./ssh.ts"
import { Broke, notKnown, runThere } from "./there.ts"
import type { Cut, Sent } from "./there.ts"

// How a command gets to the server: at once, or later with the ones that were kept.

export type Command = Pick<RemoteCommand, "project" | "program" | "args" | "input" | "requestId">

/** What travels. `caller` as it is written there. */
export const sentOf = Effect.fnUntraced(function*({ args, input, program, project, requestId }: Command, caller: string) {
  if (project.host === null) return yield* new Unavailable({ needs: project.name, says: "it is on this computer, and not on a server" })
  return {
    host: project.host,
    program,
    args: ["--project", project.path, "--request-id", requestId, ...args],
    caller,
    timeZone: yield* (yield* Platform).timeZone,
    input
  } satisfies Sent
})

/** A role works where the team runs, so none has a command that travels. */
export const callerOf = ({ caller }: Pick<RemoteCommand, "caller">) => writeCaller(caller) ?? "service"

/** When each project was last heard, for as long as this program lives. */
const heard = new Map<string, Time>()

const isCut = (error: unknown): error is Cut => (error as Partial<Cut>)._tag === "Cut"

/** Writes down that the connection broke, or that it is there again: also a program that breaks says that it is. */
const noticing = <E, R>(project: string, its: Stream.Stream<RemoteOutput, E | Cut, R>) =>
  Stream.suspend(() => {
    let isFirst = true
    return its.pipe(
      Stream.tap(() =>
        Effect.gen(function*() {
          heard.set(project, timeOf(yield* Clock.currentTimeMillis))
          if (!isFirst) return
          isFirst = false
          yield* connectionBack(project)
        })),
      Stream.tapError((error) => isCut(error) ? connectionLost(project, heard.get(project)) : error instanceof Broke ? connectionBack(project) : Effect.void)
    )
  })

/**
 * What it was that broke twice after the program had begun. A server that answers now was there: then somebody ended the
 * shell that runs the program, or all that the connection had there.
 */
const whatBroke = Effect.fnUntraced(function*(project: string, { host, program }: Sent, cut: Cut) {
  if (!cut.began) return yield* cut
  yield* Stream.runDrain(noticing(project, runThere({ host, program: "--version", args: [], caller: "service", timeZone: "UTC" }))).pipe(
    Effect.mapError((error) => isCut(error) ? cut : error)
  )
  return yield* new Broke({ host, says: `\`mstack ${program}\` ended there without a result, and the connection works` })
})

/**
 * One that was found cut before anything was given is asked once more: the connection that was open may be from before the
 * computer slept, and a new one works at once. The server knows the second by its id.
 */
export const asking = (project: Project, sent: Sent) => {
  const once = noticing(project.name, runThere(sent))
  return Stream.unwrap(Effect.gen(function*() {
    const isOld = yield* wasOpen(sent.host)
    let gave = false
    return once.pipe(
      Stream.tap(() => Effect.sync(() => void (gave = true))),
      Stream.catchTag("Cut", (cut) => !gave && (isOld || (cut as Cut).began) ? once : Stream.fail(cut as Cut)),
      Stream.catchTag("Cut", (cut) => gave ? Stream.fail(cut as Cut) : Stream.fromEffect(whatBroke(project.name, sent, cut as Cut)))
    )
  }))
}

export interface Ended {
  readonly code: ExitCode
  readonly out: Uint8Array
  readonly err: Uint8Array
}

/** Whole or nothing: what a command that writes prints is given when it is known that it was done. */
export const collected = <E, R>(its: Stream.Stream<RemoteOutput, E, R>) =>
  Effect.map(Stream.runCollect(its), (all): Ended => {
    const of = (tag: "Out" | "Err") => Buffer.concat(all.flatMap((one) => one._tag === tag ? [one.bytes] : []))
    const end = all.at(-1)
    return { code: end?._tag === "End" ? end.code : 3, out: of("Out"), err: of("Err") }
  })

/** Both attempts write, so the first one may have been done there although its answer was lost. */
export const askingOnce = (project: Project, sent: Sent) =>
  Effect.gen(function*() {
    const isOld = yield* wasOpen(sent.host)
    const once = collected(noticing(project.name, runThere(sent)))
    return yield* once.pipe(
      Effect.catchTag("Cut", (cut) => isOld || (cut as Cut).began ? once : Effect.fail(cut as Cut)),
      Effect.catchTag("Cut", (cut) => whatBroke(project.name, sent, cut as Cut))
    )
  })

// ---------------------------------------------------------------- the ones that were kept

export interface RefusedThere {
  readonly requestId: string
  readonly program: string
  readonly says: string
}

/** One program at a time sends them, or their order would be lost. */
const alone = Effect.fnUntraced(function*(project: string) {
  const folder = remoteFolder((yield* Place).mstackHome, project)
  yield* (yield* Files).makeFolder(folder, 0o700)
  yield* (yield* Locks).tryHold(join(folder, "sending.lock")).pipe(
    Effect.retry({ while: (error) => error._tag === "Locked", schedule: Schedule.spaced("100 millis"), times: 100 })
  )
})

/** After this long saying that it cannot, with a connection that works, it is not something that passes by itself. */
const longest = 3_600_000

/** What the server said of one of them, or that it has to wait. */
const sendOne = Effect.fnUntraced(function*(project: Project, row: PendingRow) {
  const { program, request_id } = row
  const its = yield* readKept(row).pipe(
    Effect.catchTag(["FileFailed", "SchemaError"], (error) => Effect.succeed(String(error.message)))
  )
  // What it was is not known any more, so nobody can send it, and it would hold the others without end
  if (typeof its === "string") return { requestId: request_id, program, says: `what was kept with it cannot be read: ${its}` } satisfies RefusedThere
  const { beside, input } = its
  yield* (yield* MachineStore).transaction((tx) => tx.update("pending", { request_id }, { tried_at: tx.at }))
  const sent = yield* sentOf({ project, program, args: row.arguments, input, requestId: request_id }, beside.caller)
  const { code, says } = yield* askingOnce(project, sent).pipe(
    // The time with no connection is not of the ones in which the server cannot do it
    Effect.tapError((error) => isCut(error) && beside.failing_since !== null ? writeBeside(row, { ...beside, failing_since: null }) : Effect.void),
    Effect.map(({ code, err }) => ({ code, says: Buffer.from(err).toString("utf8").trim() })),
    Effect.catchTag("Broke", (broke) => Effect.succeed({ code: 3, says: `${(broke as Broke).says}. ${notKnown}` }))
  )
  if (code === 0 || code === 4) return yield* Effect.as(takeOut(row), undefined)
  if (code === 3) {
    const at = yield* now
    const since = beside.failing_since ?? at
    if (Date.parse(at) - Date.parse(since) < longest) {
      yield* writeBeside(row, { ...beside, failing_since: since })
      return yield* new Unavailable({ needs: project.host!, says: says === "" ? `\`mstack ${program}\` ended there with 3` : says })
    }
  }
  return { requestId: request_id, program, says } satisfies RefusedThere
})

/**
 * Sends them in their order. The ones that the server refuses are given and their rows stay, until somebody has told the
 * chat. One that could not be done holds the ones that come after it.
 */
export const sendAll = Effect.fnUntraced(function*(project: Project) {
  yield* alone(project.name)
  const refused: Array<RefusedThere> = []
  for (const row of yield* keptFor(project.name)) {
    const one = yield* sendOne(project, row).pipe(
      // What was refused before it is told now
      Effect.catch((error) => refused.length === 0 ? Effect.fail(error) : Effect.succeed("waits" as const))
    )
    if (one === "waits") return refused
    if (one !== undefined) refused.push(one)
  }
  yield* sweep(project.name)
  return refused
}, Effect.scoped)
