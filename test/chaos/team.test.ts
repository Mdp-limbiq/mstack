import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Uuid } from "../../src/core/schema/ids.ts"
import { Store } from "../../src/core/services/store.ts"
import { arrives, world } from "../../src/dsh/supervisor/fixtures/world.ts"
import { newId, wordsFor } from "../../src/dsh/supervisor/words.ts"
import type { Entry } from "../support/model-server/index.ts"
import { setClock } from "../support/clock.ts"
import { cameAgain, repeatedIn } from "./team.ts"

// What the trial looks for in what a model receives, with the words that mstack says now: with others it would find nothing,
// and say that all is well.

it.effect("the trial sees a message that came again, and a body that is there twice", () => {
  const { found, layer } = world({ opens: true })
  return Effect.gen(function*() {
    yield* setClock()
    const store = yield* Store
    const message = newId()
    yield* arrives("again: mstack direct all-001", "yes", { message, kind: "duty.escalated", subject: "all-001" as never })
    const session = newId()
    const hears = (attempts: number) =>
      Effect.gen(function*() {
        yield* store.transaction((tx) => tx.update("inbox", { message }, { attempts }))
        return (yield* wordsFor(session, yield* store.rows("inbox"))).map(({ text }): Entry => ({ kind: "user", text }))
      })
    const first = yield* hears(0)
    const said: Entry = { kind: "assistant", text: "Done" }
    expect(cameAgain(first)).toEqual([])
    const lost = yield* hears(1)
    found.set(session, new Map<Uuid, "heard">([[message, "heard"]]))
    const heard = yield* hears(1)
    for (const again of [lost, heard]) expect(cameAgain([...first, said, ...again])).toEqual([{ change: "all-001", id: message }])
    expect([...repeatedIn([...first, said, ...heard])]).toEqual([])
    expect([...repeatedIn([...first, said, ...lost])]).toEqual([message])
  }).pipe(Effect.provide(layer))
})
