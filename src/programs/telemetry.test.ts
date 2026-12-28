import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { cpSync } from "node:fs"
import { join } from "node:path"
import { setClock } from "../../test/support/clock.ts"
import { makeWorld } from "../../test/support/world.ts"
import type { World } from "../../test/support/world.ts"
import { layerPast } from "../core/figures/fixtures/past.ts"
import { dutyId } from "../core/schema/duties.ts"
import { sha256 } from "../core/schema/hash.ts"
import { digestLines } from "../core/schema/telemetry.ts"
import { Address } from "../core/schema/address.ts"
import { ChangeName, Uuid } from "../core/schema/ids.ts"
import { Files, Processes } from "../core/services/platform.ts"
import { put } from "../core/telemetry/fixtures/rows.ts"
import { readLists } from "../core/telemetry/lists.ts"
import { layerSystem } from "../platform/layer.ts"
import report from "./account/report.ts"
import events from "./events.ts"
import { act, desk, refusal } from "./owner-side/fixtures/desk.ts"
import { session } from "./owner-side/fixtures/waits.ts"
import telemetry from "./telemetry.ts"

const at = (hour: string, day = "22") => `2026-12-${day}T${hour}:00.000Z`
const since = "2026-12-20"
const layer = Layer.provideMerge(layerPast(), desk())
const ids = { writer: Uuid.make(randomUUID()), reviewer: Uuid.make(randomUUID()), tax: Uuid.make(randomUUID()), unknown: Uuid.make(randomUUID()) }

/** Two days of a project, with one change of each end, turns of three models, waits and reviews. */
const twoDays = Effect.gen(function*() {
  yield* setClock()
  const [known] = (yield* readLists).models
  const change = (name: string, more: object) => ({ name, kind: "fix", writer: `writer/${name}`, state: "merged", opened_at: at("10:00"), ended_at: at("14:00"), ...more })
  yield* put(
    "change",
    change("dates", {}),
    change("tax", { kind: "feature", ended_at: at("09:00", "23") }),
    change("wrong", { state: "abandoned" }),
    change("untold", { state: "open", ended_at: null })
  )
  yield* session("writer/dates", "main", { id: ids.writer, change: ChangeName.make("dates"), state: "ended" })
  yield* session("reviewer/dates", "main", { id: ids.reviewer, change: ChangeName.make("dates"), state: "ended" })
  yield* session("writer/tax", "main", { id: ids.tax, change: ChangeName.make("tax"), state: "ended" })
  // Nothing says which prompt this one had
  yield* session("writer/untold", "main", { id: ids.unknown, change: ChangeName.make("untold"), state: "ended" })
  const started = (address: string, id: Uuid, prompt = address.split("/")[0]!) => ({
    kind: "session.started",
    subject: address,
    data: { session: id, address, role: address.split("/")[0], model: "x", effort: "high", account: "main", prompt_hash: sha256(prompt) }
  })
  const waited = (address: string, waits_for: string, seconds: number, hour: string) => {
    const duty = dutyId({ kind: "write", subject: "dates", address: Address.make(address) })
    return { kind: "duty.waited", subject: duty, at: hour, data: { duty, role: address.split("/")[0], waits_for, seconds } }
  }
  yield* put("event", ...[
    { ...started("writer/dates", ids.writer), at: at("10:00") },
    { ...started("reviewer/dates", ids.reviewer), at: at("10:00") },
    { ...started("writer/tax", ids.tax), at: at("10:00") },
    waited("writer/dates", "account", 3600, at("12:00")),
    waited("writer/dates", "account", 90, at("13:00")),
    waited("reviewer/dates", "check", 30, at("08:00", "23")),
    // It ends the change with another prompt, that had no first review
    { ...started("writer/dates", ids.writer, "another"), at: at("13:30") }
  ].map((one, index) => ({ ...one, seq: index + 1 })))
  const review = (subject: string, round: number, state: string, hour: string) =>
    ({ id: randomUUID(), subject, submission: round, architecture_rev: null, mode: null, point: null, round, state, session: ids.reviewer, at: hour })
  yield* put("review", review("dates", 1, "failed", at("11:00")), review("dates", 2, "passed", at("12:00")), review("tax", 1, "passed", at("08:00", "23")), review("untold", 1, "passed", at("09:00", "23")))
  const turn = (id: Uuid, turn: number, role: string, model: string, tokens: number, hour: string) =>
    ({ session: id, turn, role, model, change: "dates", tokens_in: tokens, tokens_cached: tokens * 2, tokens_written: tokens * 3, tokens_out: tokens + 1, searches: tokens % 7, at: hour })
  yield* put(
    "usage",
    turn(ids.writer, 1, "writer", known!, 100, at("10:30")),
    turn(ids.writer, 2, "writer", known!, 7, at("08:00", "23")),
    turn(ids.writer, 3, "writer", "model-a", 20, at("12:30")),
    turn(ids.reviewer, 1, "reviewer", "model-b", 40, at("11:00")),
    { ...turn(ids.reviewer, 1, "reviewer", "model-b", 50, at("11:10")), purpose: "scout" }
  )
})

