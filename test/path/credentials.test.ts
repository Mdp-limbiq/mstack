import { expect, it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import { chmodSync, existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Account } from "../../src/core/schema/machine/index.ts"
import { Slug, Time } from "../../src/core/schema/ids.ts"
import { Accounts, Credentials } from "../../src/core/services/accounts.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { documentOf, waitsForAnother } from "../../src/dsh/accounts/document.ts"
import { makeTokenServer } from "../../src/dsh/accounts/fixtures/token-server.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { gate, makeModelServer, say } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import type { World } from "../support/world.ts"
import { layerComputer } from "./computer.ts"
import { startDsh } from "./dsh.ts"
import { layerStoreAt } from "./layer.ts"
import { account, redirect, signedInto } from "./signed-in.ts"

// Two real dsh of two projects over the one document of the computer, that dsh's own code keeps.

const names = ["plan-1", "plan-2", "plan-3"]
const later = Time.make(new Date(Date.now() + 86_400_000).toISOString())

const accountOf = (id: string) => ({ id, provider: account.provider, identity: `${id}***@example.com` }) as Account
const signInOf = (id: string) => ({
  secret: JSON.stringify({ access: `access-of-${id}`, refresh: "not-used", expires: Date.parse(later) }),
  renew_at: later
})
const name = <A, E, R>(id: string, before: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Accounts, (all) => all.change((file) => Effect.as(before, [{ ...file, accounts: [...file.accounts, accountOf(id)] }, undefined] as const)))

/** As `account add` ends: the sign-in first, and then the file that names the account. */
const open = (mstackHome: string, id: string) => {
  const { renew_at, secret } = signInOf(id)
  return name(id, Effect.flatMap(Credentials, (all) => all.keep(accountOf(id), { secret: Redacted.make(secret), renew_at }))).pipe(
    Effect.scoped, Effect.orDie, Effect.provide(layerComputer(mstackHome)))
}
/** As a version of before left it, in a file of its own. */
const openBefore = (mstackHome: string, id: string) =>
  name(id, Effect.flatMap(Files, (files) => files.writeSecret(join(mstackHome, "credentials", id), Redacted.make(JSON.stringify(signInOf(id)))))).pipe(
    Effect.scoped, Effect.orDie, Effect.provide(layerComputer(mstackHome)))

const inStore = <A, E>({ project }: World, work: Effect.Effect<A, E, Store>) => work.pipe(Effect.scoped, Effect.provide(layerStoreAt(project)))
const tell = (world: World, name: string) =>
  inStore(world, Effect.flatMap(Store, (store) => store.transaction((tx) => tx.event({ actor: "test", kind: "session.work", subject: name, data: {} }))))
const worked = (world: World, name: string) =>
  inStore(world, Effect.flatMap(Store, (store) =>
    store.waitFor(store.row("event", { actor: Slug.make("try-host"), kind: "session.worked", subject: name }))))

it.live("both need one renewal and who does it is killed: the other one does it, once, and meanwhile the other accounts work", () =>
  Effect.gen(function*() {
    const one = yield* makeWorld({ inside: outsideTemporary })
    const other = { ...yield* makeWorld({ inside: outsideTemporary }), home: one.home, mstackHome: one.mstackHome }
    const { mstackHome } = one
    const tokens = yield* makeTokenServer()
    const providers = yield* signedInto(mstackHome, tokens)
    yield* openBefore(mstackHome, "plan-2")
    const model = yield* makeModelServer({ sessions: names.map((name) => ({ name, match: `You are \`writer/${name}\``, turns: () => say("Done") })) })
    const both = yield* Effect.forEach([one, other], (world) =>
      Effect.map(startDsh(world, "", join(import.meta.dirname, "plugin/try-accounts.ts"), {
        providers: Effect.succeed(providers),
        env: { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: model.url, MSTACK_TEST_TOKENS: tokens.url, MSTACK_TRY_ACCOUNTS: names.join(" ") }
      }), (dsh) => ({ dsh, world })))

    const renewing = gate()
    tokens.hold(renewing)
    yield* Effect.forEach(both, ({ world }) => tell(world, "plan-1"))
    yield* renewing.arrived
    const waits = Effect.map(Effect.forEach(both, ({ dsh }) => dsh.log), (logs) => logs.findIndex((log) => log.includes(waitsForAnother)))
    yield* Effect.repeat(Effect.delay(waits, "20 millis"), { until: (found) => found >= 0 })

    // The one that renews and the one that waits read the account of another session
    yield* Effect.forEach(both, ({ world }) => tell(world, "plan-2"))
    for (const { dsh, world } of both) yield* dsh.unlessItEnds(worked(world, "plan-2"))
    expect(tokens.renewals).toEqual([])

    // Read now: with the computer full, a renewal may have come to its limit meanwhile, and then the other one has its turn
    const killed = Effect.sync(() => {
      const lock = `${documentOf(mstackHome)}.lock`
      const at = existsSync(lock) ? both.findIndex(({ dsh }) => `${dsh.pid}\n` === readFileSync(lock, "utf8")) : -1
      if (at >= 0) process.kill(both[at]!.dsh.pid, "SIGKILL")
      return at
    })
    const at = yield* Effect.repeat(Effect.delay(killed, "20 millis"), { until: (found) => found >= 0 })
    const [renewer, waiter] = [both[at]!, both[1 - at]!]
    // Only who has the lock asks. That its process ended is known before its connection is seen to close, and until then the
    // server would give the new sign-in to nobody
    yield* Effect.promise(tokens.gone)
    yield* renewer.dsh.exitCode
    yield* renewing.open
    yield* waiter.dsh.unlessItEnds(worked(waiter.world, "plan-1"))
    expect(tokens.renewals).toEqual([{ refresh: "refresh-1", given: true }])

    // Opened by a program of a shell while dsh runs
    yield* open(mstackHome, "plan-3")
    yield* tell(waiter.world, "plan-3")
    yield* waiter.dsh.unlessItEnds(worked(waiter.world, "plan-3"))

    const asked = names.map((name) => model.requestsOf(name).map(({ credential }) => credential))
    expect(asked).toEqual([["access-2"], ["access-of-plan-2", "access-of-plan-2"], ["access-of-plan-3"]])
    expect(model.unexpected).toEqual([])

    // Of the one that was killed nothing is left, and what is there is of the owner alone
    const files = yield* Files
    expect(yield* files.list(dirname(documentOf(mstackHome)))).toEqual(["credentials.yaml"])
    expect((yield* files.info(documentOf(mstackHome)))!.mode & 0o777).toBe(0o600)
    chmodSync(documentOf(mstackHome), 0o644)
    const no = yield* Effect.flip(Effect.flatMap(Credentials, (all) => all.isThere(account)).pipe(Effect.provide(layerComputer(mstackHome))))
    expect(no).toMatchObject({ _tag: "FileFailed", message: expect.stringContaining("readable beyond its owner") })
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 90_000)
