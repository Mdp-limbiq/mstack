import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { identityOf } from "../../src/core/accounts/index.ts"
import { printYaml } from "../../src/core/schema/codec.ts"
import { Files } from "../../src/core/services/platform.ts"
import { makeCodex, signedInAs } from "../../src/dsh/accounts/fixtures/codex.ts"
import { redirectFetch } from "../../src/dsh/accounts/fixtures/redirect.ts"
import { makeTokenServer } from "../../src/dsh/accounts/fixtures/token-server.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { tryPercent } from "../live/percent-trial.ts"
import { call, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { account, redirect, signedInto } from "./signed-in.ts"

const mail = "abcd@example.com"
const saying = (used: number) => signedInAs(mail, { secondary: { used, resets: "2099-12-27T10:00:00.000Z" } })

it.live("the trial of `test/live` that asks whether the percentage moves works with a program and a plan that are made up", () =>
  Effect.gen(function*() {
    const { home, mstackHome } = yield* makeWorld({ inside: outsideTemporary })
    const codex = yield* makeCodex(saying(12))
    const tokens = yield* makeTokenServer()
    yield* signedInto(mstackHome, tokens)
    yield* (yield* Files).write(join(mstackHome, "accounts.yaml"), printYaml({
      format: "2.0",
      accounts: [{ ...account, ...identityOf(mail), quota_from: codex.folder }],
      pools: { main: { account: account.id, projects: "all" } }
    }))
    const answer = ({ conversation }: ModelRequest): Step => {
      const did = conversation.filter(({ kind }) => kind === "result").length
      if (did < 20) return call("bash", { command: `echo ${did + 1}` })
      if (did === 20 && conversation.some(({ kind, text }) => kind === "user" && text.includes("echo again"))) return call("bash", { command: "echo again" })
      writeFileSync(join(codex.folder, "says.json"), JSON.stringify(saying(13)))
      return say("done")
    }
    const model = yield* makeModelServer({ sessions: [{ name: "cache", match: "You are `writer/cache`", turns: answer }] })
    yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ tokens: tokens.url })), (restore) => Effect.sync(restore))
    const env = { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: model.url, MSTACK_TEST_TOKENS: tokens.url }
    const { isGood, lines } = yield* tryPercent({ home, account: account.id, model: "gpt-5.6-sol", effort: "medium", env })
    expect(lines.at(-1)).toBe("it moves: week")
    expect(isGood).toBe(true)
    expect(lines.join("\n")).not.toContain("@")
    expect((yield* codex.asked).flatMap(({ method }) => method ?? []).filter((method) => /turn|thread/.test(method))).toEqual([])
    expect(model.unexpected).toEqual([])
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 90_000)