type Row = Readonly<Record<string, any>>
/** By what they have in `by`, the sum of each figure. */
const added = (rows: ReadonlyArray<Row>, by: string, ...figures: ReadonlyArray<string>) =>
  Object.fromEntries([...Map.groupBy(rows, (one) => one[by] as string)].map(([name, its]) =>
    [name, figures.map((figure) => its.reduce((sum, one) => sum + (one[figure] as number), 0))]))

describe("telemetry digest", () => {
  it.effect("says of the changes, the waits and the prompts of each day the same as `events --stats`", () =>
    Effect.gen(function*() {
      yield* twoDays
      const lines = yield* act(telemetry, "digest", { since })
      const days = yield* act(events, "only", { stats: true })
      expect(days.map(({ day }) => day)).toEqual(["2026-12-22", "2026-12-23"])
      // Of one first review nobody knows which prompt it had
      expect(days.flatMap(({ figures }) => figures.prompts).filter((one: Row) => one["prompt_sha256"] === null)).toMatchObject([{ role: "writer", first_reviews: 1 }])
      for (const { day, figures } of days) {
        const of = (kind: string) => lines.filter((one) => one["day"] === day && one["kind"] === kind)
        const ended = added(of("changes"), "outcome", "count")
        expect([ended["merged"] ?? [0], ended["abandoned"] ?? [0]]).toEqual([[figures.changes.merged], [figures.changes.abandoned]])
        expect(of("waits").map(({ count, minutes, role, waits_for }) => ({ role, waits_for, count, minutes }))).toEqual(figures.waits)
        expect(of("waits").length).toBeGreaterThan(0)
        const prompts = figures.prompts.filter((one: Row) => one["first_reviews"] > 0)
        expect(added(of("prompts"), "prompt_sha256", "first_reviews", "first_reviews_passed"))
          .toEqual(added(prompts, "prompt_sha256", "first_reviews", "first_reviews_passed"))
        expect(prompts.length).toBeGreaterThan(0)
      }
    }).pipe(Effect.provide(layer)))

  it.effect("says of the tokens the same as `account report`, by role and by model", () =>
    Effect.gen(function*() {
      yield* twoDays
      const tokens = ["tokens_in", "tokens_cached", "tokens_written", "tokens_out", "searches"]
      const lines = (yield* act(telemetry, "digest", { since })).filter(({ kind }) => kind === "tokens")
      const byRole = (yield* act(report, "only", { by: "role" })).filter(({ model }) => model === null)
      expect(added(lines, "role", ...tokens)).toEqual(added(byRole, "role", ...tokens))
      const models = new Set((yield* readLists).models)
      const byModel = (yield* act(report, "only", { by: "model" })).map((one): Row => ({ ...one, model: models.has(one["model"]) ? one["model"] : "other" }))
      expect(added(lines, "model", ...tokens)).toEqual(added(byModel, "model", ...tokens))
      expect(Object.keys(added(lines, "model"))).toHaveLength(2)
    }).pipe(Effect.provide(layer)))

  it.effect("not-yours: no role reads it", () =>
    Effect.gen(function*() {
      const caller = { _tag: "Role", role: "general-cto", address: "general-cto", session: "s-1" } as const
      expect(yield* refusal(telemetry, "digest", { since }, { caller })).toBe("not-yours")
    }).pipe(Effect.provide(layer)))
})

const main = join(import.meta.dirname, "../main.ts")
const mstack = (world: World, folder: string, ...args: ReadonlyArray<string>) =>
  Effect.flatMap(Processes, (processes) =>
    processes.run(process.execPath, [main, ...args], { cwd: folder, env: { ...world.env, MSTACK_CALLER: "owner:terminal" }, cleanEnv: true }))

describe("the program, in two projects of one computer", () => {
  it.live("gives each one its own lines and its own name, and never the one of the folder", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      const second = join(world.root, "second project")
      cpSync(world.project, second, { recursive: true })
      const today = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
      const digestOf = (folder: string) => mstack(world, folder, "telemetry", "digest", "--since", today)

      // Its own call is written when it ends, so the first digest has nothing yet and the next one has it
      expect(yield* digestOf(world.project)).toMatchObject({ exitCode: 0, stdout: "" })
      expect(yield* digestOf(second)).toMatchObject({ exitCode: 0, stdout: "" })
      yield* digestOf(second)
      const read = (text: string) => text.trim().split("\n").map((line) => JSON.parse(line) as Row)
      const [one, two] = [read((yield* digestOf(world.project)).stdout), read((yield* digestOf(second)).stdout)]
      const names = [one, two].map((lines) => [...new Set(lines.map(({ project }) => project as string))])
      expect(names).toEqual([[expect.stringMatching(/^p-[0-9a-f]{12}$/)], [expect.stringMatching(/^p-[0-9a-f]{12}$/)]])
      expect(names[0]).not.toEqual(names[1])
      expect([one, two].map((lines) => added(lines, "program", "count"))).toEqual([{ telemetry: [1] }, { telemetry: [2] }])
      expect(yield* (yield* Files).info(join(world.mstackHome, "machine.db"))).toBeDefined()

      expect(yield* mstack(world, world.project, "telemetry", "digest")).toMatchObject({ exitCode: 2, stdout: "" })
      expect(yield* mstack(world, world.project, "telemetry", "digest", "--since", "yesterday")).toMatchObject({ exitCode: 2, stdout: "" })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})
