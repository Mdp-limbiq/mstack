import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Schedule, SubscriptionRef } from "effect"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { layerStoresOf } from "../../../test/path/layer.ts"
import { pass, setClock, someDay } from "../../../test/support/clock.ts"
import type { RecordsOptions } from "../../../test/support/records.ts"
import { defaultMstackYaml, defaultProject, makeWorld, startingRecords } from "../../../test/support/world.ts"
import { researchFile } from "../../core/guidance/fixtures/facturas.ts"
import { layerRecords } from "../../core/records/index.ts"
import { Address } from "../../core/schema/address.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Time, TreeKey } from "../../core/schema/ids.ts"
import { fiber } from "../../core/services/fiber.ts"
import { Jobs, Sessions } from "../../core/services/host.ts"
import type { SessionNow } from "../../core/services/host.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { defaults, settings } from "../../core/settings.ts"
import { Records } from "../../core/services/records.ts"
import { Files, Git } from "../../core/services/platform.ts"
import { Store } from "../../core/services/store.ts"
import { layerSystem } from "../../platform/layer.ts"
import { AtWork } from "./at-work.ts"
import checksTime from "./fibers/checks-time.ts"
import nights from "./fibers/nights.ts"
import save from "./fibers/save.ts"
import { followWanted } from "./fibers/wanted.ts"
import { watchSessions } from "./fibers/watch.ts"
import { arrives, cto, layerUnused, lineCto, openChange, reviewer, turnEnds, world, writer } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"
import { countEnds } from "./restarts.ts"
import { keep } from "./run-fibers.ts"
import { modeNow, wantMode } from "./wanted.ts"

