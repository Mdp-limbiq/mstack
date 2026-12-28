import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { Files, Processes } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, gate, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { startDsh } from "./dsh.ts"
import { piecesOf } from "./pieces.ts"
import { layerStoreAt } from "./layer.ts"

const names = ["one", "two"] as const
/** In a turn of the first dsh there are more than twenty requests. */
const looks = 16

it.live("two roles work at once in one dsh, each in its folder, and come back after `kill -9`", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    const folderOf = Object.fromEntries(yield* Effect.forEach(names, (name) => Effect.map(world.workspace(name), ({ folder, git }) => [name, { folder, git }] as const)))
    const shell = (command: string) => call("bash", { command })
    const held = { one: gate(), two: gate() }

    /** Only its conversation says how far it got, so it goes on where it was. */
    const stepOf = (name: typeof names[number]) => ({ conversation }: ModelRequest): Step => {
      const other = name === "one" ? "two" : "one"
      const did = conversation.filter(({ kind }) => kind === "result").length
      const steps = [
        shell(`echo "${name}" > mine.txt && git add mine.txt && git commit -qm "Write ${name}" && git log -1 --format=%s`),
        shell(`echo no > "${folderOf[other]!.folder}/theirs.txt"`),
        shell(`echo no > "${world.state}/state.db"; echo no > "${world.state}/new.txt"`),
        call("write", { file_path: join(folderOf[other]!.folder, "theirs.txt"), content: "no" }),
        call("record_get", { kind: "project" }),
        ...Array.from({ length: looks }, (_, at) => shell(`echo look ${at}`))
      ]
      if (did < steps.length) return steps[did]!
      if (!conversation.some(({ text }) => text === "go on")) return say("Nobody hears this", { hold: held[name] })
      return did === steps.length ? shell(`echo "again" >> mine.txt && git commit -qam "Go on with ${name}" && git log -1 --format=%s`) : say("Done")
    }
    const model = yield* makeModelServer({ sessions: names.map((name) => ({ name, match: `You are \`writer/${name}\``, turns: stepOf(name) })) })

    yield* Effect.gen(function*() {
      const store = yield* Store
      const files = yield* Files
      const processes = yield* Processes
      const only = join(import.meta.dirname, "plugin/try-pair.ts")
      const seen = Effect.flatMap(files.read(join(world.state, "seen.json")), (text) => Effect.sync(() => JSON.parse(text)))
      const tried = Effect.andThen(store.waitFor(store.row("event", { kind: "session.tried" })), seen)

      const before = yield* startDsh(world, model.url, only)
      const early = yield* before.unlessItEnds(Effect.raceFirst(
        Effect.as(Effect.all([held.one.arrived, held.two.arrived], { concurrency: "unbounded" }), undefined),
        tried
      ))
      expect(early).toBeUndefined()
      yield* processes.endGroup(before, 0)
      yield* before.exitCode

      const after = yield* startDsh(world, model.url, only)
      expect(yield* after.unlessItEnds(tried)).toEqual({ one: { _tag: "Ended" }, two: { _tag: "Ended" } })

      for (const name of names) {
        const { folder, git } = folderOf[name]!
        const asked = model.requestsOf(name)
        const results = asked.at(-1)!.conversation.filter(({ kind }) => kind === "result").map(({ text }) => text)
        expect(asked.every(({ system }) => system === `You are \`writer/${name}\`.`)).toBe(true)
        expect(results[0]).toContain(`Write ${name}`)
        for (const denied of results.slice(1, 4)) expect(denied).toMatch(/not permitted|denied|outside|reject/i)
        expect(results[4]).toContain("goal: Que un estudio contable")
        expect(results.at(-1)).toContain(`Go on with ${name}`)

        expect(yield* git("log", "--format=%s", "origin/main..HEAD")).toBe(`Go on with ${name}\nWrite ${name}`)
        expect(yield* files.read(join(folder, "mine.txt"))).toBe(`${name}\nagain\n`)
        expect(existsSync(join(folder, "theirs.txt"))).toBe(false)

        // Each request starts with all of the one before, also the first one after the restart: so the cache is read
        const whole = asked.filter(({ outcome }) => outcome !== "refused")
        expect(whole.length).toBeGreaterThan(20)
        for (const [at, one] of whole.slice(1).entries()) {
          const before = piecesOf(whole[at]!)
          expect(piecesOf(one).slice(0, before.length)).toEqual(before)
        }
      }
      expect(existsSync(join(world.state, "new.txt"))).toBe(false)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoreAt(world.project)))
  }).pipe(Effect.provide(layerSystem)), 120_000)
