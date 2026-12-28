import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { printYaml } from "../../src/core/schema/codec.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, gate, makeModelServer, say } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { isGeneralCto } from "./case.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"

it.live("a runbook with an hour wakes who it is of, and is one task however many times it is set", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    const model = yield* makeModelServer({ sessions: [{ name: "general-cto", match: isGeneralCto, turns: () => say("It is done.") }] })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-schedules.ts"))
      yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
      expect(JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json")))).toEqual({
        titles: ["invoices"],
        "the same task": true,
        came: expect.objectContaining({ value: { runbook: "invoices", due_at: expect.stringMatching(/:00\.000Z$/) } }),
        left: []
      })
      // Its hour is known before the model is asked
      const asked = yield* dsh.unlessItEnds(store.waitFor(Effect.sync(() => model.requestsOf("general-cto")[0])))
      expect(asked.conversation.some(({ text }) => text.includes("It is the hour of the runbook `invoices`"))).toBe(true)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("an hour that comes in a pause waits for its end, and a runbook of nobody holds no other one", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    const model = yield* makeModelServer({ sessions: [{ name: "general-cto", match: isGeneralCto, turns: () => say("It is done.") }] })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-late-hours.ts"))
      yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
      expect(JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json")))).toEqual({
        fault: expect.stringContaining("nobody: "),
        titles: ["invoices"],
        delivered: false,
        turnsInPause: [0],
        came: expect.objectContaining({ value: { runbook: "invoices", due_at: expect.stringMatching(/:00\.000Z$/) } })
      })
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 300_000)

it.live("the days of the credentials are tasks of dsh, and one that comes writes its events and begins no turn", () =>
  Effect.gen(function*() {
    const credential = (name: string, due: string) => ({
      name, what: "runtime-secret", environment: "production", created_by: "owner", lives_in: "The store of the provider", used_by: ["api"],
      can: "Read every invoice", rotation: { due, how: "runbooks/rotate.md" }, revoke: { by: "owner", how: "The page of the store" }, logged_in: "The log of the store"
    })
    const credentials = [credential("OLD_KEY", "2026-01-20"), credential("MAIL_KEY", "2098-03-01"), credential("SMS_KEY", "2098-03-01"), credential("DATABASE_URL", "2099-01-01")]
    const world = yield* makeWorld({
      inside: outsideTemporary,
      records: { "infrastructure/credentials.yaml": printYaml({ format: "2.0", rev: 1, credentials, tools: [], test_keys: null }) }
    })
    const model = yield* makeModelServer({ sessions: [] })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-days.ts"))
      yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
      const days = [["at", "2098-03-01", "2098-03-01T00:00:00.000Z"], ["at", "2099-01-01", "2099-01-01T00:00:00.000Z"], ["cron", "invoices", null]]
      expect(JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json")))).toEqual({
        withNobody: [],
        days,
        "the same after another pass": true,
        before: 0,
        events: [["credential.due", "OLD_KEY"]],
        left: days
      })
      expect((yield* store.rows("session")).map(({ turn }) => turn)).toEqual([0])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 180_000)

it.live("a turn of dsh begins with its run written, the folder of now and what is now, also behind another turn", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    yield* world.commit({ "marker.txt": "old\n" })
    const [first, other, second] = [gate(), gate(), gate()]
    const answers = [say("I leave it.", { hold: first }), say("It goes well.", { hold: other }), call("bash", { command: "cat marker.txt" }, { hold: second })]
    let asked = 0
    const model = yield* makeModelServer({ sessions: [{ name: "general-cto", match: isGeneralCto, turns: () => answers[asked++] ?? say("It is done.") }] })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const runs = Effect.map(store.rows("runbook_run", {}, { order: ["due_at"] }), (rows) => rows.map(({ session, state }) => [state, session !== null]))
      const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-hours.ts"))
      yield* dsh.unlessItEnds(first.arrived)
      expect(yield* runs).toEqual([["running", true]])
      yield* world.commit({ "marker.txt": "new\n" })
      yield* first.open
      yield* dsh.unlessItEnds(other.arrived)
      // Its next hour came behind this turn, that may still report the one before
      yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
      expect(yield* runs).toEqual([["running", true]])
      yield* other.open
      yield* dsh.unlessItEnds(second.arrived)
      expect(yield* runs).toEqual([["stopped", true], ["running", true]])
      yield* second.open
      yield* dsh.unlessItEnds(store.waitFor(Effect.sync(() => model.requestsOf("general-cto")[3])))
      const { conversation } = model.requestsOf("general-cto")[3]!
      expect(conversation.find(({ kind }) => kind === "result")?.text).toContain("new")
      expect(conversation.some(({ kind, text }) => kind === "user" && text.includes("No unread messages."))).toBe(true)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 300_000)
