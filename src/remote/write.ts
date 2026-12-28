import { Effect, Schema, Stream } from "effect"
import { localHour } from "../core/owner/local-time.ts"
import { everyProgram } from "../core/program/contract.ts"
import { Place } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { ProjectName } from "../core/schema/ids.ts"
import type { PendingRow } from "../core/schema/tables/index.ts"
import { Platform } from "../core/services/platform.ts"
import type { RemoteCommand, RemoteOutput } from "../core/services/remote.ts"
import { printedIn } from "../notifier/chat-file.ts"
import { answered, asErr, asJson, asOut, ending, isJson, readOf } from "./answered.ts"
import { lostSince, now } from "./lost.ts"
import { keep, keptFor, keptWith, readInput, takeOut } from "./pending.ts"
import { askingOnce, callerOf, sendAll, sentOf } from "./send.ts"
import type { Ended } from "./send.ts"
import { brokeAt, noConnectionTo, notKnown } from "./there.ts"

// A command that changes something there. With no connection it is kept, and it never goes before one that the owner gave
// earlier.

/** Nobody would send it: the notifier looks at the projects of `projects.yaml`. */
const isFollowed = Effect.fnUntraced(function*({ host, name }: RemoteCommand["project"]) {
  return Schema.is(ProjectName)(name) && (yield* (yield* Place).projects).some((one) => one.name === name && one.host === host)
})

const markShown = (args: ReadonlyArray<string>) => {
  const at = args.findIndex((one) => /^--shown(=|$)/.test(one))
  return at === -1 ? undefined : args[at]!.split("=")[1] ?? args[at + 1]
}

/** The chat told the owner, whatever the server does with it, and its hooks run here. */
const shownHere = ({ args, caller, program, project }: RemoteCommand) => {
  const mark = program === "inbox" ? markShown(args) : undefined
  return mark === undefined ? Effect.void : printedIn(caller, [{ project: project.name, mark }])
}

const keepIt = Effect.fnUntraced(function*(command: RemoteCommand, why: string, says: string) {
  const { args, project, requestId } = command
  if (!(yield* isFollowed(project))) {
    return yield* new Unavailable({ needs: project.host!, says: `${why}${says === "" ? "" : `: ${says}`}. It was not kept, because ~/.mstack/projects.yaml does not have ${project.name}` })
  }
  if (!(yield* keptOnce(command))) return sameId(command)
  yield* shownHere(command)
  return ending(
    0,
    ...(says === "" ? [] : [asErr(`${says}\n`)]),
    asOut(isJson(args)
      ? `${JSON.stringify({ kept: true, sent: false, request_id: requestId, why })}\n`
      : `kept, not sent yet: ${why}. It is sent by itself, in its order, when it can be. Do not give it again (request ${requestId})\n`)
  )
})

const without = Effect.fnUntraced(function*({ project }: RemoteCommand) {
  const since = (yield* lostSince(project.name)) ?? (yield* now)
  return `there is no connection with ${project.host} since ${localHour(since, yield* (yield* Platform).timeZone)}`
})

/** The same command that was kept with this id, and not another one or one of another project. */
const isSame = Effect.fnUntraced(function*(row: PendingRow, { args, input, program, project }: RemoteCommand) {
  if (row.project !== project.name || row.program !== program || JSON.stringify(row.arguments) !== JSON.stringify(args)) return false
  return Buffer.compare((yield* readInput(row)) ?? new Uint8Array(), input ?? new Uint8Array()) === 0
})

/** What was kept with this id. One that goes while it is looked at is not there. */
const lookFor = Effect.fnUntraced(function*(command: RemoteCommand) {
  const row = yield* keptWith(command.requestId)
  if (row === undefined) return undefined
  return yield* isSame(row, command).pipe(
    Effect.map((isSame) => ({ row, isSame })),
    Effect.catchTag("FileFailed", (error) =>
      Effect.flatMap(keptWith(command.requestId), (still) => still === undefined ? Effect.undefined : Effect.fail(error)))
  )
})

/** False when the id is of another command: another program may be keeping it at the same time. */
const keptOnce = Effect.fnUntraced(function*(command: RemoteCommand) {
  const { args, input, program, project, requestId } = command
  while (true) {
    const before = yield* lookFor(command)
    if (before !== undefined) return before.isSame
    if (yield* keep({ project: project.name, requestId, program, args, input, caller: callerOf(command) })) return true
  }
})

const sameId = ({ program, requestId }: RemoteCommand) =>
  ending(1, asErr(
    `mstack ${program}: refused: ${everyProgram.sameId}\nThe request id ${requestId} is of another command, that was kept and not sent yet\nLeave out \`--request-id\`, or give the same input\n`
  ))

const given = Effect.fnUntraced(function*(command: RemoteCommand, { code, err, out }: Ended) {
  const said = err.length === 0 ? [] : [{ _tag: "Err", bytes: err } satisfies RemoteOutput]
  const read = readOf(command)
  if (code === 0 && read !== undefined) return ending(code, ...said, asOut(yield* answered(read, out, command)))
  if (code === 0) yield* shownHere(command)
  return ending(code, ...said, ...(out.length === 0 ? [] : [{ _tag: "Out", bytes: out } satisfies RemoteOutput]))
})

/** What was kept goes first. Says why this one has to wait for it, if it has to. */
const afterTheOthers = Effect.fnUntraced(function*(command: RemoteCommand) {
  const { project, requestId } = command
  const mine = yield* lookFor(command)
  if (mine?.isSame === false) return { _tag: "SameId" } as const
  if ((yield* keptFor(project.name)).length === 0) return undefined
  const sent = yield* sendAll(project).pipe(
    Effect.map((refused) => ({ refused, says: "", isCut: undefined })),
    Effect.catch((error) =>
      Effect.succeed({ refused: [], says: error._tag === "Cut" ? noConnectionTo(error).message : error.message, isCut: error._tag === "Cut" }))
  )
  const isRefused = (id: string) => sent.refused.some((one) => one.requestId === id)
  const left = (yield* keptFor(project.name)).filter(({ request_id }) => !isRefused(request_id))
  if (left.length > 0) return { _tag: "Waits", says: sent.says, isCut: sent.isCut ?? (yield* lostSince(project.name)) !== undefined } as const
  // Whoever gave it again is told now why it was refused
  if (mine !== undefined && isRefused(requestId)) yield* takeOut(mine.row)
  return undefined
})

export const writing = (command: RemoteCommand) =>
  Stream.unwrap(Effect.gen(function*() {
    const { args, project, requestId } = command
    const first = yield* afterTheOthers(command)
    if (first?._tag === "SameId") return sameId(command)
    if (first?._tag === "Waits") {
      return yield* keepIt(command, first.isCut ? yield* without(command) : "one that was kept before goes first, and it could not be sent", first.says)
    }
    const sent = yield* sentOf({ ...command, args: readOf(command) === undefined ? args : asJson(args) }, callerOf(command))
    const ended = yield* askingOnce(project, sent).pipe(
      Effect.catchTag("Cut", (cut) => Effect.succeed(cut)),
      Effect.mapError((error) =>
        error._tag === "Broke"
          ? brokeAt({ host: error.host, says: `${error.says}. ${notKnown}: give it again with \`--request-id ${requestId}\`, and it is done once` })
          : error)
    )
    return "_tag" in ended ? yield* keepIt(command, yield* without(command), ended.says) : yield* given(command, ended)
  }))
