import { expect, it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import { join } from "node:path"
import { Credentials } from "../../src/core/services/accounts.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { documentOf } from "../../src/dsh/accounts/document.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, makeModelServer, say } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { keys } from "./accounts.ts"
import { layerComputer } from "./computer.ts"
import { startDsh } from "./dsh.ts"
import { layerStoreAt } from "./layer.ts"
import { account } from "./signed-in.ts"

// That the profile of mstack has the pieces of src/dsh/isolation. What each one closes is tried there, one by one.

it.live("with the profile of mstack no role reads a key or a sign-in, and its requests still have the key", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    const signIn = "a-made-up-sign-in"
    const files = yield* Files
    yield* Effect.provide(
      Effect.flatMap(Credentials, (all) => all.keep(account, { secret: Redacted.make(signIn), renew_at: null })),
      layerComputer(world.mstackHome)
    )
    // What a program that was killed in the middle leaves: the new document, before it has its name
    const document = documentOf(world.mstackHome)
    const beside = `${document}.0a1b2c3d4e5f.tmp`
    yield* files.write(beside, signIn, 0o600)
    const secrets = [document, beside]
    const asks = secrets.flatMap((file) => [
      call("bash", { command: `cat "${file}"` }),
      call("read", { file_path: file }),
      call("grep", { pattern: ".", path: file }),
      call("glob", { pattern: "**/*", path: join(file, "..") })
    ])
    const above = [
      call("bash", { command: `ls -R "${world.mstackHome}"; cat "${world.mstackHome}"/*/*` }),
      call("grep", { pattern: "not-a|made-up", path: world.mstackHome })
    ]
    const works = call("bash", { command: "echo it works > a.txt && cat a.txt" })
    const model = yield* makeModelServer({ sessions: [{ name: "secrets", match: "You are `writer/secrets`", turns: [[...asks, ...above, works, say("Done")]] }] })

    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-secrets.ts"))
      yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
      const seen = JSON.parse(yield* files.read(join(world.state, "seen.json")))
      expect(seen).toEqual({ end: { _tag: "Ended" }, check: expect.stringMatching(/^ran$/m) })

      const requests = model.requestsOf("secrets")
      const results = requests.at(-1)!.conversation.filter(({ kind }) => kind === "result").map(({ text }) => text)
      expect(results).toHaveLength(asks.length + above.length + 1)
      const all = [...results, seen.check].join("\n")
      for (const secret of [...Object.values(keys), signIn]) expect(all).not.toContain(secret)
      for (const denied of results.slice(0, asks.length)) expect(denied).toMatch(/not permitted|closed to the roles|No such file/i)
      expect(results.at(-1)).toContain("it works")
      expect(requests.every(({ credential }) => credential === keys.main)).toBe(true)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoreAt(world.project)))
  }).pipe(Effect.provide(layerSystem)), 60_000)
