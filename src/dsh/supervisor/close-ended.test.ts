import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { AccountId, Effort, Uuid } from "../../core/schema/ids.ts"
import { Store } from "../../core/services/store.ts"
import { closeEnded, closeIdle } from "./close-ended.ts"
import { arrives, cto, dates, duty, openChange, turnEnds, world, writer } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"
import { taskOf } from "./task.ts"

describe("a session that has nothing to do", () => {
  /** Its turn ended at noon, that is when dsh says that the last thing happened in it. */
  const idle = Effect.gen(function*() {
    yield* setClock()
    yield* arrives("hello")
    yield* giveAll
    yield* turnEnds(cto, { _tag: "Ended" })
  })

  it.effect("is closed in dsh after five minutes, and it is still the session of its address", () => {
    const { layer, open } = world({ opens: true })
    return Effect.gen(function*() {
      yield* idle
      yield* pass("299 seconds")
      yield* closeIdle([])
      expect(open.size).toBe(1)
      yield* pass("1 second")
      yield* closeIdle([])
      expect(open.size).toBe(0)
      expect(yield* (yield* Store).rows("session")).toMatchObject([{ address: cto, state: "idle" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("is not closed while it owes something, while a message waits for it, or while it is in a turn", () => {
    const { busy, layer, open } = world({ opens: true })
    return Effect.gen(function*() {
      yield* idle
      yield* pass("1 hour")
      yield* closeIdle([taskOf(duty)])
      expect(open.size).toBe(1)
      const [session] = [...open]
      busy.add(session!)
      yield* closeIdle([])
      expect(open.size).toBe(1)
      busy.clear()
      yield* arrives("for the next turn", "no")
      yield* closeIdle([])
      expect(open.size).toBe(1)
    }).pipe(Effect.provide(layer))
  })

  it.effect("that dsh does not close now holds nobody, and is asked again", () => {
    const { fails, layer, open, said } = world({ opens: true })
    return Effect.gen(function*() {
      yield* openChange
      yield* session(writerId)
      open.add(writerId)
      yield* (yield* Store).transaction((tx) => tx.update("change", { name: dates }, { state: "abandoned", ended_at: tx.at }))
      fails.close = true
      yield* closeEnded
      expect(said.join()).toContain("the session of writer/dates is not closed yet")
      expect(yield* (yield* Store).rows("session")).toMatchObject([{ state: "idle" }])
      fails.close = false
      yield* closeEnded
      expect(yield* (yield* Store).rows("session")).toMatchObject([{ state: "ended" }])
    }).pipe(Effect.provide(layer))
  })
})

const writerId = Uuid.make("11111111-0000-4000-8000-000000000000")

const session = (id: Uuid) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.insert("session", {
        id, address: writer, role: "writer", change: dates, account: AccountId.make("main"), model: "model-a", effort: Effort.make("high"),
        workspace: "/a/folder", wanted: "run", state: "idle", dsh_session: id, brief_path: null, brief_sha256: null,
        turn: 1, tokens: 0, last_seen_at: tx.at, end_reason: null
      })))
