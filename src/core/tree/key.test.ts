import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import merge from "../../programs/merge.ts"
import { gitOfUser, hasSshd, startHost } from "../infrastructure/fixtures/ssh-host.ts"
import { makeKey, tryKey } from "../infrastructure/git-host.ts"
import { Place } from "../program/place.ts"
import { headNow } from "../releases/head.ts"
import { Git } from "../services/platform.ts"
import { Tree } from "../services/tree.ts"
import { callProgram, supervisor } from "./fixtures/call.ts"
import { layerShop, recordsOf, Shop, submitted } from "./fixtures/shop.ts"
import type { ShopOptions } from "./fixtures/shop.ts"

// The queue signs in at the host with the key of the project, and never with the git of the user: against a real `sshd` of
// this user on 127.0.0.1.

/** A project whose remote is that host, that took its key. */
const scene = Effect.gen(function*() {
  const shop = yield* Shop
  const { used } = yield* gitOfUser(shop)
  const host = yield* startHost(join(shop.root, "ssh host"))
  const remote = host.repository("shop.git")
  yield* shop.git("remote", "add", "origin", remote.address)
  mkdirSync(join(shop.home, ".ssh"), { mode: 0o700 })
  writeFileSync(join(shop.home, ".ssh", "known_hosts"), `${host.knownAs}\n`)
  const project = yield* (yield* Place).project
  const publicKey = yield* makeKey(project)
  host.allow(publicKey)
  expect(yield* tryKey(project)).toMatchObject({ _tag: "Passed" })
  return { host, remote, shop, used, fingerprint: host.fingerprintOf(publicKey), main: Effect.flatMap(Git, (git) => git.resolve(remote.path, "refs/heads/main")) }
})

const test = (name: string, options: ShopOptions, body: Effect.Effect<unknown, unknown, any>) =>
  it.live.skipIf(!hasSshd)(name, () => body.pipe(Effect.scoped, Effect.provide(layerShop(options)), Effect.asVoid) as Effect.Effect<void, unknown>, 120_000)

describe("the queue, with the key of the project", () => {
  test("pushes the base that it moved", { mstackYaml: { merge: { push: "origin" } }, recordFiles: recordsOf("dates") }, Effect.gen(function*() {
    const { fingerprint, host, main, shop, used } = yield* scene
    yield* submitted("dates", { "dates.txt": "one\n" }, { approved: "2026-12-21T10:00:00.000Z" })
    const before = host.log().length
    expect(yield* callProgram(merge, supervisor, { run: true })).toMatchObject({ code: 0, answers: [{ change: "dates", result: "merged" }] })
    const base = yield* (yield* Tree).base
    expect(base).not.toBe(shop.base)
    expect(yield* main).toBe(base)
    expect(host.log().slice(before)).toContain(fingerprint)
    expect(used()).toBe("")
  }))

  test("asks the remote where the base is", { mstackYaml: { merge: { push: "origin" } }, recordFiles: recordsOf("dates") }, Effect.gen(function*() {
    const { fingerprint, host, remote, shop, used } = yield* scene
    // Another person took a commit there
    const commit = yield* shop.change("theirs", { "theirs.txt": "one\n" })
    yield* shop.git("push", "--quiet", remote.path, `${commit}:refs/heads/main`)
    const before = host.log().length
    expect(yield* headNow).toBe(commit)
    expect(yield* (yield* Tree).base).toBe(shop.base)
    expect(host.log().slice(before)).toContain(fingerprint)
    expect(used()).toBe("")
  }))
})
