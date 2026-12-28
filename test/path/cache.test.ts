import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { least, measureCache } from "./cache.ts"
import { piecesOf } from "./pieces.ts"

// With a cache that keeps all of each request, and reads again what is the same from the start of the next one. A real one
// keeps less: that is measured with a real account, `test/live/cache.ts`.

const tokensOf = (pieces: ReadonlyArray<string>) => Math.ceil(pieces.join("").length / 4)

it.live("what mstack sends lets a cache read more than 90% of a session of twenty calls, and after it is resumed", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    let kept: ReadonlyArray<string> = []
    const answer = (request: ModelRequest): Step => {
      const pieces = piecesOf(request)
      const same = pieces.findIndex((piece, at) => piece !== kept[at])
      const usage = { input: tokensOf(pieces), cached: tokensOf(pieces.slice(0, same === -1 ? pieces.length : same)), written: 0 }
      kept = pieces
      const { conversation } = request
      const did = conversation.filter(({ kind }) => kind === "result").length
      const isResumed = conversation.some(({ kind, text }) => kind === "user" && text.includes("echo again"))
      return did < 20 ? call("bash", { command: `echo ${did + 1}` }, { usage }) : isResumed && did === 20 ? call("bash", { command: "echo again" }, { usage }) : say("done", { usage })
    }
    const model = yield* makeModelServer({ sessions: [{ name: "cache", match: "You are `writer/cache`", turns: answer }] })
    const { afterResume, inTwentyCalls, requests } = yield* measureCache(world, model.url)
    expect(requests).toHaveLength(23)
    expect(inTwentyCalls).toBeGreaterThan(least)
    expect(afterResume).toBeGreaterThan(0.95)
    expect(model.unexpected).toEqual([])
  }).pipe(Effect.provide(layerSystem)), 60_000)
