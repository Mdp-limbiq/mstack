import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { Refused } from "../../core/schema/errors.ts"
import { Git } from "../../core/services/platform.ts"
import { Store } from "../../core/services/store.ts"
import { Programs } from "../roles/programs.ts"
import type { Rest } from "./at-work.ts"
import { openNext } from "./fibers/items.ts"
import { commit, layerUnused, lineCto, outbox, world } from "./fixtures/world.ts"

const item = (id: string, over: object = {}) => ({
  [`backlog/${id}.md`]: `---\n${printYaml({
    format: "2.0", rev: 1, id, line: "web", milestone: "m1", priority: 1, state: "open", request: "upkeep", after: [], blocked_by: null,
    serves: "The request", opens: "itself", kind: "fix", goal: "The date is there", left_out: "Everything else", proof: "The date is seen",
    touches: [`src/${id}.ts`], marked_at: commit, ...over
  })}---\n# ${id} is missing\n`
})

/** With an `open` that writes who called it, and its row when it does it. */
const opening = (files: Readonly<Record<string, string>>, refuses: { now: boolean } = { now: false }) => {
  const given: Array<unknown> = []
  const { layer } = world({ opens: true, records: { files } })
  const open = {
    run: (word: string, input: { readonly name: string; readonly item: string; readonly touches: ReadonlyArray<string> }, { caller }: { readonly caller: unknown }) =>
      Effect.gen(function*() {
        given.push({ word, caller, ...input })
        if (refuses.now) return yield* new Refused({ rule: "same-files", says: "another change has its files", satisfy: "Wait" })
        yield* (yield* Store).transaction((tx) =>
          tx.insert("change", {
            name: input.name as never, item: input.item as never, line: "web" as never, kind: "fix", writer: `writer/${input.name}` as never, opened_base: commit,
            into: null, swarm: false, state: "open", touches: [`src/${input.item}.ts`], opened_at: tx.at, ended_at: null
          }))
      })
  }
  const its = Layer.mergeAll(
    Layer.succeed(Programs, { load: () => Effect.succeed(open as never) }),
    Layer.mock(Git)({ resolve: () => Effect.succeed(commit), readFile: () => Effect.succeed(undefined) })
  )
  return { given, layer: Layer.mergeAll(layerUnused, layer, its) }
}

describe("an item that is prepared", () => {
  it.effect("opens as the supervisor, with what it says, once, and one for each pass", () => {
    const { given, layer } = opening({ ...item("WEB-001"), ...item("WEB-002", { priority: 2 }) })
    return Effect.gen(function*() {
      yield* setClock()
      const rests = new Map<string, Rest>()
      yield* openNext(rests)
      expect(given).toEqual([{
        word: "only", caller: { _tag: "Supervisor" }, name: "web-001", item: "WEB-001"
      }])
      yield* openNext(rests)
      yield* openNext(rests)
      expect(given.map((one) => (one as { readonly item: string }).item)).toEqual(["WEB-001", "WEB-002"])
      expect(yield* outbox(yield* Store)).toEqual([])
    }).pipe(Effect.provide(layer))
  })

  it.effect("of a request that waits for its own limit leaves its room to the others, and opens when it ends", () => {
    const limited = `---\n${printYaml({
      format: "2.0", rev: 1, state: "taken", items: ["WEB-001"], limit_draft: null, evidence: null, tried: null,
      limit: { words: "de noche no", not_between: ["22:00", "08:00"], time_zone: "UTC", until_used_percent: null }
    })}---\n## Pedido\n\nQue salga.\n`
    const { given, layer } = opening({ ...item("WEB-001", { request: "2026-12-22-fechas" }), ...item("WEB-002", { priority: 2 }), "requests/2026-12-22-fechas.md": limited })
    return Effect.gen(function*() {
      const opened = () => given.map((one) => (one as { readonly item: string }).item)
      yield* setClock("2026-12-23T23:00:00.000Z")
      yield* openNext(new Map())
      yield* openNext(new Map())
      expect(opened()).toEqual(["WEB-002"])
      yield* setClock("2026-12-24T08:00:00.000Z")
      yield* openNext(new Map())
      expect(opened()).toEqual(["WEB-002", "WEB-001"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("has another name when its first change was abandoned", () => {
    const { given, layer } = opening(item("WEB-001"))
    return Effect.gen(function*() {
      yield* setClock()
      yield* openNext(new Map())
      yield* (yield* Store).transaction((tx) => tx.update("change", {}, { state: "abandoned", ended_at: tx.at }))
      yield* openNext(new Map())
      expect(given.map((one) => (one as { readonly name: string }).name)).toEqual(["web-001", "web-001-2"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("that `open` refuses is said once to its CTO, rests, holds no other one, and is tried again", () => {
    const refuses = { now: true }
    const { given, layer } = opening({ ...item("WEB-001"), ...item("WEB-002", { priority: 2 }) }, refuses)
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const rests = new Map<string, Rest>()
      yield* openNext(rests)
      const [flag] = yield* store.rows("outbox", { kind: "flag" })
      expect(flag).toMatchObject({ address: lineCto, subject: "WEB-001" })
      refuses.now = false
      yield* openNext(rests)
      expect(given.map((one) => (one as { readonly item: string }).item)).toEqual(["WEB-001", "WEB-002"])
      yield* openNext(rests)
      expect(given).toHaveLength(2)
      refuses.now = true
      yield* pass("1 hour")
      yield* openNext(rests)
      expect(given).toHaveLength(3)
      expect(yield* store.rows("outbox", { kind: "flag" })).toHaveLength(1)
    }).pipe(Effect.provide(layer))
  })

  it.effect("does not open when it is the turn of its CTO", () => {
    const { given, layer } = opening(item("WEB-001", { opens: "cto" }))
    return Effect.gen(function*() {
      yield* setClock()
      yield* openNext(new Map())
      expect(given).toEqual([])
    }).pipe(Effect.provide(layer))
  })
})
