import { Effect } from "effect"
import { join } from "node:path"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import type { World } from "../support/world.ts"
import { waitsForAnother } from "../../src/dsh/accounts/document.ts"
import { startDsh } from "./dsh.ts"
import type { DshOptions } from "./dsh.ts"
import { layerStoreAt } from "./layer.ts"

/** Two projects of one computer, each with its dsh, and a role in each that waits for what the test says: `twoTurns`. */
export const twoDsh = Effect.fnUntraced(function*(worlds: readonly [World, World], modelServer: string, options: DshOptions, plugin = "try-plan.ts") {
  const both = yield* Effect.forEach(worlds, (world) =>
    Effect.map(startDsh(world, modelServer, join(import.meta.dirname, "plugin", plugin), options), (dsh) => ({ dsh, world })))
  const inBoth = <A, E>(work: (world: World) => Effect.Effect<A, E, Store | Files>) =>
    Effect.forEach(both, ({ dsh, world }) => dsh.unlessItEnds(work(world).pipe(Effect.provide(layerStoreAt(world.project)))), { concurrency: "unbounded" })
  const seenIn = ({ state }: World) =>
    Effect.flatMap(Files, (files) => Effect.map(Effect.orDie(files.read(join(state, "seen.json"))), (text) => JSON.parse(text) as unknown))
  /** One that failed has said why, and will not say this. */
  const heard = (what: string) =>
    inBoth((world) =>
      Effect.gen(function*() {
        const store = yield* Store
        const files = yield* Files
        yield* store.waitFor(Effect.gen(function*() {
          const there = yield* store.row("event", { kind: `session.${what}` })
          if (there !== undefined || (yield* store.row("event", { kind: "session.tried" })) === undefined) return there
          return yield* Effect.die(new Error(JSON.stringify(yield* Effect.provideService(seenIn(world), Files, files))))
        }))
      }))
  const linesWith = (words: string) =>
    Effect.map(Effect.forEach(both, ({ dsh }) => dsh.log), (logs) => logs.flatMap((log) => log.split("\n").filter((line) => line.includes(words))))
  return {
    heard,
    /** Of what the two of them logged. */
    linesWith,
    /** How many times one of them waited for the renewal of the other. */
    waits: Effect.map(linesWith(waitsForAnother), (lines) => lines.length),
    tell: (what: string) =>
      inBoth(() => Effect.flatMap(Store, (store) => store.transaction((tx) => tx.event({ actor: "test", kind: `session.${what}`, subject: "test", data: {} })))),
    /** How the turns of each one ended. */
    seen: Effect.andThen(heard("tried"), inBoth(seenIn))
  }
})
