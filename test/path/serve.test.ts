import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { endProducts, productsLeft } from "../../src/core/serve/fixtures/left.ts"
import { ask, pageFiles, servePage } from "../../src/core/serve/fixtures/page.ts"
import { ChangeName, Commit, Line } from "../../src/core/schema/ids.ts"
import { Address } from "../../src/core/schema/address.ts"
import { Processes } from "../../src/core/services/platform.ts"
import { MachineStore, Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { calls, makeModelServer, say } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import type { World } from "../support/world.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"

// The product of a change in the real dsh: with its sandbox, its jobs, and the tool that a reviewer has.

/** Its programs that still run. One of the products is an `sh`, and a Mac does not say what it has in its environment. */
const leftIn = (world: World) => productsLeft(world.project).pipe(Effect.provide(layerStoresOf(world)))

/** An open change with its page, and the clone of who writes it. */
const open = Effect.fnUntraced(function*(world: World, name: string) {
  yield* world.change(name, { "page.txt": name })
  yield* world.workspace(name)
  yield* (yield* Store).transaction((tx) =>
    tx.insert("change", {
      name: ChangeName.make(name),
      item: null,
      line: Line.make("web"),
      kind: "fix",
      writer: Address.make(`writer/${name}`),
      opened_base: Commit.make(world.base),
      into: null,
      swarm: false,
      state: "open",
      touches: "unknown",
      opened_at: tx.at,
      ended_at: null
    }))
}, (work, world) => Effect.provide(work, layerStoresOf(world)))

/** The products of a project that answer now, once there are so many. */
const ready = (world: World, many: number) =>
  Effect.flatMap(Store, (store) =>
    store.waitFor(Effect.map(store.rows("serve", { state: "ready" }, { order: ["side"] }), (rows) => rows.length === many ? rows : undefined))
  ).pipe(Effect.provide(layerStoresOf(world)))

const urlOf = ({ port_base }: { readonly port_base: number | null }) => `http://127.0.0.1:${port_base}`

it.live("two reviewers of two projects use both sides at once, and nothing is left when dsh is killed", () =>
  Effect.gen(function*() {
    const processes = yield* Processes
    const options = { inside: outsideTemporary, mstackYaml: { serve: servePage }, files: pageFiles }
    const one = yield* makeWorld(options)
    // Another project of the same computer. Its product does not end when it is asked to
    const stubborn = { ...servePage, command: "trap '' TERM; while true; do node server.mjs; sleep 1; done" }
    const other = { ...yield* makeWorld({ ...options, mstackYaml: { serve: stubborn } }), home: one.home, mstackHome: one.mstackHome }
    // What dsh leaves when it is killed is no longer below it, and a test that fails has to end it too
    yield* Effect.addFinalizer(() =>
      Effect.forEach([one, other], (world) => Effect.ignore(endProducts(world.project).pipe(Effect.provide(layerStoresOf(world)))), { discard: true }))
    const model = yield* makeModelServer({
      sessions: ["dates", "prices"].map((change) => ({
        name: change,
        match: `You are \`reviewer/${change}\``,
        turns: [[calls([{ tool: "serve", args: { change, side: "base" } }, { tool: "serve", args: { change } }]), say("I used both")]]
      }))
    })
    yield* open(one, "dates")
    yield* open(other, "prices")
    const env = { PLANTED_KEY: "a key of the owner" }
    const only = join(import.meta.dirname, "plugin/try-serve.ts")
    const first = yield* startDsh(one, model.url, only, { env })
    const second = yield* startDsh(other, model.url, only, { env })
    const both = <A, E, R>(work: Effect.Effect<A, E, R>) => first.unlessItEnds(second.unlessItEnds(work))

    const mine = yield* both(ready(one, 2))
    const theirs = yield* both(ready(other, 2))
    const pages = yield* Effect.promise(() => Promise.all([...mine, ...theirs].map((row) => ask(urlOf(row), "/page"))))
    expect([...mine, ...theirs].map(({ side }, at) => [side, pages[at]])).toEqual([["base", "the base"], ["branch", "dates"], ["base", "the base"], ["branch", "prices"]])
    expect(new Set([...mine, ...theirs].map(({ port_base }) => port_base)).size).toBe(4)
    const slots = Effect.flatMap(MachineStore, (machine) => machine.rows("slot")).pipe(Effect.provide(layerStoresOf(one)))
    expect(yield* slots).toHaveLength(4)

    for (const row of mine) {
      const its = JSON.parse(yield* Effect.promise(() => ask(urlOf(row), "/env"))) as Record<string, string>
      expect(its).toMatchObject({ MSTACK_CHANGE: "dates", MSTACK_PORT_BASE: String(row.port_base) })
      expect(JSON.stringify(its)).not.toContain("a key of the owner")
      expect(Object.keys(its).filter((name) => /KEY|DSH|ACCOUNT|TOKEN/.test(name))).toEqual([])
      const outside = join(one.project, "outside.txt")
      expect(yield* Effect.promise(() => ask(urlOf(row), `/write?to=${encodeURIComponent(outside)}`))).toBe("EPERM")
      expect(existsSync(outside)).toBe(false)
    }

    // What each reviewer was told by its tool
    yield* both(Effect.repeat(Effect.delay(Effect.sync(() => ["dates", "prices"].every((name) => model.requestsOf(name).length === 2)), "20 millis"), { until: (it) => it }))
    const told = model.requestsOf("dates").at(-1)!.conversation.filter(({ kind }) => kind === "result").map(({ text }) => text)
    expect(told).toHaveLength(2)
    for (const row of mine) expect(told.some((text) => text.includes(urlOf(row)) && text.includes(row.commit!))).toBe(true)

    // The owner in a shell, about the clone of the change
    const mstack = (...args: ReadonlyArray<string>) =>
      processes.run(process.execPath, [join(import.meta.dirname, "../../src/main.ts"), "serve", ...args], {
        cwd: other.project,
        cleanEnv: true,
        env: { ...other.env, HOME: other.home, MSTACK_CALLER: "owner:terminal" }
      })
    const refused = yield* mstack("prices", "--side", "base")
    expect(refused).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("side-not-yours") })
    // Of another fiber, `seen`, that does not run here
    yield* Effect.flatMap(Store, (store) =>
      store.transaction((tx) => tx.put("service", { name: "dsh", port: null, pid: second.pid, pid_started_at: second.startedAt, seen_at: tx.at }))
    ).pipe(Effect.provide(layerStoresOf(other)))
    const started = yield* both(mstack("prices", "--json"))
    expect(started).toMatchObject({ exitCode: 0, stderr: "" })
    const { url } = JSON.parse(started.stdout) as { readonly url: string }
    expect(yield* Effect.promise(() => ask(url, "/page"))).toBe("the base")
    expect(yield* both(mstack("prices", "--stop"))).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("The product of prices (change) is not running") })
    expect(yield* Effect.promise(() => ask(url, "/page").catch(() => "nobody is there"))).toBe("nobody is there")

    yield* processes.endGroup(first, 0)
    // They outlived it, and the ones of the other project go on
    expect(yield* leftIn(one)).not.toEqual([])
    const again = yield* startDsh(one, model.url, join(import.meta.dirname, "../../src/dsh/supervisor/fibers/serve.ts"))
    const stopped = Effect.flatMap(Store, (store) =>
      store.waitFor(Effect.map(store.rows("serve", { state: "stopped" }), (rows) => rows.length === 2 ? rows : undefined))).pipe(Effect.provide(layerStoresOf(one)))
    expect(yield* again.unlessItEnds(stopped)).toMatchObject([{ end_reason: "dsh ended", pid: null }, { end_reason: "dsh ended", pid: null }])
    expect(yield* leftIn(one)).toEqual([])
    // Their places are free for the next one that asks, of any project
    expect(yield* second.unlessItEnds(mstack("prices", "--json"))).toMatchObject({ exitCode: 0, stderr: "" })
    expect(yield* slots).toHaveLength(3)
    expect(yield* second.unlessItEnds(mstack("prices", "--stop"))).toMatchObject({ exitCode: 0 })
    expect((yield* slots).map(({ port_base }) => port_base).toSorted()).toEqual(theirs.map(({ port_base }) => port_base!).toSorted())
    expect(yield* Effect.promise(() => ask(urlOf(theirs[1]!), "/page"))).toBe("prices")

    // Asked to end, dsh takes with it what it runs
    // With the time that `supervise` gives it
    expect((yield* leftIn(other)).some(({ command }) => command.includes("trap '' TERM"))).toBe(true)
    yield* processes.endGroup(second, "10 seconds")
    expect(yield* Effect.provide(Effect.flatMap(Store, (store) => store.rows("serve", { state: { not: "stopped" } })), layerStoresOf(other))).toEqual([])
    expect(yield* leftIn(other)).toEqual([])
    expect(yield* slots).toEqual([])
    expect(model.unexpected).toEqual([])
  }).pipe(Effect.provide(layerSystem)), 360_000)
