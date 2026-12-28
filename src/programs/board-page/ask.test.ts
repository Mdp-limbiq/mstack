import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer, Stream } from "effect"
import { readFileSync } from "node:fs"
import { setClock } from "../../../test/support/clock.ts"
import { startingRecords } from "../../../test/support/world.ts"
import { Place } from "../../core/program/place.ts"
import { Remote } from "../../core/services/remote.ts"
import type { RemoteCommand } from "../../core/services/remote.ts"
import { layerAskFrom } from "../../notifier/ask.ts"
import board from "../board.ts"
import inbox from "../inbox.ts"
import { act, actOnce, project } from "../owner-side/fixtures/desk.ts"
import progress from "../progress.ts"
import record from "../record.ts"
import status from "../status.ts"
import { asking, atWork, changes, files, office } from "./fixtures/office.ts"

const server = { ...project, host: "server" }
const inPlace = (change: Partial<typeof Place.Service>) => Layer.effect(Place, Effect.map(Place, (place) => Place.of({ ...place, ...change })))
const pathOf = Effect.map(asking(actOnce(board, "only", {})), ({ path }) => path as string)

describe("where the page asks", () => {
  it.effect("asks the server of the project, with commands that its programs know, and says the same", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* atWork
      const here = readFileSync(yield* pathOf, "utf8")

      const context = yield* Effect.context<never>()
      const sent: Array<RemoteCommand> = []
      const its = { status, progress, inbox }
      // The other side is the real programs, that get only what goes in the command
      const answer = ({ args, program }: RemoteCommand) => {
        const run = program === "record"
          ? act(record, args[0]!, { kind: args[1] }, { caller: { _tag: "Service" } })
          : act(its[program as keyof typeof its], "only", {}, { caller: { _tag: "Service" } })
        return (run as Effect.Effect<ReadonlyArray<object>, unknown, any>).pipe(
          Effect.provideContext(context as Context.Context<any>),
          Effect.orDie,
          Effect.map((all) => new TextEncoder().encode(all.map((one) => `${JSON.stringify(one)}\n`).join("")))
        )
      }
      const remote = Layer.succeed(Remote, {
        run: (command) => {
          sent.push(command)
          return Stream.concat(
            Stream.fromEffect(Effect.map(answer(command), (bytes) => ({ _tag: "Out", bytes }) as const)),
            Stream.succeed({ _tag: "End", code: 0 } as const)
          )
        },
        version: () => Effect.succeed("2.0.0"),
        sendPending: () => Effect.succeed([])
      })
      // Nothing of this computer answers for that project
      const ask = layerAskFrom((path) => (path === "remote/index" ? Promise.resolve({ default: remote }) : undefined))
      const { path } = yield* actOnce(board, "only", {}).pipe(
        Effect.provide(ask),
        Effect.provide(inPlace({ project: Effect.succeed(server), projects: Effect.succeed([server]) }))
      )
      expect(readFileSync(path, "utf8")).toBe(here)
      expect(sent.every(({ caller, writes }) => caller._tag === "Service" && !writes)).toBe(true)
      expect(sent.map(({ args, program }) => [program, ...args].join(" "))).toEqual([
        "record list project --json",
        "status --json",
        "progress --json",
        "inbox --json",
        ...["change", "backlog", "request", "decision", "notice", "architecture"].map((kind) => `record list ${kind} --json`)
      ])
    }).pipe(Effect.provide(office(files, changes))))

  it.effect("gives another file to a folder that is not in the list, though its name is the same", () =>
    Effect.gen(function*() {
      yield* setClock()
      const known = yield* pathOf
      const other = yield* pathOf.pipe(Effect.provide(inPlace({ project: Effect.succeed({ ...project, path: "/other/facturas" }) })))
      const odd = yield* pathOf.pipe(Effect.provide(inPlace({ project: Effect.succeed({ ...project, name: "../../x y" }) })))
      expect(known).toMatch(/\/board\/facturas\.html$/)
      expect(other).toMatch(/\/board\/facturas-[0-9a-f]{8}\.html$/)
      expect(odd).toMatch(/\/board\/-x-y-[0-9a-f]{8}\.html$/)
    }).pipe(Effect.provide(office())))

  it.effect("says it when there are no texts in the language of the project", () =>
    Effect.gen(function*() {
      yield* setClock()
      const failure = yield* Effect.flip(pathOf)
      expect(failure).toMatchObject({ _tag: "Unavailable", needs: "the texts of `board` in `eo`" })
    }).pipe(Effect.provide(office(startingRecords({ owner_language: "eo" })))))
})