describe("a part of the supervisor that ends", () => {
  /** Read the real base and its cache, with git returning whatever the test has put there. */
  const withFile = (read: () => string | undefined, head = printYaml(defaultMstackYaml)) => {
    const { layer } = world({ opens: true })
    const git = Layer.mock(Git)({
      resolve: (_, ref) => Effect.succeed((ref === "HEAD" ? "a" : "b").repeat(40)),
      run: () => Effect.succeed(""),
      readFile: (_, ref) => Effect.sync(() => ref === "HEAD" ? head : read())
    })
    return layerRecords.pipe(Layer.provideMerge(git), Layer.provideMerge(Layer.merge(layerUnused, layer)))
  }

  it.effect("an unreadable base leaves all fibers running on defaults with one flag until the file is corrected", () => {
    let file = "bad: ["
    return Effect.gen(function*() {
      const store = yield* Store
      const seen: Array<number> = []
      let weekly = 0
      let starts = 0
      const workers = [
        { ...checksTime, run: Effect.sync(() => ++weekly) },
        { name: "regular", holds: "polls", every: Schedule.spaced("1 minute"), run: Effect.map(settings, ({ duties }) => seen.push(duties.attempts)) },
        { name: "long", holds: "work", run: Effect.andThen(Effect.sync(() => ++starts), Effect.never) }
      ]
      yield* Effect.forkScoped(Effect.forEach(workers, keep, { concurrency: "unbounded" }))
      yield* pass("1 minute")
      expect([starts, weekly]).toEqual([1, 1])
      expect(seen).toEqual([3, 3])
      const [flag] = yield* store.rows("flag")
      expect(yield* store.readText({ path: flag!.text_path, sha256: flag!.text_sha256 })).toMatch(/mstack.yaml.*not YAML/s)
      file = printYaml({ ...defaultMstackYaml, settings: { duties: { attempts: 2 }, hours: { checks_minutes: 5 } } })
      yield* pass("239 seconds")
      expect(seen).toEqual([3, 3, 2, 2, 2])
      expect(weekly).toBe(1)
      yield* pass("1 second")
      expect([starts, weekly]).toEqual([1, 2])
      expect(yield* store.rows("outbox", { kind: "flag" })).toHaveLength(1)
    }).pipe(Effect.provide(withFile(() => file)))
  })

  it.effect("a failed fiber still restarts, pauses and flags its own failure while settings are missing", () =>
    Effect.gen(function*() {
      const store = yield* Store
      let attempts = 0
      let healthy = 0
      const workers = [
        { name: "broken", holds: "a job", run: Effect.andThen(Effect.sync(() => ++attempts), Effect.fail("job failed")) },
        { name: "regular", holds: "other work", every: Schedule.spaced("1 second"), run: Effect.sync(() => ++healthy) }
      ]
      yield* Effect.forkScoped(Effect.forEach(workers, keep, { concurrency: "unbounded" }))
      yield* pass("4 seconds")
      expect([attempts, healthy]).toEqual([3, 5])
      const flags = yield* store.rows("flag")
      const texts = yield* Effect.forEach(flags, (flag) => store.readText({ path: flag.text_path, sha256: flag.text_sha256 }))
      expect(texts).toHaveLength(2)
      expect(texts).toContainEqual(expect.stringContaining("no mstack.yaml"))
      expect(texts).toContainEqual(expect.stringContaining("job failed"))
    }).pipe(Effect.provide(withFile(() => undefined))))

  it.effect("an older base defaults only loose settings and flags them once, while the same change is refused", () => {
    const file = printYaml({ ...defaultMstackYaml, settings: {
      duties: { attempts: 9, poll_seconds: 10 }, kept: { copies: 1 }, admission: { load_per_core: 0.8, cores_per_run: 8 }
    } })
    return Effect.gen(function*() {
      const records = yield* Records
      const store = yield* Store
      expect((yield* records.mstackYaml()).settings).toEqual({
        duties: { attempts: 3, poll_seconds: 10 }, kept: { copies: 7 }, admission: { load_per_core: 0.66, cores_per_run: 8 }
      })
      expect(yield* records.check("candidate")).toMatchObject([{ record: "mstack.yaml", refused: { says: expect.stringContaining("1 to 5") } }])
      const seen: Array<typeof defaults> = []
      yield* Effect.forkScoped(keep({
        name: "regular", holds: "polls", every: Schedule.spaced("1 minute"),
        run: Effect.map(settings, (one) => seen.push(one))
      }))
      yield* pass("1 minute")
      expect(seen).toHaveLength(2)
      for (const one of seen) expect(one).toMatchObject({
        duties: { attempts: 3, poll_seconds: 10 }, kept: { copies: 7 }, admission: { load_per_core: 0.66, cores_per_run: 8 }
      })
      const flags = yield* store.rows("flag")
      expect(flags).toHaveLength(1)
      const text = yield* store.readText({ path: flags[0]!.text_path, sha256: flags[0]!.text_sha256 })
      for (const key of ["duties.attempts", "kept.copies", "admission.load_per_core"]) expect(text).toContain(key)
    }).pipe(Effect.provide(withFile(() => file, file)))
  })

  it.effect("uses the project's interval for checking whether the weekly report is due", () => {
    const { layer } = world({ opens: true, records: { mstackYaml: { settings: { hours: { checks_minutes: 7 } } } } })
    return Effect.gen(function*() {
      yield* setClock()
      let times = 0
      yield* Effect.forkScoped(keep({ ...checksTime, run: Effect.sync(() => ++times) }))
      yield* pass("419 seconds")
      expect(times).toBe(1)
      yield* pass("1 second")
      expect(times).toBe(2)
    }).pipe(Effect.provide(Layer.merge(layerUnused, layer)))
  })

  it("is left down the third time in ten minutes, and its count starts again", () => {
    const stoppedSince = countEnds()
    const minutes = [0, 11, 12, 13, 24, 25, 26]
    expect(minutes.map((minute) => stoppedSince(minute * 60_000) !== undefined)).toEqual([false, false, false, true, false, false, true])
  })

  it("is one stop until it works for ten minutes, however many times it is left down", () => {
    const stoppedSince = countEnds()
    const downAt = (...minutes: ReadonlyArray<number>) => minutes.map((minute) => stoppedSince(minute * 60_000)).at(-1)! / 60_000
    expect(downAt(1, 2, 3)).toBe(3)
    // It comes back at 13, and at 22
    expect(downAt(13, 14, 15)).toBe(3)
    expect(downAt(34, 34, 34)).toBe(3)
    // It comes back at 44, and works until 54
    expect(downAt(54, 55, 56)).toBe(56)
  })

  it.effect("tells the owner once in each stop of the bus, also when there are two in one day", () => {
    const { layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      let times = 0
      // Three ends, one that works for more than ten minutes, and three more
      const one = fiber({ name: "bus", holds: "the board", run: Effect.suspend(() =>
        Effect.andThen(++times === 4 ? Effect.sleep("11 minutes") : Effect.void, Effect.fail(new Unavailable({ needs: "the bus", says: "it broke" })))) })
      const store = yield* Store
      yield* Effect.forkScoped(keep(one as never))
      const told = store.rows("outbox", { kind: "notice" })
      const passUntilTold = (many: number) => Effect.repeat(Effect.andThen(pass("30 seconds"), told), { until: (rows) => rows.length >= many })
      yield* passUntilTold(1)
      expect(times).toBe(3)
      yield* passUntilTold(2)
      expect(times).toBe(6)
      expect(new Set((yield* told).map(({ subject }) => subject)).size).toBe(2)
      expect(yield* store.rows("outbox", { kind: "flag" })).toHaveLength(2)
    }).pipe(Effect.provide(Layer.merge(layerUnused, layer)))
  })

  it.effect("is said and starts again, and the third time a CTO is told", () => {
    const { layer, said } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      let times = 0
      const one = fiber({ name: "post", holds: "what one role says to another", run: Effect.suspend(() => {
        times += 1
        return Effect.fail(new Unavailable({ needs: "the bus", says: "it broke" }))
      }) })
      yield* Effect.forkScoped(keep(one as never))
      yield* pass("1 second")
      expect(times).toBe(2)
      yield* pass("1 second")
      const store = yield* Store
      expect(yield* store.waitFor(store.row("outbox", { kind: "flag" }))).toMatchObject({ address: cto, subject: "supervisor" })
      expect(said.at(-1)).toContain("it broke")
      yield* pass("9 minutes")
      expect(times).toBe(3)
      yield* pass("1 minute")
      expect(times).toBe(4)
    }).pipe(Effect.provide(Layer.merge(layerUnused, layer)))
  })
})

