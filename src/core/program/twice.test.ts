import { expect, it } from "@effect/vitest"
import { Deferred, Effect, Layer, Schema } from "effect"
import { layerStore } from "../../../test/support/store.ts"
import { Uuid } from "../schema/ids.ts"
import { Store } from "../services/store.ts"
import type { Caller } from "./caller.ts"
import { contract, form, program } from "./contract.ts"
import { input } from "./fields.ts"
import { runTool } from "./tool.ts"

const id = Uuid.make("0b5f3c52-6f6d-4f0e-9a39-6d737461636b")
const caller: Extract<Caller, { _tag: "Role" }> = { _tag: "Role", role: "writer", address: "writer/fechas", session: "7" }

/** A program that writes in the store, and whose first two calls are inside `run` at the same time. */
const makeWork = Effect.gen(function*() {
  const both = yield* Deferred.make<void>()
  let inside = 0
  const its = contract({
    name: "work",
    runsOn: "project",
    forms: { only: form({ does: "Works", input: { body: input.prose("Any") }, output: Schema.String, who: ["writer"], writes: true }) }
  })
  return program(its, {
    only: {
      run: ({ body }, { kept }) =>
        Effect.gen(function*() {
          const store = yield* Store
          inside += 1
          const name = `work-${inside}`
          if (inside === 2) yield* Deferred.succeed(both, undefined)
          yield* Deferred.await(both)
          yield* store.transaction((tx) =>
            Effect.gen(function*() {
              yield* tx.insert("lease", { name, holder: body, expires_at: tx.at })
              const row = kept?.(name)
              if (row !== undefined) yield* tx.keepCall(row)
            })
          )
          return name
        })
    }
  }, Layer.effect(Store, Effect.never))
})

const twice = (first: string, second: string) =>
  Effect.gen(function*() {
    const work = yield* makeWork
    const answers = yield* Effect.all(
      [first, second].map((body) => runTool(work, { word: "only", given: { body }, caller, requestId: id })),
      { concurrency: 2 }
    )
    return { answers, done: yield* (yield* Store).rows("lease"), calls: yield* (yield* Store).rows("call") }
  }).pipe(Effect.provide(layerStore))

it.effect("does once what two ask at the same time with one id, and both get its result", () =>
  Effect.gen(function*() {
    const { answers, calls, done } = yield* twice("a", "a")
    expect(done).toHaveLength(1)
    expect(calls).toMatchObject([{ exit_code: 0 }])
    expect(answers).toEqual([0, 1].map(() => ({ code: 0, text: `${done[0]!.name}\n` })))
  }))

it.effect("refuses the second one when it asks for another thing", () =>
  Effect.gen(function*() {
    const { answers, done } = yield* twice("a", "b")
    expect(done).toHaveLength(1)
    expect(answers.map(({ code }) => code).sort()).toEqual([0, 1])
    expect(answers.find(({ code }) => code === 1)!.text).toContain("refused: same-request-id")
  }))
