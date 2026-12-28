import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { Files } from "../../src/core/services/platform.ts"
import type { FileFailed } from "../../src/core/services/platform.ts"
import { recordAt } from "../../src/dsh/accounts/fixtures/document.ts"
import { redirectFetch } from "../../src/dsh/accounts/fixtures/redirect.ts"
import { makeTokenServer } from "../../src/dsh/accounts/fixtures/token-server.ts"
import type { TokenServer } from "../../src/dsh/accounts/fixtures/token-server.ts"
import { keptIn } from "../../src/dsh/accounts/kept.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { tryNight } from "../live/trials.ts"
import { makeModelServer, say } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { startDsh } from "./dsh.ts"
import { account, redirect, signedInto } from "./signed-in.ts"

// A sign-in while nobody works, in the real dsh and with the real library, against a made-up provider.

const isTold = (mstackHome: string) =>
  Effect.map(recordAt(mstackHome, account.id), (record) => {
    const kept = keptIn(record)
    return kept._tag === "Ended" && kept.isTold
  })
const until = <E, R>(is: Effect.Effect<boolean, E, R>) => Effect.asVoid(Effect.repeat(Effect.delay(is, "20 millis"), { until: (now) => now }))

/** The trial of `test/live` that needs a real night, with one that lasts what `rest` does. */
const night = Effect.fnUntraced(function*(rest: (mstackHome: string, tokens: TokenServer) => Effect.Effect<void, FileFailed, Files>) {
  const { home, mstackHome } = yield* makeWorld({ inside: outsideTemporary })
  // What it gives has to be renewed at once, so each look renews it
  const tokens = yield* makeTokenServer({ lasts: 1 })
  yield* signedInto(mstackHome, tokens)
  const model = yield* makeModelServer({ sessions: [{ name: "plan", match: "You are `writer/plan`", turns: () => say("Done") }] })
  const env = { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: model.url, MSTACK_TEST_TOKENS: tokens.url, MSTACK_TRY_EVERY: "200" }
  yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ tokens: tokens.url })), (restore) => Effect.sync(restore))
  const context = yield* Effect.context<Files>()
  const result = yield* tryNight(
    { home, account: account.id, model: "gpt-5.6-sol", effort: "medium", hours: 3, env },
    rest(mstackHome, tokens).pipe(Effect.orDie, Effect.provideContext(context))
  )
  return { ...result, model, tokens }
})

it.live("the trial of the night works with a sign-in that is made up: two projects rest, it is renewed, and they go on", () =>
  Effect.gen(function*() {
    const { isGood, lines, model, tokens } = yield* night((_, { renewals }) =>
      Effect.suspend(() => {
        const before = renewals.length
        return until(Effect.sync(() => renewals.length >= before + 6))
      }))
    expect(lines.at(-1)).toBe("the sign-in is still good after the night")
    expect(isGood).toBe(true)
    // With two at once the provider would have ended it
    expect(tokens.renewals.every(({ given }) => given)).toBe(true)
    expect(new Set(model.requestsOf("plan").map(({ credential }) => credential)).size).toBeGreaterThan(1)
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 90_000)

it.live("and when the provider ends it in that night, the trial says so, with what the owner was told", () =>
  Effect.gen(function*() {
    const { isGood, lines } = yield* night((mstackHome, tokens) => Effect.andThen(Effect.sync(tokens.end), until(isTold(mstackHome))))
    expect(isGood).toBe(false)
    expect(lines.at(-1)).toBe("the sign-in is over after the night")
    expect(lines.filter((line) => line.startsWith("the owner was told:"))).toHaveLength(1)
    expect(lines.join("\n")).toContain("mstack account add chatgpt-plan")
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 90_000)

it.live("one that ended with nobody working is told by the supervisor of one of the two projects, in one line", () =>
  Effect.gen(function*() {
    const one = yield* makeWorld({ inside: outsideTemporary })
    const other = { ...yield* makeWorld({ inside: outsideTemporary }), home: one.home, mstackHome: one.mstackHome }
    const tokens = yield* makeTokenServer()
    const providers = yield* signedInto(one.mstackHome, tokens)
    tokens.end()
    const both = yield* Effect.forEach([one, other], (world) =>
      startDsh(world, "", join(import.meta.dirname, "../../src/dsh/supervisor/fibers/sign-ins.ts"), {
        providers: Effect.succeed(providers),
        env: { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_TOKENS: tokens.url }
      }))
    yield* both[1]!.unlessItEnds(both[0]!.unlessItEnds(until(isTold(one.mstackHome))))
    const notices = (yield* Effect.forEach([one, other], ({ git }) => git("log", "--format=%s", "mstack/records", "--", "notices"))).filter((text) => text !== "")
    expect(notices).toEqual(["Tell the owner that the sign-in of plan-1 is over"])
    expect(tokens.renewals).toEqual([{ refresh: "refresh-1", given: false }])
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 90_000)
