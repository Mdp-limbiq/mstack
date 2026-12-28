import { Context, Effect, Layer, Schema, Stream } from "effect"
import { randomUUID } from "node:crypto"
import type { Caller } from "../core/program/caller.ts"
import { commandOf, outputsOf } from "../core/program/contract.ts"
import type { AnyProgram, Contract, Form, Forms, ProgramError } from "../core/program/contract.ts"
import { now, optionName } from "../core/program/fields.ts"
import type { InputOf } from "../core/program/fields.ts"
import { Place } from "../core/program/place.ts"
import type { Project } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { Uuid } from "../core/schema/ids.ts"
import { Remote } from "../core/services/remote.ts"
import { importModule } from "../modules.ts"
import { Forwards } from "../remote/forwards-service.ts"
import { untilDone } from "../remote/once.ts"

// The notifier and the hooks have no way of their own to know what waits: they ask the same programs that the chat uses,
// in this process when the project is on this computer, and through the connection when it is on a server.

export interface Asked {
  readonly caller: Caller
  /** Without it, the one of the folder of this call. */
  readonly project?: Project
}

/** A command that was kept while there was no connection, and that the server refused. */
export interface RefusedThere {
  readonly requestId: string
  readonly program: string
  readonly says: string
}

export class Ask extends Context.Service<Ask, {
  /** `word`: which of its forms. The one of a program with a single form is `only`. */
  readonly ask: <F extends Forms, K extends keyof F & string>(
    its: Contract<string, F>,
    word: K,
    given: InputOf<F[K]["input"]>,
    asked: Asked
  ) => Stream.Stream<F[K]["output"]["Type"], ProgramError>
  /** Sends what was kept for a server, in its order. Gives what the server refused. */
  readonly sendKept: (project: Project) => Effect.Effect<ReadonlyArray<RefusedThere>, Unavailable>
  /** On this computer, the ports of what a server says that it is serving, and no other one. */
  readonly keepPorts: (project: Project, serving: ReadonlyArray<number>) => Effect.Effect<void, Unavailable>
}>()("mstack/notifier/Ask") {}

const missing = (needs: string) => new Unavailable({ needs, says: "this build of mstack does not have it" })

/** By its path in `src`, or nothing when this build does not have it. */
type Load = (path: string) => Promise<object> | undefined

/** The same input as it would be typed. */
export const argumentsOf = (its: Form, given: Readonly<Record<string, unknown>>): ReadonlyArray<string> =>
  now(its.input).flatMap(([key, field]) => {
    const value = given[key]
    if (value === undefined || value === false || field.from === "input") return []
    if (field.from === "argument") return [String(value)]
    return value === true ? [`--${optionName(key)}`] : [`--${optionName(key)}`, String(value)]
  })

/** What it takes on standard input, when that is a text. It is never an argument: any program of the computer sees those. */
const proseOf = (its: Form, given: Readonly<Record<string, unknown>>): Uint8Array | undefined => {
  const value = now(its.input).flatMap(([key, field]) => (field.from === "input" && field.shape === "prose" ? [given[key]] : []))[0]
  return typeof value === "string" ? Buffer.from(value) : undefined
}

const here = (load: Load, its: Contract, word: string, given: InputOf<Form["input"]>, caller: Caller) =>
  Stream.unwrap(Effect.gen(function*() {
    const module = load(`programs/${its.name}`)
    if (module === undefined) return yield* missing(`mstack ${its.name}`)
    const program = (yield* Effect.promise(() => module) as Effect.Effect<{ readonly default: AnyProgram }>).default
    const call = { caller, requestId: Uuid.make(randomUUID()) }
    const outputs = outputsOf(program.contract.forms[word]!, program.handlers[word]!, given, call)
    // What a program needs besides its place is what its own layer gives. `local`: one that was built for another project
    // has the store of that project
    return Stream.provide(outputs, program.layer, { local: true }) as Stream.Stream<unknown, ProgramError, Place>
  }))

const there = (
  remote: Remote["Service"],
  its: Contract,
  word: string,
  given: InputOf<Form["input"]>,
  caller: Caller,
  project: Project
) =>
  Stream.suspend(() => {
    const form = its.forms[word]!
    const needs = project.host ?? project.name
    const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(form.output))
    const errors: Array<Uint8Array> = []
    return remote.run({
      project,
      program: its.name,
      args: [...(word === "only" ? [] : [word]), ...argumentsOf(form, given), "--json"],
      input: proseOf(form, given),
      caller,
      requestId: randomUUID(),
      writes: false
    }).pipe(
      Stream.mapEffect((one) => {
        if (one._tag === "Out") return Effect.succeed([one.bytes])
        if (one._tag === "Err") errors.push(one.bytes)
        if (one._tag === "Err" || one.code === 0) return Effect.succeed([])
        const said = Buffer.concat(errors).toString("utf8").trim()
        return Effect.fail(new Unavailable({ needs, says: said === "" ? `it ended with ${one.code}` : said }))
      }),
      Stream.flattenIterable,
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter((line) => line.trim() !== ""),
      Stream.mapEffect((line) =>
        decode(line).pipe(
          Effect.mapError(() => new Unavailable({ needs, says: `it gave a line of \`${commandOf(its.name, word)}\` that this version of mstack does not know` }))
        )
      )
    )
  })

interface RemoteModule {
  readonly default: Layer.Layer<Remote, Unavailable, Place>
  readonly layerForwards?: Layer.Layer<Forwards, Unavailable, Place>
}

export const layerAskFrom = (load: Load) => Layer.effect(Ask, Effect.gen(function*() {
  const place = yield* Place
  const scope = yield* Effect.scope

  // Loaded only when a project is on a server, and kept: its connection is one for all that is asked
  const module = Effect.suspend(() => {
    const found = load("remote/index")
    return found === undefined ? missing("the way to a server") : Effect.promise(() => found) as Effect.Effect<RemoteModule>
  })
  const built = <I, S>(service: Context.Key<I, S>, layerOf: (its: RemoteModule) => Layer.Layer<I, Unavailable, Place> | undefined) =>
    untilDone(Effect.gen(function*() {
      const layer = layerOf(yield* module)
      return layer === undefined ? undefined : Context.get(yield* Layer.buildWithScope(Layer.fresh(layer), scope), service)
    }).pipe(Effect.provideService(Place, place)))
  const remoteOf = yield* built(Remote, (its) => its.default)
  const forwards = yield* built(Forwards, (its) => its.layerForwards)
  const remote = Effect.flatMap(remoteOf, (its) => its === undefined ? missing("the way to a server") : Effect.succeed(its))

  const ask = (its: Contract, word: string, given: InputOf<Form["input"]>, { caller, project: asked }: Asked) =>
    Stream.unwrap(Effect.gen(function*() {
      // With none, or with several and none named, the program says what it needs
      const project = asked ?? (yield* place.project.pipe(Effect.catchTag("Misused", () => Effect.undefined)))
      if (its.runsOn === "project" && project !== undefined && project.host !== null) {
        return there(yield* remote, its, word, given, caller, project)
      }
      return here(load, its, word, given, caller).pipe(
        Stream.provideService(Place, asked === undefined ? place : Place.of({ ...place, project: Effect.succeed(asked) }))
      )
    }))

  return Ask.of({
    ask: ask as Ask["Service"]["ask"],
    sendKept: (project) => Effect.flatMap(remote, (its) => its.sendPending(project)),
    keepPorts: (project, serving) => Effect.flatMap(forwards, (its) => its === undefined ? Effect.void : its.follow(project, serving))
  })
}))

export const layerAsk = layerAskFrom(importModule)
