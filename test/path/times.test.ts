import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { Day, Slug } from "../../src/core/schema/ids.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { digest } from "../../src/core/telemetry/index.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, gate, makeModelServer, say } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"

interface Stats {
  readonly llmMs: number
  readonly toolMs: number
  readonly ttftMs: number
  readonly ttftSteps: number
}
interface Seen {
  readonly failed?: string
  readonly writer: { readonly before: Stats; readonly resumed: Stats; readonly after: Stats }
  readonly reviewer: Stats
}

const slow = (words: string) => call("bash", { command: `sleep 0.1; echo ${words}` })

it.live("the digest has the times that dsh measured of each role, also of a session that was resumed or closed in a turn", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    const held = gate()
    const model = yield* makeModelServer({
      sessions: [
        { name: "writer", match: "You are `writer/", turns: [[slow("the-words-of-it"), say("one")], [slow("more"), say("two")]] },
        { name: "reviewer", match: "You are `reviewer/", turns: [[slow("read"), say("never said", { hold: held })]] }
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const figures = Effect.map(digest(Day.make(new Date(Date.now() - 86_400_000).toISOString().slice(0, 10))), (lines) => {
        const times = lines.filter((one) => (one as { readonly kind: string }).kind === "times") as unknown as ReadonlyArray<Record<string, number | string>>
        // The day of UTC may change in the middle
        const sum = (role: string, column: string) => times.filter((one) => one["role"] === role).reduce((all, one) => all + Number(one[column]), 0)
        const of = (role: string) => ({ llmMs: sum(role, "llm_ms"), toolMs: sum(role, "tool_ms"), ttftMs: sum(role, "ttft_ms"), ttftSteps: sum(role, "ttft_steps") })
        return { text: JSON.stringify(lines), writer: of("writer"), reviewer: of("reviewer") }
      })
      const { running, seen } = yield* Effect.scoped(Effect.gen(function*() {
        const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-times.ts"))
        const ended = store.waitFor(store.row("event", { kind: "session.tried" }))
        yield* Effect.gen(function*() {
          yield* held.arrived
          yield* store.transaction((tx) => tx.event({ actor: "test", kind: "session.asked", subject: Slug.make("reviewer"), data: {} }))
          yield* ended
        }).pipe(Effect.raceFirst(ended), dsh.unlessItEnds)
        yield* held.open
        return { running: yield* figures, seen: JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json"))) as Seen }
      }))
      expect(seen.failed).toBeUndefined()

      const { reviewer, writer: { after, before, resumed } } = seen
      expect(resumed).toEqual(before)
      for (const figure of ["llmMs", "toolMs", "ttftMs", "ttftSteps"] as const) {
        expect(before[figure], figure).toBeGreaterThan(0)
        expect(after[figure], figure).toBeGreaterThan(before[figure])
        expect(reviewer[figure], figure).toBeGreaterThan(0)
      }
      const said = ({ llmMs, toolMs, ttftMs, ttftSteps }: Stats) => ({ llmMs, toolMs, ttftMs, ttftSteps })
      expect(running).toMatchObject({ writer: said(after), reviewer: said(reviewer) })
      // Now no dsh runs
      expect(yield* figures).toEqual(running)
      const ids = (yield* store.rows("session")).map(({ id }) => id)
      expect(ids).toHaveLength(2)
      for (const text of ["words", "facturas", world.project, ...ids]) expect(running.text).not.toContain(text)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 60_000)
