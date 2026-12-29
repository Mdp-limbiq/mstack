import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber } from "effect"
import type { Duration } from "effect"
import { ProjectName } from "../core/schema/ids.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { MachineStore } from "../core/services/store.ts"
import { pass, setClock } from "../../test/support/clock.ts"
import { layerMachineStore } from "../../test/support/store.ts"
import { isWaiting, waitForWake, waitLease } from "./wait.ts"
import { addWake, notTaken, positionOf, take, timeAfter, wakeAgain } from "./wakes.ts"

const facturas = ProjectName.make("facturas")
const other = ProjectName.make("other")

const start = (chat = "chat-1", projects = ["facturas"]) =>
  Effect.forkChild(waitForWake(chat, Effect.succeed(projects)), { startImmediately: true })

/** After every other fiber did what it could: the store in memory tells who waits in the same moment. */
const isRunning = (fiber: Fiber.Fiber<unknown, unknown>) => Effect.map(pass("1 second"), () => fiber.pollUnsafe() === undefined)

/** One of them passes 26 hours of the clock second by second, and that is work for a computer that has more to do. */
const test = (name: string, body: Effect.Effect<void, unknown, MachineStore>) =>
  it.effect(name, () => Effect.andThen(setClock(), body).pipe(Effect.provide(layerMachineStore)), 180_000)

const notifierFor = (lasts: Duration.Input, holder = "first") =>
  Effect.flatMap(MachineStore, (machine) => machine.transaction((tx) =>
    tx.put("lease", { name: "notifier", holder, expires_at: timeAfter(tx.at, lasts) })))

describe("a wait without a notifier", () => {
  test("refuses at once when the notifier lease is missing or expired", Effect.gen(function*() {
    yield* addWake(facturas, "chat-1", 1)
    const wait = waitForWake("chat-1", Effect.die("a refused wait must not look for projects"))
    expect(yield* Effect.flip(wait)).toMatchObject({ _tag: "Refused", rule: "no-notifier" })
    yield* notifierFor("0 seconds")
    expect(yield* Effect.flip(wait)).toMatchObject({ _tag: "Refused", rule: "no-notifier" })
    expect(yield* isWaiting("chat-1")).toBe(false)
    yield* notifierFor("30 seconds")
    expect(yield* waitForWake("chat-1", Effect.succeed(["facturas"]))).toBe("needed")
  }))

  test("refuses after 90 seconds without the notifier and releases the wait", Effect.gen(function*() {
    yield* notifierFor("30 seconds")
    const waiting = yield* start()
    yield* pass("119 seconds")
    expect(waiting.pollUnsafe()).toBeUndefined()
    expect(yield* isWaiting("chat-1")).toBe(true)
    yield* pass("1 second")
    expect(waiting.pollUnsafe()).toBeDefined()
    expect(yield* Effect.flip(Fiber.join(waiting))).toMatchObject({ _tag: "Refused", rule: "no-notifier" })
    expect(yield* isWaiting("chat-1")).toBe(false)
  }))

  test("keeps waiting through a notifier restart and ends on the next wake", Effect.gen(function*() {
    yield* notifierFor("30 seconds")
    const waiting = yield* start()
    yield* pass("119 seconds")
    expect(waiting.pollUnsafe()).toBeUndefined()
    yield* notifierFor("30 seconds", "second")
    yield* pass("1 second")
    // A second interruption gets its own time to restart, even when the lease was released.
    yield* (yield* MachineStore).transaction((tx) => tx.remove("lease", { name: "notifier" }))
    yield* pass("60 seconds")
    expect(yield* isRunning(waiting)).toBe(true)
    yield* notifierFor("30 seconds", "third")
    yield* addWake(facturas, "chat-1", 1)
    expect(yield* Fiber.join(waiting)).toBe("needed")
  }))
})

