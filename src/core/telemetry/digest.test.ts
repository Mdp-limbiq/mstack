import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Layer } from "effect"
import { join } from "node:path"
import { setClock } from "../../../test/support/clock.ts"
import { makeMachineStore } from "../../../test/support/store.ts"
import { desk } from "../../programs/owner-side/fixtures/desk.ts"
import { architectureFiles, dates, datesAgain, worked } from "../accounts/fixtures/architecture-work.ts"
import { layerPast } from "../figures/fixtures/past.ts"
import { Place } from "../program/place.ts"
import { recordsRef } from "../records/places.ts"
import { DutyId, dutyMessageId } from "../schema/duties.ts"
import { sha256 } from "../schema/hash.ts"
import { Day, Uuid } from "../schema/ids.ts"
import { digestLines } from "../schema/telemetry.ts"
import type { DigestKind } from "../schema/telemetry.ts"
import { Files, Git } from "../services/platform.ts"
import { MachineStore, Store } from "../services/store.ts"
import { put, secret } from "./fixtures/rows.ts"
import { digest } from "./index.ts"
import { readLists } from "./lists.ts"
import { keepTimes } from "./session-times.ts"

const at = (hour: string, day = "22") => `2026-12-${day}T${hour}:00.000Z`
const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`
const layer = Layer.provideMerge(layerPast(), desk())
const withArchitectures = Layer.provideMerge(layerPast({ at: at("09:00", "20"), files: architectureFiles }), desk())

/** The lines of a kind, without what all of them have. */
const linesOf = (kind: DigestKind, since = "2026-12-20") =>
  Effect.map(digest(Day.make(since)), (lines) =>
    lines.filter((one) => (one as { readonly kind: string }).kind === kind).map((one) => {
      const { kind: _, project, ...rest } = one as Record<string, unknown>
      expect(project).toMatch(/^p-[0-9a-f]{12}$/)
      return rest
    }))

const none = { version: null }

describe("the lines of", () => {
  it.effect("calls are by day, version, program and code, with each form of a program as one", () =>
    Effect.gen(function*() {
      yield* setClock()
      const call = (number: number, more: object) => ({ request_id: uuid(number), program: "record put", version: "2.0.0", exit_code: 0, at: at("10:00"), ...more })
      yield* put(
        "call",
        ...Array.from({ length: 20 }, (_, index) => call(index, { seconds: index + 1, program: index % 2 === 0 ? "record put" : "record show" })),
        call(20, { exit_code: 1, seconds: 0.5 }),
        call(21, { version: "2.0.1", seconds: 3 }),
        call(22, { program: "account add", seconds: 1, at: at("00:00", "23") }),
        call(23, { program: "account secret", seconds: 1, at: at("00:00", "23") }),
        call(24, { at: at("23:59", "19") })
      )
      expect(yield* linesOf("calls")).toEqual([
        { day: "2026-12-22", version: "2.0.0", program: "record", exit_code: 0, count: 20, seconds_p50: 10, seconds_p95: 19, seconds_max: 20 },
        { day: "2026-12-22", version: "2.0.0", program: "record", exit_code: 1, count: 1, seconds_p50: 0.5, seconds_p95: 0.5, seconds_max: 0.5 },
        { day: "2026-12-22", version: "2.0.1", program: "record", exit_code: 0, count: 1, seconds_p50: 3, seconds_p95: 3, seconds_max: 3 },
        { day: "2026-12-23", version: "2.0.0", program: "account add", exit_code: 0, count: 1, seconds_p50: 1, seconds_p95: 1, seconds_max: 1 },
        { day: "2026-12-23", version: "2.0.0", program: "other", exit_code: 0, count: 1, seconds_p50: 1, seconds_p95: 1, seconds_max: 1 }
      ])
    }).pipe(Effect.provide(layer)))

  it.effect("calls say from when they are complete, only the first one and only when more was asked for than is kept", () =>
    Effect.gen(function*() {
      yield* setClock()
      const call = (number: number, day: string) => ({ request_id: uuid(number), program: "check", version: "2.0.0", exit_code: 0, seconds: 1, at: `${day}T18:00:00.000Z` })
      yield* put("call", call(1, "2026-11-23"), call(2, "2026-12-01"))
      const saidSince = (since: string) => Effect.map(linesOf("calls", since), (all) => all.map(({ complete_since, day }) => [day, complete_since]))
      // The cut is at noon of the 23rd, so that day is not whole
      expect(yield* saidSince("2026-11-01")).toEqual([["2026-11-23", "2026-11-24"], ["2026-12-01", undefined]])
      expect(yield* saidSince("2026-11-23")).toEqual([["2026-11-23", "2026-11-24"], ["2026-12-01", undefined]])
      expect(yield* saidSince("2026-11-24")).toEqual([["2026-12-01", undefined]])
      // At the first moment of a day, the day of the cut has all of it
      yield* setClock("2026-12-23T00:00:00.000Z")
      expect(yield* saidSince("2026-11-01")).toEqual([["2026-11-23", "2026-11-23"], ["2026-12-01", undefined]])
    }).pipe(Effect.provide(layer)))

  it.effect("failures have the count of each fingerprint, on the last day that it happened", () =>
    Effect.gen(function*() {
      yield* setClock()
      const failure = { program: "account status", version: "2.0.0", class: "TypeError", count: 4, first_at: at("09:00", "01") }
      yield* put("failure", { ...failure, fingerprint: sha256("a"), last_at: at("09:00") }, { ...failure, fingerprint: sha256("b"), last_at: at("09:00", "19") })
      expect(yield* linesOf("failures")).toEqual([
        { day: "2026-12-22", version: "2.0.0", fingerprint: sha256("a"), program: "account status", class: "TypeError", count: 4 }
      ])
    }).pipe(Effect.provide(layer)))

  it.effect("checks have no time while none of them ended", () =>
    Effect.gen(function*() {
      yield* setClock()
      const run = (attempt: number, state: string, seconds: number | null) =>
        ({ tree_key: sha256("tree"), suite: "full", attempt, state, seconds, started_at: at("23:59"), ended_at: seconds === null ? null : at("00:10", "23") })
      yield* put("check_result", run(1, "passed", 100), run(2, "passed", 300), run(3, "passed", 200), run(4, "running", null), run(5, "interrupted", null))
      expect(yield* linesOf("checks")).toEqual([
        { day: "2026-12-22", ...none, suite: "full", state: "interrupted", count: 1, seconds_p50: null, seconds_p95: null },
        { day: "2026-12-22", ...none, suite: "full", state: "passed", count: 3, seconds_p50: 200, seconds_p95: 300 },
        { day: "2026-12-22", ...none, suite: "full", state: "running", count: 1, seconds_p50: null, seconds_p95: null }
      ])
    }).pipe(Effect.provide(layer)))

  it.effect("reviews are by round, state and scope", () =>
    Effect.gen(function*() {
      yield* setClock()
      const review = (number: number, more: object) => ({ id: uuid(number), architecture_rev: null, mode: null, point: null, state: "passed", scope: "full", at: at("10:00"), ...more })
      yield* put("review", review(1, {}), review(2, {}), review(3, { round: 2, scope: "repair", state: "failed" }))
      expect(yield* linesOf("reviews")).toEqual([
        { day: "2026-12-22", ...none, round: 1, state: "passed", scope: "full", count: 2 },
        { day: "2026-12-22", ...none, round: 2, state: "failed", scope: "repair", count: 1 }
      ])
    }).pipe(Effect.provide(layer)))

  it.effect("changes are by how they ended", () =>
    Effect.gen(function*() {
      yield* setClock()
      const change = (name: string, more: object) => ({ name, kind: "fix", state: "merged", opened_at: at("10:00"), ended_at: at("11:00"), ...more })
      yield* put(
        "change",
        change("one", {}),
        change("two", { ended_at: at("10:20") }),
        change("three", { ended_at: at("13:00") }),
        change("left", { state: "abandoned" }),
        change("open", { state: "open", ended_at: null })
      )
      yield* put("submission", ...["one", "one", "one", "three"].map((name, index) => ({ change: name, number: index + 1 })))
      const its = { day: "2026-12-22", ...none, change_kind: "fix" }
      expect(yield* linesOf("changes")).toEqual([
        { ...its, outcome: "abandoned", count: 1, rounds_p50: 0, minutes_p50: 60, minutes_p95: 60 },
        { ...its, outcome: "merged", count: 3, rounds_p50: 1, minutes_p50: 60, minutes_p95: 180 }
      ])
    }).pipe(Effect.provide(layer)))

  it.effect("tokens are by role and model, and the models that mstack does not know are one", () =>
    Effect.gen(function*() {
      yield* setClock()
      // Of the catalogue, and in no row of providers.yaml
      const known = (yield* readLists).models.find((model) => model === "claude-opus-5-6")
      expect(known).toBeDefined()
      const turn = (number: number, model: string, role = "writer", purpose = "turn") =>
        ({ session: uuid(1), turn: number, purpose, model, role, tokens_in: 10, tokens_cached: 5, tokens_written: 2, tokens_out: number, searches: purpose === "search" ? 3 : 0, at: at("10:00") })
      yield* put("usage", turn(1, known!), turn(2, known!), turn(3, "a-model"), turn(4, "another"), turn(5, "another", "reviewer"))
      // Of the same turn
      yield* put("usage", turn(5, "another", "reviewer", "scout"), turn(5, "another", "reviewer", "search"))
      const its = { day: "2026-12-22", ...none }
      expect(yield* linesOf("tokens")).toEqual([
        { ...its, role: "reviewer", model: "other", turns: 1, tokens_in: 30, tokens_cached: 15, tokens_written: 6, tokens_out: 15, searches: 3 },
        { ...its, role: "writer", model: known, turns: 2, tokens_in: 20, tokens_cached: 10, tokens_written: 4, tokens_out: 3, searches: 0 },
        { ...its, role: "writer", model: "other", turns: 2, tokens_in: 20, tokens_cached: 10, tokens_written: 4, tokens_out: 7, searches: 0 }
      ])
    }).pipe(Effect.provide(layer)))

  it.effect("architectures are by kind, level and role, and none says its name", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* worked
      const target = { ...none, architecture_kind: "target", level: 2 }
      const day = "2026-12-22"
      const second = [
        { day, ...none, architecture_kind: "change", level: 1, role: "architect", count: 1, sessions: 1, tokens_in: 707, tokens_cached: 70, tokens_out: 7_000 },
        { day, ...target, role: "architect", count: 1, sessions: 1, tokens_in: 210, tokens_cached: 10_000, tokens_out: 220 },
        { day, ...target, role: "researcher", count: 1, sessions: 3, tokens_in: 11_100_000, tokens_cached: 0, tokens_out: 22_200_000 },
        { day, ...target, role: "reviewer", count: 1, sessions: 2, tokens_in: 11_000, tokens_cached: 0, tokens_out: 22_000 }
      ]
      expect(yield* linesOf("architectures")).toEqual([
        { day: "2026-12-21", ...target, role: "architect", count: 1, sessions: 1, tokens_in: 11, tokens_cached: 1_000, tokens_out: 2 },
        ...second
      ])
      expect(yield* linesOf("architectures", day)).toEqual(second)
      const text = JSON.stringify(yield* digest(Day.make("2026-12-20")))
      for (const name of [dates, datesAgain, "dates", "zones"]) expect(text).not.toContain(name)
    }).pipe(Effect.provide(withArchitectures)))

  it.effect("architectures count together the ones of one kind and level, and leave out the researchers that nobody knows who asked", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* worked
      const its = { day: "2026-12-22", ...none, architecture_kind: "change", level: 1 }
      expect(yield* linesOf("architectures", "2026-12-22")).toEqual([
        { ...its, role: "architect", count: 2, sessions: 2, tokens_in: 917, tokens_cached: 10_070, tokens_out: 7_220 },
        { ...its, role: "reviewer", count: 1, sessions: 2, tokens_in: 11_000, tokens_cached: 0, tokens_out: 22_000 }
      ])
    }).pipe(Effect.provide(Layer.provideMerge(
      layerPast({
        at: at("09:00", "20"),
        files: Object.fromEntries(Object.entries(architectureFiles).map(([path, text]) => [path, path.startsWith("research/") ? "damaged" : text.replace("kind: target", "kind: change").replace("level: 2", "level: 1")]))
      }),
      desk()
    ))))

  it.effect("architectures have no line for one whose record cannot be read", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* worked
      expect((yield* linesOf("architectures")).map(({ architecture_kind, sessions }) => [architecture_kind, sessions])).toEqual([["change", 1]])
    }).pipe(Effect.provide(Layer.provideMerge(
      layerPast({ at: at("09:00", "20"), files: { ...architectureFiles, [`architecture/adr/${dates}.md`]: "damaged" } }),
      desk()
    ))))

  it.effect("architectures are none without the branch of the records, and the other kinds say what they said", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* worked
      const all = digest(Day.make("2026-12-20")) as Effect.Effect<ReadonlyArray<{ readonly kind: string }>, unknown, Effect.Services<ReturnType<typeof digest>>>
      const before = yield* all
      const { path } = yield* (yield* Place).project
      yield* (yield* Git).run(path, ["update-ref", "-d", recordsRef])
      const others = before.filter(({ kind }) => kind !== "architectures")
      expect(others.map(({ kind }) => kind)).toContain("tokens")
      expect(others.length).toBeLessThan(before.length)
      expect(yield* all).toEqual(others)
    }).pipe(Effect.provide(withArchitectures)))

  it.effect("times are by role, and each day has only what its sessions took since the day before", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-21T23:00:00.000Z")
      yield* put("session", { id: uuid(1), role: "writer" }, { id: uuid(2), role: "writer" }, { id: uuid(3), role: "reviewer" })
      const says = (session: number, ...[llm_ms, tool_ms, ttft_ms, ttft_steps]: readonly [number, number, number, number]) =>
        keepTimes(Uuid.make(uuid(session)), { llm_ms, tool_ms, ttft_ms, ttft_steps })
      yield* says(1, 100, 10, 5, 1)
      // dsh says all of the session each time, also after it was resumed
      yield* says(1, 300, 30, 15, 3)
      yield* setClock("2026-12-22T00:00:00.000Z")
      yield* says(1, 350, 30, 20, 4)
      yield* says(1, 400, 40, 25, 5)
      yield* says(2, 1000, 0, 100, 2)
      yield* says(3, 7, 0, 0, 0)
      // Nobody knows its role
      yield* says(4, 9, 9, 9, 9)
      yield* setClock("2026-12-23T00:00:00.000Z")
      // It lost the end of its log
      yield* says(1, 390, 45, 25, 5)
      // It did nothing since: it was only closed, and there is no line for its role
      yield* says(3, 7, 0, 0, 0)
      const its = (day: string, role: string) => ({ day, ...none, role })
      const last = [
        { ...its("2026-12-22", "reviewer"), llm_ms: 7, tool_ms: 0, ttft_ms: 0, ttft_steps: 0 },
        { ...its("2026-12-22", "writer"), llm_ms: 1100, tool_ms: 10, ttft_ms: 110, ttft_steps: 4 },
        { ...its("2026-12-23", "writer"), llm_ms: 0, tool_ms: 5, ttft_ms: 0, ttft_steps: 0 }
      ]
      expect(yield* linesOf("times", "2026-12-21")).toEqual([{ ...its("2026-12-21", "writer"), llm_ms: 300, tool_ms: 30, ttft_ms: 15, ttft_steps: 3 }, ...last])
      expect(yield* linesOf("times", "2026-12-22")).toEqual(last)
    }).pipe(Effect.provide(layer)))

  it.effect("duties count each time that one passed up, and not the messages between two of them", () =>
    Effect.gen(function*() {
      yield* setClock()
      const duty = DutyId.make("write:dates:writer/dates")
      const revision = sha256("now")
      const said = (seq: number, given: number, attempt: number, hour = at("10:00")) =>
        ({ seq, kind: "duty.escalated", subject: "dates", at: hour, data: { message: dutyMessageId({ duty, revision, given, attempt }) } })
      yield* put("duty_state", { duty, revision, given: 2, since: at("12:00", "23") }, { duty: "review:dates:reviewer/dates", revision, given: 0, since: at("12:00") })
      // Up to the line CTO, who did nothing in two more attempts, and then to the general CTO. Given again, it passed up again
      yield* put("event", said(1, 0, 3), said(2, 0, 4), said(3, 0, 5), said(4, 0, 6), said(5, 1, 3, at("11:00", "23")), { ...said(6, 0, 3), data: { message: uuid(1) } })
      expect(yield* linesOf("duties")).toEqual([
        { day: "2026-12-22", ...none, duty: "write", passed_up: 2, given_again: 0 },
        { day: "2026-12-23", ...none, duty: "write", passed_up: 1, given_again: 2 }
      ])
    }).pipe(Effect.provide(layer)))

  it.effect("capabilities count each opening once by guide id", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { path } = yield* (yield* Place).project
      const opened = (name: string, hour: string) => JSON.stringify({ type: "tool/call", time: Date.parse(hour), data: { name: "skill", arguments: JSON.stringify({ name }) } })
      // A damaged log: a number that is no date, one that has no end, and a year with five digits
      const damaged = ["1e20", "1e999", String(Date.UTC(12000, 0, 1))].map((time) => opened("engineering", at("10:00")).replace(/"time":\d+/, `"time":${time}`))
      yield* put("change", { name: "dates", kind: "fix", state: "open", ended_at: null })
      yield* put("session", { id: uuid(1), role: "writer", change: "dates", dsh_session: "its-log" }, { id: uuid(2), role: "writer", change: null, dsh_session: null })
      yield* (yield* Files).write(
        join(path, ".mstack/host/sessions/a-folder/its-log/session.jsonl"),
        `${[...damaged, opened("engineering", at("10:00")), opened("engineering", at("12:00")), opened("engineering", at("12:00", "19")), opened("not-one", at("00:10", "23"))].join("\n")}\n`
      )
      expect(yield* linesOf("capabilities")).toEqual([
        { day: "2026-12-22", ...none, row: "engineering", opened: 2 },
        { day: "2026-12-23", ...none, row: "other", opened: 1 }
      ])
    }).pipe(Effect.provide(layer)))
})

describe("a digest", () => {
  it.effect("goes by day, and in each day by the kinds of the page", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* put("review", { id: uuid(1), architecture_rev: null, mode: null, point: null, at: at("10:00") })
      yield* put("call", { request_id: uuid(1), at: at("10:00", "23") }, { request_id: uuid(2), at: at("10:00") })
      const lines = yield* digest(Day.make("2026-12-20"))
      expect(lines.map((one) => [(one as { readonly day: string }).day, (one as { readonly kind: string }).kind])).toEqual([
        ["2026-12-22", "calls"],
        ["2026-12-22", "reviews"],
        ["2026-12-23", "calls"]
      ])
      expect(yield* digest(Day.make("2026-12-24"))).toEqual([])
    }).pipe(Effect.provide(layer)))

  it.effect("has of every kind what is from the first moment of the day that was asked, and nothing before it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { path } = yield* (yield* Place).project
      const duty = DutyId.make("write:dates:writer/dates")
      const days = [{ hour: "2026-12-21T23:59:59.999Z", number: 1 }, { hour: "2026-12-22T00:00:00.000Z", number: 2 }]
      const opened = days.map(({ hour }) => JSON.stringify({ type: "tool/call", time: Date.parse(hour), data: { name: "skill", arguments: JSON.stringify({ name: "not-one" }) } }))
      yield* (yield* Files).write(join(path, ".mstack/host/sessions/a-folder/its-log/session.jsonl"), `${opened.join("\n")}\n`)
      for (const { hour, number } of days) {
        const change = `change-${number}`
        const session = { id: uuid(number), role: "writer", change }
        const revision = sha256(change)
        yield* put("call", { request_id: uuid(number), at: hour })
        yield* put("failure", { fingerprint: sha256(change), first_at: days[0]!.hour, last_at: hour })
        yield* put("check_result", { attempt: number, started_at: hour, ended_at: null })
        yield* put("change", { name: change, state: "merged", opened_at: days[0]!.hour, ended_at: hour })
        yield* put("review", { id: uuid(number), subject_kind: "change", subject: change, architecture_rev: null, mode: null, point: null, round: 1, state: "passed", at: hour })
        yield* put("usage", { session: uuid(number), at: hour })
        yield* put("session_time", { session: uuid(number), day: hour.slice(0, 10), llm_ms: 1 })
        // It has the role that the other kinds look at, and the address of an architect
        yield* put("session", { ...session, address: `architect/${dates}`, dsh_session: number === 1 ? "its-log" : null })
        yield* put("duty_state", { duty, revision, given: 1, since: hour })
        yield* put("event", ...[
          { kind: "session.started", data: { session: session.id, role: "writer", prompt_hash: sha256("prompt") } },
          { kind: "duty.waited", data: { duty, role: "writer", waits_for: "account", seconds: 60 } },
          { kind: "check.week", data: { full_p90: 1, quick_p90: 1 } },
          { kind: "duty.escalated", subject: "dates", data: { message: dutyMessageId({ duty, revision, given: 0, attempt: 3 }) } }
        ].map((one, index) => ({ ...one, seq: number * 10 + index, at: hour })))
      }

      const figures: Record<DigestKind, ReadonlyArray<string>> = {
        calls: ["count"],
        failures: ["count"],
        checks: ["count"],
        check_weeks: ["full_p90", "quick_p90"],
        reviews: ["count"],
        changes: ["count"],
        tokens: ["turns"],
        architectures: ["count", "sessions"],
        times: ["llm_ms"],
        waits: ["count"],
        duties: ["passed_up", "given_again"],
        capabilities: ["opened"],
        prompts: ["first_reviews"]
      }
      const kinds = Object.keys(digestLines({ models: [], rows: [] })) as ReadonlyArray<DigestKind>
      for (const kind of kinds) {
        const daysOf = (since: string) =>
          Effect.map(linesOf(kind, since), (lines) => lines.map((one) => [kind, one["day"], ...figures[kind].map((figure) => one[figure])]))
        const [before, asked] = ["2026-12-21", "2026-12-22"].map((day) => [kind, day, ...figures[kind].map(() => 1)])
        expect(yield* daysOf("2026-12-22")).toEqual([asked])
        expect(yield* daysOf("2026-12-21")).toEqual([before, asked])
        // The first day that can be written, that has no moment before it
        expect(yield* daysOf("0000-01-01")).toEqual([before, asked])
      }
    }).pipe(Effect.provide(withArchitectures)))

  it.effect("fails whole, and does not say what it was, when a line has something that is not in its lists", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { path } = yield* (yield* Place).project
      yield* put("review", { id: uuid(1), architecture_rev: null, mode: null, point: null, at: at("10:00") })
      // The data of an event is any JSON for the store
      yield* put("event", { seq: 1, kind: "duty.waited", at: at("10:00"), data: { duty: "write:dates:writer/dates", role: `${secret} of ${path}`, waits_for: "account", seconds: 60 } })
      const failed = yield* Effect.flip(digest(Day.make("2026-12-20")))
      expect(failed).toMatchObject({ _tag: "Unavailable", needs: "the digest", says: expect.stringContaining("`waits`") })
      const said = `${failed.message} ${JSON.stringify(failed)} ${String(failed.cause)}`
      for (const text of [secret, path]) expect(said).not.toContain(text)
    }).pipe(Effect.provide(layer)))

  it.effect("makes the salt once, keeps it only in the store of the computer, and writes nothing in the project", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* put("review", { id: uuid(1), architecture_rev: null, mode: null, point: null, at: at("10:00") })
      const one = yield* digest(Day.make("2026-12-20"))
      expect(one).toHaveLength(1)
      expect(yield* digest(Day.make("2026-12-20"))).toEqual(one)
      const salts = yield* (yield* MachineStore).rows("salt")
      expect(salts).toHaveLength(1)
      expect(JSON.stringify(one)).not.toContain(salts[0]!.value)
      const store = yield* Store
      expect([yield* store.rows("event"), yield* store.rows("call"), yield* store.rows("lease")]).toEqual([[], [], []])
    }).pipe(Effect.provide(layer)))

  it.effect("names the same path in another way in each computer, so nobody goes back to it with the digest alone", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* put("review", { id: uuid(1), architecture_rev: null, mode: null, point: null, at: at("10:00") })
      const inComputer = Effect.gen(function*() {
        const store = yield* makeMachineStore
        const lines = yield* Effect.provideService(digest(Day.make("2026-12-20")), MachineStore, store)
        return { names: lines.map((one) => (one as { readonly project: string }).project), salt: (yield* store.row("salt", {}))?.value }
      })
      const [one, two] = [yield* inComputer, yield* inComputer]
      expect([one.names.length, two.names.length]).toEqual([1, 1])
      expect(one.names).not.toEqual(two.names)
      expect(one.salt).not.toBe(two.salt)
    }).pipe(Effect.provide(layer)))

  it.effect("has one salt when two digests saw at once that there was none", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* put("review", { id: uuid(1), architecture_rev: null, mode: null, point: null, at: at("10:00") })
      const store = yield* makeMachineStore
      const bothLooked = yield* Deferred.make<void>()
      const found: Array<unknown> = []
      // Neither goes on to make one until the other has looked too
      const row: typeof store.row = (table, where, choose) =>
        Effect.tap(store.row(table, where, choose), (its) => {
          found.push(its)
          return found.length === 2 ? Deferred.succeed(bothLooked, undefined) : Deferred.await(bothLooked)
        })
      const one = Effect.provideService(digest(Day.make("2026-12-20")), MachineStore, MachineStore.of({ ...store, row }))
      const [first, second] = yield* Effect.all([one, one], { concurrency: 2 })
      expect(found).toEqual([undefined, undefined])
      expect(first).toHaveLength(1)
      expect(first).toEqual(second)
      expect(yield* store.rows("salt")).toHaveLength(1)
    }).pipe(Effect.provide(layer)))
})