describe("a session that is stuck", () => {
  /** A writer in a turn, that dsh says to be as `now` says. */
  const inTurn = (now: { tool_running: boolean; last_event_at: string }, records?: RecordsOptions) => {
    const { asked, layer } = world({ opens: true, ...(records === undefined ? {} : { records }) })
    const sessions = Layer.effect(Sessions, Effect.map(Sessions, (its) => ({
      ...its,
      look: (session) => Effect.succeed({ session, idle: false, tokens: 1, ...now } as SessionNow)
    })))
    return { asked, layer: sessions.pipe(Layer.provideMerge(layer)) }
  }
  const startsAt = Effect.fnUntraced(function*(address: Address) {
    yield* setClock()
    yield* openChange
    yield* arrives("Write it", "yes", { address })
    yield* giveAll
    const store = yield* Store
    const row = yield* store.row("session", { address })
    ;(yield* AtWork).busySince.set(row!.id, Date.parse(someDay))
  })
  const starts = startsAt(writer)

  it.effect("is cut after an hour with no event and no tool", () => {
    const { asked, layer } = inTurn({ tool_running: false, last_event_at: someDay })
    return Effect.gen(function*() {
      yield* starts
      yield* pass("59 minutes")
      yield* watchSessions
      expect(asked.filter((text) => text.startsWith("stop"))).toEqual([])
      yield* pass("1 minute")
      yield* watchSessions
      expect(asked.at(-1)).toBe("stop: nothing happened in it for an hour")
    }).pipe(Effect.provide(layer))
  })

  it.effect("that dsh has not begun is given again after a minute, and not before", () => {
    const { layer } = world({ opens: true, stage: { now: "writing" } })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      const store = yield* Store
      yield* arrives("Hello", "yes", { address: writer })
      yield* giveAll
      yield* turnEnds(writer, { _tag: "Ended" })
      yield* pass("1 hour")
      yield* arrives("Write it", "yes", { address: writer })
      yield* giveAll
      const state = Effect.map(store.row("session", { address: writer }), (row) => row?.state)
      yield* pass("59 seconds")
      yield* watchSessions
      expect(yield* state).toBe("busy")
      yield* pass("1 second")
      yield* watchSessions
      expect(yield* state).toBe("idle")
      expect(yield* store.rows("inbox", { state: "waiting" })).toMatchObject([{ attempts: 1 }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("goes on while a tool runs, and after four hours its CTO is told once", () => {
    const { asked, layer } = inTurn({ tool_running: true, last_event_at: someDay })
    return Effect.gen(function*() {
      yield* starts
      const store = yield* Store
      yield* pass("3 hours")
      yield* watchSessions
      expect(yield* store.rows("outbox", { kind: "flag" })).toEqual([])
      yield* pass("1 hour")
      yield* watchSessions
      yield* pass("1 minute")
      yield* watchSessions
      expect(asked.filter((text) => text.startsWith("stop"))).toEqual([])
      expect(yield* store.rows("outbox", { kind: "flag" })).toMatchObject([{ address: lineCto }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("of the researcher of an architect is told to a CTO, and not to the architect", () => {
    const researcher = Address.make("researcher/2026-12-23-zones")
    const { layer } = inTurn({ tool_running: true, last_event_at: someDay }, { files: {
      ...startingRecords({ roles: { ...defaultProject.roles, researcher: defaultProject.roles["general-cto"]! } }),
      ...researchFile("2026-12-23-zones", "Where is it?", { asked_by: "architect/2026-12-23-dates" })
    } })
    return Effect.gen(function*() {
      yield* startsAt(researcher)
      yield* pass("4 hours")
      yield* watchSessions
      expect(yield* (yield* Store).rows("outbox", { kind: "flag" })).toMatchObject([{ address: cto, subject: researcher }])
    }).pipe(Effect.provide(layer))
  })
})

/** With files. */
const quiet = () => {
  const its = world({ opens: true, stage: { now: "reviewing" } })
  const kept = new Map<string, string>()
  const files = Layer.mock(Files)({
    info: () => Effect.succeed({} as never),
    readIfThere: (path) => Effect.sync(() => kept.get(path)),
    write: (path, content) => Effect.sync(() => void kept.set(path, String(content)))
  })
  const sessions = Layer.effect(Sessions, Effect.map(Sessions, (one) => ({
    ...one,
    all: Effect.sync(() => [...its.open].map((session) => ({ session, idle: !its.busy.has(session), tokens: 0, tool_running: false, last_event_at: Time.make(someDay) }) as SessionNow))
  })))
  return { ...its, layer: Layer.mergeAll(files, sessions).pipe(Layer.provideMerge(its.layer)) }
}

describe("a pause", () => {
  it.effect("lets a turn end for two minutes, cuts it after them, saves the folders and says that it is quiet", () => {
    const { asked, busy, folders, layer } = quiet()
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* arrives("Write it", "yes", { address: writer })
      yield* giveAll
      const store = yield* Store
      const { id } = (yield* store.row("session", { address: writer }))!
      busy.add(id)
      yield* wantMode("pause")
      const its = yield* Effect.forkChild(followWanted)
      yield* pass("119 seconds")
      expect(asked.filter((text) => text.startsWith("stop"))).toEqual([])
      expect(yield* modeNow).toBe("run")
      yield* pass("1 second")
      expect(asked.at(-1)).toBe("stop: mstack pauses")
      yield* store.transaction((tx) => tx.update("session", { id }, { state: "idle" }))
      yield* Fiber.join(its)
      expect(folders).toEqual(["save folder"])
      expect(yield* modeNow).toBe("pause")
      const modes = Effect.map(store.rows("event", { subject: "supervisor" }, { order: ["seq"] }), (all) => all.map(({ kind }) => kind))
      expect(yield* modes).toEqual(["service.paused"])

      yield* wantMode("run")
      yield* followWanted
      expect(yield* SubscriptionRef.get((yield* AtWork).mode)).toBe("run")
      expect(yield* modeNow).toBe("run")
      expect(yield* modes).toEqual(["service.paused", "service.resumed"])
    }).pipe(Effect.provide(layer))
  })
})

describe("a pause that is taken back while the turns end", () => {
  it.effect("cuts nobody, and everything goes on", () => {
    const { asked, busy, folders, layer } = quiet()
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* arrives("Write it", "yes", { address: writer })
      yield* giveAll
      const { id } = (yield* (yield* Store).row("session", { address: writer }))!
      busy.add(id)
      yield* wantMode("stop")
      const its = yield* Effect.forkChild(followWanted)
      yield* pass("30 seconds")
      yield* wantMode("run")
      yield* pass("1 second")
      yield* Fiber.join(its)
      yield* followWanted
      expect(yield* SubscriptionRef.get((yield* AtWork).mode)).toBe("run")
      expect(yield* modeNow).toBe("run")
      yield* pass("5 minutes")
      expect(asked.filter((text) => text.startsWith("stop"))).toEqual([])
      expect(folders).toEqual([])
    }).pipe(Effect.provide(layer))
  })
})

describe("every ten minutes", () => {
  it.effect("what the roles write and did not commit is saved, and not what a reviewer has", () => {
    const { folders, layer } = quiet()
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* arrives("Write it", "yes", { address: writer })
      yield* arrives("Review it", "yes", { address: reviewer, kind: "review.requested" })
      yield* giveAll
      expect(yield* (yield* Store).rows("session")).toHaveLength(2)
      yield* Effect.forkScoped(keep(save as never))
      const saves = (times: number) =>
        Effect.repeat(Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve))), { until: () => folders.length >= times })
      yield* saves(1)
      yield* pass("9 minutes")
      expect(folders).toEqual(["save folder"])
      yield* pass("1 minute")
      yield* saves(2)
      expect(folders).toEqual(["save folder", "save folder"])
    }).pipe(Effect.provide(Layer.merge(layerUnused, layer)))
  })
})

describe("each night", () => {
  it.live("there is one copy of the store, and `cleanup` starts once after it, also when dsh was killed between the two or had no place for its job", () =>
    Effect.gen(function*() {
      const w = yield* makeWorld()
      const started: Array<string> = []
      let now: "killed" | "full" | "free" = "killed"
      const jobs = Layer.mock(Jobs)({
        start: (name, work) =>
          Effect.suspend(() => {
            if (now === "killed") return Effect.die("it was killed when the copy was there and before this")
            if (now === "full") return Effect.fail(new Unavailable({ needs: "a job", says: "dsh has as many as it takes" }))
            started.push(name)
            return Effect.as(Effect.exit(work), { id: name, name, started_at: Time.make("2026-12-23T12:00:00.000Z") })
          })
      })
      const one = nights.run as Effect.Effect<unknown, Error, Jobs>
      yield* Effect.gen(function*() {
        yield* Effect.exit(one)
        expect(readdirSync(join(w.state, "copies"))).toHaveLength(1)
        now = "full"
        yield* one
        expect(started).toEqual([])
        now = "free"
        yield* Effect.andThen(one, one)
      }).pipe(Effect.provide(Layer.merge(layerUnused, jobs).pipe(Layer.provideMerge(layerStoresOf(w)))))
      expect(readdirSync(join(w.state, "copies"))).toEqual([`${new Date().toISOString().slice(0, 10)}.db`])
      expect(started).toEqual(["cleanup"])
    }).pipe(Effect.provide(layerSystem)), 60_000)
})

describe("each week", () => {
  const { layer } = world({ opens: true })
  it.effect("the time of the checks is looked at once, when the week ends", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-27T23:50:00.000Z")
      const store = yield* Store
      const time = Time.make("2026-12-24T10:00:00.000Z")
      yield* store.transaction((tx) =>
        tx.insert("check_result", { tree_key: TreeKey.make("a".repeat(64)), suite: "full", attempt: 1, asked_by: cto, state: "passed", exit_code: 0, log_path: null, seconds: 60, started_at: time, ended_at: time }))
      yield* Effect.forkScoped(keep(checksTime as never))
      const weeks = store.rows("event", { kind: "check.week" })
      yield* Effect.repeat(Effect.andThen(pass("30 minutes"), weeks), { until: (rows) => rows.length > 0 })
      yield* pass("1 day")
      expect((yield* weeks).map(({ data }) => data)).toEqual([{ full_p90: 60, quick_p90: null }])
      expect(yield* store.rows("session")).toEqual([])
    }).pipe(Effect.provide(Layer.merge(layerUnused, layer))))
})
