import { Effect, Schema, Stream } from "effect"
import type { AnyProgram, Handler } from "../core/program/contract.ts"
import { request } from "../core/program/contracts/request.ts"
import { serve } from "../core/program/contracts/serve.ts"
import { status } from "../core/program/contracts/status.ts"
import type { Place, Project } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import type { Files, Locks, Platform } from "../core/services/platform.ts"
import type { RemoteCommand, RemoteOutput } from "../core/services/remote.ts"
import { importModule } from "../modules.ts"
import { printedIn } from "../notifier/chat-file.ts"
import { Forwards } from "./forwards-service.ts"
import { keepStatus } from "./status.ts"

// What this computer has to do with what a program answered on the server. Those are asked for JSON, and what the owner
// asked for is printed here, with the words of the same program.

type Around = Forwards | Files | Locks | Place | Platform

interface Read {
  /** The file of the program, that has its words. */
  readonly module: string
  readonly word: string
  readonly output: Schema.Codec<any, any>
  /** What is printed in the place of what the server gave. */
  readonly does: (outputs: ReadonlyArray<any>, project: Project, command: RemoteCommand) => Effect.Effect<ReadonlyArray<unknown>, Unavailable, Around>
}

type Served = (typeof serve.forms.only.output)["Type"]
type Draft = (typeof request.forms.draft.output)["Type"]

const address = (port: number) => `http://127.0.0.1:${port}`

const reads: Readonly<Record<string, Read>> = {
  serve: {
    module: "programs/serve",
    word: "only",
    output: serve.forms.only.output,
    does: (outputs: ReadonlyArray<Served>, project) =>
      Effect.forEach(outputs, Effect.fnUntraced(function*(one) {
        const { change, side, url } = one
        const forwards = yield* Forwards
        if (url === null) return yield* Effect.as(forwards.close(project, { change, side }), one)
        return { ...one, url: address(yield* forwards.open(project, { change, side }, Number(new URL(url).port))) }
      }))
  },
  status: {
    module: "programs/status",
    word: "only",
    output: status.forms.only.output,
    does: (outputs, project, { args }) => Effect.as(aboutOf(args) === undefined ? keepStatus(project.name, outputs) : Effect.void, outputs)
  },
  "request draft": {
    module: "programs/request",
    word: "draft",
    output: request.forms.draft.output,
    // The program does it where it runs, and the hooks of this chat run here
    does: (outputs: ReadonlyArray<Draft>, project, { caller }) =>
      Effect.as(printedIn(caller, outputs.map(({ hash, id }) => ({ project: project.name, mark: `request/${id}@${hash}` }))), outputs)
  }
}

const json = "--json"
export const isJson = (args: ReadonlyArray<string>) => args.includes(json)
/** Of `mstack status`, that has one argument and no option of its own. */
export const aboutOf = (args: ReadonlyArray<string>) => args.find((one) => !one.startsWith("-"))

export const readOf = ({ args, program }: Pick<RemoteCommand, "args" | "program">): Read | undefined =>
  reads[program] ?? (args.includes("draft") ? reads[`${program} draft`] : undefined)

/** What travels: the same, and its answer as JSON. */
export const asJson = (args: ReadonlyArray<string>) => isJson(args) ? args : [json, ...args]

const printed = Effect.fnUntraced(function*({ module, word }: Read, outputs: ReadonlyArray<unknown>) {
  const { default: program } = (yield* Effect.promise(() => importModule(module)!)) as { readonly default: AnyProgram }
  const handler = program.handlers[word] as Handler<any>
  const text = handler.printAll?.(outputs as never) ?? outputs.map((one) => handler.print!(one as never)).join("\n")
  return text.endsWith("\n") ? text : `${text}\n`
})

/** What is printed for the answer of the server, once this computer did its part. */
export const answered = Effect.fnUntraced(function*(read: Read, out: Uint8Array, command: RemoteCommand) {
  const { args, project } = command
  const lines = Buffer.from(out).toString("utf8").split("\n").filter((one) => one.trim() !== "")
  const outputs = yield* Effect.forEach(lines, (one) => Schema.decodeUnknownEffect(Schema.fromJsonString(read.output))(one)).pipe(
    Effect.mapError(() => new Unavailable({ needs: project.host!, says: `it answered \`mstack ${command.program}\` with something that this version of mstack does not know` }))
  )
  const now = yield* read.does(outputs, project, command)
  if (!isJson(args)) return yield* printed(read, now)
  return (yield* Effect.forEach(now, (one) => Effect.orDie(Schema.encodeEffect(read.output)(one)))).map((one) => `${JSON.stringify(one)}\n`).join("")
})

export const asOut = (text: string): RemoteOutput => ({ _tag: "Out", bytes: Buffer.from(text) })
export const asErr = (text: string): RemoteOutput => ({ _tag: "Err", bytes: Buffer.from(text) })
export const ending = (code: Extract<RemoteOutput, { _tag: "End" }>["code"], ...before: ReadonlyArray<RemoteOutput>) =>
  Stream.fromIterable<RemoteOutput>([...before, { _tag: "End", code }])