describe("a wait", () => {
  const withNotifier = (name: string, body: Effect.Effect<void, unknown, MachineStore>) =>
    test(name, Effect.andThen(notifierFor("2 days"), body))

  withNotifier("ends at once when something arrived before it and nobody took it", Effect.gen(function*() {
    yield* addWake(facturas, "chat-1", 7)
    expect(yield* waitForWake("chat-1", Effect.succeed(["facturas"]))).toBe("needed")
  }))

  withNotifier("does not end for what was taken, for another chat, or for a project that this controller left", Effect.gen(function*() {
    yield* addWake(facturas, "chat-1", 7)
    yield* take(yield* notTaken("chat-1", ["facturas"]))
    yield* addWake(facturas, "chat-2", 8)
    yield* addWake(other, "chat-1", 9)
    const waiting = yield* start()
    expect(yield* isRunning(waiting)).toBe(true)
    yield* addWake(facturas, "chat-1", 10)
    expect(yield* Fiber.join(waiting)).toBe("needed")
  }))

  withNotifier("goes on with nothing to say, is seen alive all that time, and also after the Mac slept", Effect.gen(function*() {
    const waiting = yield* start()
    for (let step = 0; step < 60; step++) {
      yield* pass("45 seconds")
      expect(yield* isWaiting("chat-1")).toBe(true)
    }
    yield* pass("26 hours")
    expect(yield* isWaiting("chat-1")).toBe(true)
    yield* addWake(facturas, "chat-1", 1)
    expect(yield* Fiber.join(waiting)).toBe("needed")
    expect(yield* isWaiting("chat-1")).toBe(false)
  }))

  withNotifier("is replaced by a newer one of the same chat, that goes on", Effect.gen(function*() {
    const first = yield* start()
    const elsewhere = yield* start("chat-2")
    const second = yield* start()
    expect(yield* Fiber.join(first)).toBe("replaced")
    expect(yield* isRunning(second)).toBe(true)
    expect(yield* isRunning(elsewhere)).toBe(true)
    expect(yield* isWaiting("chat-1")).toBe(true)
    yield* addWake(facturas, "chat-1", 3)
    expect(yield* Fiber.join(second)).toBe("needed")
  }))

  withNotifier("ends when another chat has its place, and wakes for the projects that the chat has now", Effect.gen(function*() {
    let projects: ReadonlyArray<string> | undefined = ["facturas"]
    const now = Effect.suspend(() => Effect.succeed(projects))
    const grows = yield* Effect.forkChild(waitForWake("chat-1", now), { startImmediately: true })
    yield* addWake(other, "chat-1", 9)
    expect(yield* isRunning(grows)).toBe(true)
    projects = ["facturas", "other"]
    yield* pass("5 seconds")
    expect(yield* Fiber.join(grows)).toBe("needed")

    yield* take(yield* notTaken("chat-1", projects))
    const left = yield* Effect.forkChild(waitForWake("chat-1", now), { startImmediately: true })
    expect(yield* isRunning(left)).toBe(true)
    projects = undefined
    yield* pass("5 seconds")
    expect(yield* Fiber.join(left)).toBe("replaced")
    expect(yield* isWaiting("chat-1")).toBe(false)
  }))

  withNotifier("does not say twice the same while the chat is at work, and says it again when nobody read it", Effect.gen(function*() {
    yield* addWake(facturas, "chat-1", 7)
    const wait = Effect.forkChild(waitForWake("chat-1", Effect.succeed(["facturas"])), { startImmediately: true })
    expect(yield* Fiber.join(yield* wait)).toBe("needed")
    // The turn ended and the hook asked for another wait. What it is told now it reads with the first one
    const second = yield* wait
    yield* addWake(facturas, "chat-1", 8)
    expect(yield* isRunning(second)).toBe(true)
    yield* take(yield* notTaken("chat-1", ["facturas"]))
    expect(yield* isRunning(second)).toBe(true)
    yield* addWake(facturas, "chat-1", 9)
    expect(yield* Fiber.join(second)).toBe("needed")

    const third = yield* wait
    yield* pass("9 minutes")
    expect(yield* isRunning(third)).toBe(true)
    yield* pass("1 minute")
    expect(yield* Fiber.join(third)).toBe("needed")
  }))

  test("looks dead when it was killed and its lease ended", Effect.gen(function*() {
    const { transaction } = yield* MachineStore
    yield* transaction((tx) => tx.put("lease", { name: waitLease("chat-1"), holder: "killed", expires_at: tx.at }))
    yield* pass("1 second")
    expect(yield* isWaiting("chat-1")).toBe(false)
  }))

  withNotifier("does not wake the chat because the store failed for a moment", Effect.gen(function*() {
    const store = yield* MachineStore
    let failures = 2
    const failing = MachineStore.of({
      ...store,
      waitFor: (look) =>
        Effect.suspend(() =>
          failures-- > 0 ? Effect.fail(new Unavailable({ needs: "machine.db", says: "the disk is full" })) : store.waitFor(look)
        )
    })
    const waiting = yield* Effect.provideService(start(), MachineStore, failing)
    yield* addWake(facturas, "chat-1", 3)
    expect(yield* isRunning(waiting)).toBe(true)
    yield* pass("30 seconds")
    expect(yield* isRunning(waiting)).toBe(true)
    yield* pass("30 seconds")
    expect(yield* Fiber.join(waiting)).toBe("needed")
  }))
})

describe("the wakes of a chat", () => {
  test("are one for each position, and a new chat starts from the first", Effect.gen(function*() {
    yield* addWake(facturas, "chat-1", 7)
    yield* take(yield* notTaken("chat-1", ["facturas"]))
    yield* addWake(facturas, "chat-1", 7)
    expect(yield* notTaken("chat-1", ["facturas"])).toEqual([])
    expect(yield* positionOf(facturas, "chat-1")).toBe(7)
    expect(yield* positionOf(facturas, "chat-2")).toBe(0)
  }))

  test("that arrive while the others are read are not taken with them", Effect.gen(function*() {
    yield* addWake(facturas, "chat-1", 7)
    const read = yield* notTaken("chat-1", ["facturas"])
    yield* addWake(facturas, "chat-1", 8)
    yield* take(read)
    expect((yield* notTaken("chat-1", ["facturas"])).map(({ event_seq }) => event_seq)).toEqual([8])
  }))

  test("wait again for what has no position, and the position stays", Effect.gen(function*() {
    yield* addWake(facturas, "chat-1", 7)
    yield* take(yield* notTaken("chat-1", ["facturas"]))
    yield* pass("1 minute")
    yield* wakeAgain(facturas, "chat-1")
    yield* wakeAgain(other, "chat-1")
    expect((yield* notTaken("chat-1", ["facturas", "other"])).map(({ event_seq, project }) => [project, event_seq])).toEqual([["facturas", 7], ["other", 1]])
  }))
})
