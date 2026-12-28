import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { redirectFetch } from "../../src/dsh/accounts/fixtures/redirect.ts"
import { makeTokenServer } from "../../src/dsh/accounts/fixtures/token-server.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { badSignIn, gate, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { tryRenewal } from "../live/trials.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { startDsh } from "./dsh.ts"
import { writers } from "./plugin/late.ts"
import { account, redirect, signedInto } from "./signed-in.ts"
import { layerStoreAt } from "./layer.ts"
import { twoDsh } from "./two.ts"

it.live("the trial of `test/live` that needs a real sign-in works with one that is made up", () =>
  Effect.gen(function*() {
    const { home, mstackHome } = yield* makeWorld({ inside: outsideTemporary })
    const tokens = yield* makeTokenServer()
    yield* signedInto(mstackHome, tokens)
    const model = yield* makeModelServer({ sessions: [{ name: "plan", match: "You are `writer/plan`", turns: () => say("Done") }] })
    const env = { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: model.url, MSTACK_TEST_TOKENS: tokens.url }
    yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ tokens: tokens.url })), (restore) => Effect.sync(restore))
    const { isGood, lines } = yield* tryRenewal({ home, account: account.id, model: "gpt-5.6-sol", effort: "medium", env })
    expect(lines.at(-1)).toContain("is still good")
    expect(isGood).toBe(true)
    expect(tokens.renewals.every(({ given }) => given)).toBe(true)
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 90_000)

const turnOf = ({ conversation }: ModelRequest) => conversation.some(({ text }) => text === "second") ? "second" : "first"

it.live("two projects work at once with one sign-in, each in its dsh, and only one of them renews it", () =>
  Effect.gen(function*() {
    const one = yield* makeWorld({ inside: outsideTemporary })
    const other = { ...yield* makeWorld({ inside: outsideTemporary }), home: one.home, mstackHome: one.mstackHome }
    const tokens = yield* makeTokenServer()
    const providers = yield* signedInto(one.mstackHome, tokens)
    // The one of the first turn is refused in the second, as when a provider ends it before its hour
    const answers = ({ conversation, credential }: ModelRequest): Step =>
      conversation.at(-1)?.text === "second" && credential === "access-2" ? badSignIn() : say("Done")
    const model = yield* makeModelServer({ sessions: [{ name: "plan", match: "You are `writer/plan`", turns: answers }] })

    const { heard, seen, tell, waits } = yield* twoDsh([one, other], model.url, {
      providers: Effect.succeed(providers),
      env: { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: model.url, MSTACK_TEST_TOKENS: tokens.url }
    })
    /** The renewal of one of them is held until the other one needs it too. With no turn, the other one asks for it as well. */
    const whileBothNeedIt = Effect.fnUntraced(function*<E>(start: Effect.Effect<unknown, E, Files>, ended: string) {
      const before = yield* waits
      const renewing = gate()
      tokens.hold(renewing)
      yield* start
      yield* renewing.arrived
      yield* Effect.raceFirst(Effect.repeat(Effect.delay(waits, "20 millis"), { until: (now) => now > before }), heard(ended))
      yield* renewing.open
      yield* heard(ended)
    })

    yield* whileBothNeedIt(heard("opening"), "opened")
    yield* tell("first")
    yield* heard("did-first")
    expect(tokens.renewals).toEqual([{ refresh: "refresh-1", given: true }])

    yield* whileBothNeedIt(tell("second"), "did-second")
    expect(tokens.renewals).toEqual([{ refresh: "refresh-1", given: true }, { refresh: "refresh-2", given: true }])

    for (const ends of yield* seen) expect(ends).toEqual([{ _tag: "Ended" }, { _tag: "Ended" }])
    const asked = model.requestsOf("plan").map((request) => [turnOf(request), request.credential])
    expect(asked.filter(([text]) => text === "first")).toEqual([["first", "access-2"], ["first", "access-2"]])
    expect(asked.filter(([text, key]) => text === "second" && key === "access-3")).toHaveLength(2)
    expect(model.unexpected).toEqual([])
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 90_000)

it.live("four roles of one dsh are refused with the same sign-in, three of them late, and it is renewed once", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    const tokens = yield* makeTokenServer()
    const providers = yield* signedInto(world.mstackHome, tokens)
    const [first, ...late] = writers
    const gates = Object.fromEntries(writers.map((name) => [name, { refused: gate(), working: gate() }]))
    const answers = (name: string) => ({ credential }: ModelRequest): Step =>
      credential === "access-2" ? badSignIn({ hold: gates[name]!.refused }) : say("Done", { hold: gates[name]!.working })
    const model = yield* makeModelServer({ sessions: writers.map((name) => ({ name, match: `You are \`writer/${name}\``, turns: answers(name) })) })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-late.ts"), {
        providers: Effect.succeed(providers),
        env: { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: model.url, MSTACK_TEST_TOKENS: tokens.url }
      })
      const tried = store.waitFor(store.row("event", { kind: "session.tried" }))
      yield* dsh.unlessItEnds(Effect.raceFirst(tried, Effect.gen(function*() {
        for (const name of writers) yield* gates[name]!.refused.arrived
        yield* gates[first]!.refused.open
        // The first one works with the new one when the others hear that the old one was refused
        yield* gates[first]!.working.arrived
        for (const name of late) yield* gates[name]!.refused.open
        for (const name of late) yield* gates[name]!.working.arrived
        for (const name of writers) yield* gates[name]!.working.open
        yield* tried
      })))
      const ends = JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json")))
      expect(ends).toEqual(writers.map(() => ({ _tag: "Ended" })))
      expect(tokens.renewals.map(({ refresh }) => refresh)).toEqual(["refresh-1", "refresh-2"])
      for (const name of writers) expect(model.requestsOf(name).map(({ credential }) => credential)).toEqual(["access-2", "access-3"])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoreAt(world.project)))
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
