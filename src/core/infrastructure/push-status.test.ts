import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { join } from "node:path"
import { statusLines } from "../owner/index.ts"
import { Place } from "../program/place.ts"
import { Git, Platform } from "../services/platform.ts"
import { Computer, layerTeam } from "../stages/fixtures/team.ts"
import { hasSshd, startHost } from "./fixtures/ssh-host.ts"
import { tryKey } from "./git-host.ts"

const team = Layer.mock(Platform)({ system: "macos", home: "", mstackHome: "", timeZone: Effect.succeed("UTC") }).pipe(
  Layer.provideMerge(layerTeam({ realRecords: true, world: { mstackYaml: { merge: { push: "origin" } } } }))
)

it.effect.skipIf(!hasSshd)("`status` says that mstack pushes with the git of the user, until the host takes the key", () =>
  Effect.gen(function*() {
    const { mstackHome } = yield* Computer
    const project = yield* (yield* Place).project
    const said = Effect.map(statusLines(), (lines) => lines.filter(({ about }) => about === "credential").map(({ text }) => text))
    expect(yield* said).toEqual([])
    const host = yield* startHost(join(mstackHome, "..", "ssh host"))
    yield* (yield* Git).run(project.path, ["remote", "add", "origin", host.repository("shop.git").address])
    expect(yield* said).toEqual([expect.stringContaining("because it has no key of its own here")])
    const tried = yield* tryKey(project, host.fingerprint)
    if (tried._tag !== "Refused") return expect.fail(tried._tag)
    expect(yield* said).toEqual([expect.stringMatching(/^credential git-host: mstack pushes with the git of the user.*its host has not taken the key of the project/)])
    host.allow(tried.publicKey)
    expect(yield* tryKey(project)).toMatchObject({ _tag: "Passed" })
    expect(yield* said).toEqual([])
  }).pipe(Effect.provide(team)) as Effect.Effect<void>, 60_000)
