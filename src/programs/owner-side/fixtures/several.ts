import { Context, Effect, Layer, Stream } from "effect"
import { join } from "node:path"
import { layerMachineStore } from "../../../../test/support/store.ts"
import { parseCommand } from "../../../core/program/arguments.ts"
import type { AnyProgram } from "../../../core/program/contract.ts"
import { Place } from "../../../core/program/place.ts"
import type { Project } from "../../../core/program/place.ts"
import { Misused } from "../../../core/schema/errors.ts"
import type { ExitCode } from "../../../core/schema/errors.ts"
import { Files } from "../../../core/services/platform.ts"
import { Remote } from "../../../core/services/remote.ts"
import type { RemoteOutput } from "../../../core/services/remote.ts"
import { MachineStore } from "../../../core/services/store.ts"
import { Ask, layerAskFrom } from "../../../notifier/ask.ts"
import { chatFiles } from "../../../notifier/layers.ts"
import inbox from "../../inbox.ts"
import progress from "../../progress.ts"
import { act, controller, desk } from "./desk.ts"
import type { As } from "./desk.ts"

// The projects of one chat, each with its own store and records in memory, and what is of the computer once for all. One
// that has a `host` is on a server: what it is asked goes as the text of a command and comes back as lines of JSON.

export interface Its {
  readonly files?: Readonly<Record<string, string>>
  readonly host?: string
  /** The folder of its controller, when it is not the one of this chat. */
  readonly controller?: string
}

const programs: Readonly<Record<string, AnyProgram>> = { inbox, progress } as never

export const several = Effect.fnUntraced(function*(all: Readonly<Record<string, Its>>, { isPortfolio = true } = {}) {
  const root = yield* Effect.flatMap(Files, (files) => files.temporaryFolder("mstack several ")).pipe(Effect.provide(chatFiles))
  const folder = join(root, "chat")
  const names = Object.keys(all)
  const projects = names.map((name): Project => ({ name, path: join(root, name), host: all[name]!.host ?? null, controller: all[name]!.controller ?? folder }))
  const machine = yield* Layer.build(layerMachineStore)
  const sides = new Map<string, Context.Context<any>>()
  for (const name of names) sides.set(name, Context.merge(yield* Layer.build(desk(all[name]!.files)), machine))
  const off = new Set<string>()

  const placeOf = (name: string | undefined) => {
    const named = projects.find((one) => one.name === name) ?? (projects.length === 1 ? projects[0] : undefined)
    return Place.of({
      project: named === undefined ? Effect.fail(new Misused({ says: `this folder has ${names.length} projects. Say which one: --project <name>` })) : Effect.succeed(named),
      projects: Effect.succeed(projects),
      controller: Effect.succeed({ folder, chat: { tool: "claude", id: "chat-1" }, projects, isPortfolio }),
      folder,
      mstackHome: join(root, "home", ".mstack"),
      env: {}
    })
  }

  /** What the program has where the project is. The place is of who calls. */
  const layer = Layer.unwrap(Effect.gen(function*() {
    const { name } = yield* (yield* Place).project
    return Layer.succeedContext(Context.omit(Place)(sides.get(name)!) as Context.Context<never>)
  }))

  const server = Layer.succeed(Remote, {
    run: ({ args, caller, program, project }) =>
      Stream.unwrap(Effect.gen(function*() {
        if (off.has(project.name)) return Stream.make<[RemoteOutput, RemoteOutput]>({ _tag: "Err", bytes: Buffer.from("no route to host") }, { _tag: "End", code: 3 })
        const its = programs[program]!
        const parsed = parseCommand(its.contract, args)
        if (parsed._tag !== "Run") return yield* Effect.die(parsed)
        const there = Place.of({ ...placeOf(project.name), project: Effect.succeed({ ...project, name: "as-it-is-there", host: null }), controller: Effect.undefined })
        const lines = yield* act(its, parsed.word, parsed.given, { caller }).pipe(
          Effect.provideService(Place, there),
          Effect.provide(sides.get(project.name)! as Context.Context<any>)
        )
        return Stream.make<[RemoteOutput, RemoteOutput]>(
          { _tag: "Out", bytes: Buffer.from(lines.map((line) => `${JSON.stringify(line)}\n`).join("")) },
          { _tag: "End", code: 0 as ExitCode }
        )
      })) as Stream.Stream<RemoteOutput>,
    version: () => Effect.succeed("2.0.0"),
    sendPending: () => Effect.succeed([])
  })

  const load = (path: string) => {
    if (path === "remote/index") return Promise.resolve({ default: server })
    const its = programs[path.replace("programs/", "")]
    return its === undefined ? undefined : Promise.resolve({ default: { ...its, layer } })
  }

  /** A command of the registered chat, with `--project` or without it. Then no store of a project is there. */
  const run = (program: AnyProgram, word: string, given: object, { project, ...as }: As & { readonly project?: string } = {}) => {
    const place = placeOf(project)
    const isHere = project !== undefined || (projects.length === 1 && projects[0]!.host === null)
    const side = isHere ? sides.get(project ?? names[0]!)! : Context.empty()
    return Effect.gen(function*() {
      const ask = Context.get(yield* Layer.build(layerAskFrom(load).pipe(Layer.provide(Layer.succeed(Place, place)))), Ask)
      const files = yield* Layer.build(chatFiles)
      const context = Context.merge(Context.merge(side, machine), files).pipe(Context.add(Ask, ask), Context.add(Place, place)) as Context.Context<any>
      return yield* Effect.provideContext(act(program, word, given, { caller: controller, ...as }), context)
    }).pipe(Effect.scoped)
  }

  return {
    folder,
    run,
    /** What the test looks at of one project. */
    in: (name: string) => <A, E>(body: Effect.Effect<A, E, any>) => Effect.provideContext(body, sides.get(name)!) as Effect.Effect<A, E>,
    machine: Context.get(machine, MachineStore),
    place: placeOf,
    turnOff: (name: string) => void off.add(name)
  }
})
