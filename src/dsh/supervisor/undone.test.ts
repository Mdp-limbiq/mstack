import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { giveAgain } from "../../core/duties/state/give-again.ts"
import { Address } from "../../core/schema/address.ts"
import { readMessageBody } from "../../core/schema/message-text.ts"
import { dutyId, dutyMessageId } from "../../core/schema/duties.ts"
import type { OwedNow } from "../../core/services/duties.ts"
import type { EndOfTurn } from "../../core/services/host.ts"
import { Records } from "../../core/services/records.ts"
import { MachineStore, Store } from "../../core/services/store.ts"
import { requestFile } from "../../programs/owner-side/fixtures/desk.ts"
import { AtWork } from "./at-work.ts"
import { keepEvent } from "./fibers/turns.ts"
import { stopTurns } from "./fibers/enters.ts"
import { accountsWith } from "./fixtures/accounts.ts"
import { arrives, cto, dates, duty, lineCto, openChange, turnEnds, world, writer } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"
import { recover } from "./recover.ts"

const well: EndOfTurn = { _tag: "Ended" }

const writing: OwedNow = {
  ...duty,
  id: dutyId({ kind: "write", subject: dates, address: writer }),
  kind: "write",
  subject: dates,
  address: writer,
  says: "Write the change `dates` and hand it over."
}

const stateOf = (one: OwedNow) => Effect.flatMap(Store, (store) => store.row("duty_state", { duty: one.id, revision: one.revision }))
const kinds = Effect.flatMap(Store, (store) =>
  Effect.map(store.rows("event", {}, { order: ["seq"] }), (events) => events.map(({ kind }) => kind).filter((kind) => kind.startsWith("duty"))))

/** The bus brings each message of the supervisor to who it is for. */
const travels = Effect.gen(function*() {
  const store = yield* Store
  const arrived = new Set((yield* store.rows("inbox")).map(({ message }) => message))
  for (const row of yield* store.rows("outbox")) {
    if (arrived.has(row.message)) continue
    yield* store.transaction((tx) =>
      tx.insert("inbox", {
        message: row.message,
        address: row.address,
        kind: row.kind,
        subject: row.subject,
        from_address: row.from_address,
        reply_to: null,
        wakes: "yes",
        state: "waiting",
        given_to: null,
        attempts: 0,
        body_path: row.body_path,
        body_sha256: row.body_sha256,
        at: tx.at
      }))
  }
})
const round = Effect.andThen(giveAll, Effect.andThen(travels, giveAll))

describe("a duty that was left undone", () => {
  it.effect("waits for the configured reminder and passes up exactly on the project's second attempt", () => {
    const records = { mstackYaml: { settings: { duties: { attempts: 2 } } } }
    const { goals, layer } = world({ opens: true, owed: [writing], records })
    // The project cannot postpone a reminder. Exercise the timer with a different package interval.
    const later = Effect.updateService(Records, (service) => ({
      ...service, settings: Effect.map(service.settings, (one) => ({ ...one, duties: { ...one.duties, reminder_seconds: 45 } }))
    }))
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* round
      yield* turnEnds(writer, well)
      yield* pass("44 seconds")
      yield* round
      expect(goals.size).toBe(0)
      expect(yield* stateOf(writing)).toMatchObject({ attempt: 1, passed_to: null })
      yield* pass("1 second")
      yield* giveAll
      expect([...goals.values()]).toMatchObject([{ rounds: 1 }])
      yield* turnEnds(writer, well)
      expect(goals.size).toBe(0)
      expect(yield* stateOf(writing)).toMatchObject({ attempt: 2, waits_for: "cto", passed_to: lineCto })
      expect(yield* (yield* Store).rows("outbox", { kind: "duty.escalated" })).toMatchObject([{
        address: lineCto, message: dutyMessageId({ duty: writing.id, revision: writing.revision, given: 0, attempt: 2 })
      }])
    }).pipe(later, Effect.provide(layer))
  })

  it.effect("is a goal with the rounds that are left, and passes up after the third time", () => {
    const { asked, goals, layer } = world({ opens: true, owed: [writing] })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* round
      expect(asked).toEqual(["open", expect.stringContaining("Write the change")])
      yield* turnEnds(writer, well)
      expect(yield* stateOf(writing)).toMatchObject({ attempt: 1, passed_to: null })

      yield* giveAll
      const [goal] = [...goals.values()]
      expect(goal).toMatchObject({ rounds: 2 })
      expect(goal!.text).toMatch(/Write the change[^]*mstack closes this goal when it is done; you do not/)
      // dsh starts the rounds. Another pass makes no other goal and no other message
      yield* giveAll
      expect(asked).toHaveLength(2)

      yield* turnEnds(writer, well)
      expect(yield* stateOf(writing)).toMatchObject({ attempt: 2, passed_to: null })
      expect(goals.size).toBe(1)
      yield* turnEnds(writer, well)
      expect(goals.size).toBe(0)
      expect(yield* stateOf(writing)).toMatchObject({ attempt: 3, waits_for: "cto", passed_to: lineCto })

      yield* round
      const said = yield* store.row("outbox", { kind: "duty.escalated" })
      expect(said).toMatchObject({ address: lineCto, subject: dates, message: dutyMessageId({ duty: writing.id, revision: writing.revision, given: 0, attempt: 3 }) })
      expect(asked.at(-1)).toMatch(/mstack direct dates/)
      expect(asked.at(-1)).toMatch(/writer\/dates got the message/)
      // Nobody asks the writer while its CTO has it
      expect(asked.filter((one) => one.includes("Write the change `dates` and hand it over.\n") || one === "open")).toHaveLength(3)
    }).pipe(Effect.provide(layer))
  })

  it.effect("is not taken from its CTO by a pass that knew it from before", () => {
    const { asked, goals, layer, meanwhile } = world({ opens: true, owed: [writing] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* round
      yield* turnEnds(writer, well)
      yield* giveAll
      yield* turnEnds(writer, well)
      // The last round of its goal
      yield* (yield* Store).transaction((tx) => tx.update("session", { address: writer }, { state: "busy" }))
      const context = yield* Effect.context<Store | AtWork>()
      meanwhile.next = Effect.orDie(Effect.provideContext(turnEnds(writer, well) as Effect.Effect<void, Error, Store | AtWork>, context))
      yield* giveAll
      expect(yield* stateOf(writing)).toMatchObject({ attempt: 3, waits_for: "cto", passed_to: lineCto })
      expect(goals.size).toBe(0)
      yield* round
      expect(asked.at(-1)).toMatch(/mstack direct dates/)
    }).pipe(Effect.provide(layer))
  })

  it.effect("is given to its CTO although a pass that knew it from before found its message", () => {
    const { asked, layer, meanwhile } = world({ opens: true, owed: [writing] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      // Its CTO is there, and something else waits for it
      yield* arrives("Look at the totals", "yes", { address: lineCto })
      yield* round
      yield* turnEnds(lineCto, well)
      yield* turnEnds(writer, well)
      yield* giveAll
      yield* turnEnds(writer, well)
      yield* (yield* Store).transaction((tx) => tx.update("session", { address: writer }, { state: "busy" }))
      yield* arrives("And at the dates", "yes", { address: lineCto })
      const context = yield* Effect.context<Store | AtWork>()
      const passesUp = Effect.andThen(turnEnds(writer, well), travels) as Effect.Effect<void, Error, Store | AtWork>
      meanwhile.next = Effect.orDie(Effect.provideContext(passesUp, context))
      yield* giveAll
      yield* turnEnds(lineCto, well)
      yield* giveAll
      expect(asked.filter((text) => text.includes("mstack direct dates"))).toHaveLength(1)
    }).pipe(Effect.provide(layer))
  })

  it.effect("a writer's duty still passes from the line CTO to the general CTO", () => {
    const { layer } = world({ opens: true, owed: [writing] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      for (const address of [writer, lineCto]) {
        for (let turn = 0; turn < 3; turn++) {
          yield* round
          yield* turnEnds(address, well)
        }
      }
      expect(yield* stateOf(writing)).toMatchObject({ attempt: 6, passed_to: cto })
      const sent = yield* (yield* Store).rows("outbox", { kind: "duty.escalated" })
      expect(sent.map(({ address }) => address).sort()).toEqual([cto, lineCto])
    }).pipe(Effect.provide(layer))
  })

  it.effect("starts again with new messages when it is given again", () => {
    const { asked, layer } = world({ opens: true, owed: [writing] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* round
      for (let turn = 0; turn < 3; turn += 1) {
        yield* turnEnds(writer, well)
        yield* giveAll
      }
      expect(yield* stateOf(writing)).toMatchObject({ passed_to: lineCto })
      yield* (yield* Store).transaction((tx) => giveAgain(tx, writing.id))
      const before = asked.length
      yield* round
      expect(yield* stateOf(writing)).toMatchObject({ given: 1, attempt: 0, passed_to: null })
      expect(asked.slice(before).filter((one) => one.includes("duty from supervisor, about dates"))).toHaveLength(1)
      expect(yield* kinds).toContain("duty.waited")
    }).pipe(Effect.provide(layer))
  })

  it.effect("passes further up when the role above leaves it undone too, and stops at the owner's chat", () => {
    const files = { [`requests/${duty.subject}.md`]: requestFile({ state: "confirmed" }) }
    const { goals, layer } = world({ opens: true, owed: [duty], records: { files } })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      for (let turn = 0; turn < 3; turn += 1) {
        yield* round
        yield* turnEnds(cto, well)
      }
      expect(yield* stateOf(duty)).toMatchObject({ attempt: 3, passed_to: "controller" })
      yield* pass("1 hour")
      yield* round
      const said = yield* store.rows("outbox", { address: Address.make("controller") })
      expect(said).toHaveLength(1)
      // It is shown to the owner as it is
      const { attempts, owed } = yield* Effect.fromResult(readMessageBody("duty.escalated", yield* store.readText({ path: said[0]!.body_path, sha256: said[0]!.body_sha256 })))
      expect(owed).toBe("repartir el pedido en partes («Facturas con fecha»)")
      expect(attempts).toEqual(["el director técnico recibió el encargo y terminó su turno sin hacerlo", "recordatorio 1: pasó lo mismo", "recordatorio 2: pasó lo mismo"])
      expect(yield* store.rows("session")).toHaveLength(1)
      expect(goals.size).toBe(0)
    }).pipe(Effect.provide(layer))
  })

  it.effect("a duty that is done ends its goal, and the one that stays has another", () => {
    const other = { ...duty, id: dutyId({ kind: duty.kind, subject: "2026-12-22-totales", address: cto }), subject: "2026-12-22-totales", says: "The totals" }
    const owed = [duty, other]
    const { goals, layer } = world({ opens: true, owed })
    return Effect.gen(function*() {
      yield* setClock()
      yield* round
      yield* turnEnds(cto, well)
      yield* giveAll
      expect([...goals.values()]).toEqual([{ rounds: 2, text: expect.stringMatching(/The request is confirmed[^]*The totals/) }])
      owed.shift()
      yield* turnEnds(cto, well)
      expect(goals.size).toBe(0)
      yield* giveAll
      expect([...goals.values()]).toEqual([{ rounds: 1, text: expect.not.stringContaining("The request is confirmed") }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("waits with no goal and no attempt while it waits for something", () => {
    const waits = { ...duty, waits_for: "reply" as const }
    const { asked, goals, layer } = world({ opens: true, owed: [waits] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* round
      yield* arrives("something else")
      yield* giveAll
      yield* turnEnds(cto, well)
      yield* giveAll
      expect(asked).toHaveLength(2)
      expect(goals.size).toBe(0)
      expect(yield* stateOf(duty)).toMatchObject({ attempt: 0, waits_for: "reply" })
    }).pipe(Effect.provide(layer))
  })

  it.effect("a new message ends the goal, and is given in its place", () => {
    const { asked, goals, layer } = world({ opens: true, owed: [duty] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* round
      yield* turnEnds(cto, well)
      yield* giveAll
      expect(goals.size).toBe(1)
      yield* arrives("The owner says something else")
      yield* turnEnds(cto, well)
      expect(goals.size).toBe(0)
      yield* giveAll
      expect(asked.at(-1)).toContain("The owner says something else")
    }).pipe(Effect.provide(layer))
  })

  it.effect("a cut spends no attempt and adds none, and its goal goes: what is left is said again", () => {
    const { asked, goals, layer, open } = world({ opens: true, owed: [duty] })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* round
      yield* turnEnds(cto, well)
      yield* giveAll
      expect(goals.size).toBe(1)
      // dsh starts again: what it had in memory is not there
      const atWork = yield* AtWork
      for (const one of [atWork.goals, atWork.ends, atWork.well, goals]) one.clear()
      yield* recover
      yield* round
      expect(yield* stateOf(duty)).toMatchObject({ attempt: 1 })
      expect(goals.size).toBe(0)
      expect(asked.at(-1)).toContain(dutyMessageId({ duty: duty.id, revision: duty.revision, given: 0, attempt: 1 }))
      expect(open.size).toBe(1)
      yield* turnEnds(cto, well)
      expect(yield* stateOf(duty)).toMatchObject({ attempt: 2 })
      yield* giveAll
      expect([...goals.values()]).toMatchObject([{ rounds: 1 }])
      expect(yield* store.rows("session", { state: { not: "ended" } })).toHaveLength(1)
    }).pipe(Effect.provide(layer))
  })
})

describe("an account that is spent", () => {
  const spent: EndOfTurn = { _tag: "Quota", code: "usage_limit_reached", resets_at: "2026-12-23T14:00:00.000Z" as never }

  it.effect("its turn waits for the reset with no attempt lost, and goes on by itself with the same goal count", () => {
    const { asked, goals, layer } = world({ opens: true, owed: [duty] })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* round
      yield* turnEnds(cto, well)
      yield* giveAll
      expect(goals.size).toBe(1)
      yield* turnEnds(cto, spent)
      expect(goals.size).toBe(0)
      yield* round
      expect(yield* stateOf(duty)).toMatchObject({ attempt: 1, waits_for: "account" })
      const before = asked.length
      yield* pass("119 minutes")
      yield* round
      expect(asked).toHaveLength(before)
      // The owner has one notice of it, that does not wake their chat
      expect(yield* store.rows("outbox", { kind: "notice" })).toHaveLength(1)

      yield* pass("1 minute")
      yield* round
      expect(asked).toHaveLength(before + 1)
      expect(yield* stateOf(duty)).toMatchObject({ attempt: 1, waits_for: null })
      yield* turnEnds(cto, well)
      expect(yield* stateOf(duty)).toMatchObject({ attempt: 2 })
      expect(yield* (yield* MachineStore).rows("account_state")).toMatchObject([{ state: "open" }])
      const events = (yield* store.rows("event", {}, { order: ["seq"] })).map(({ kind }) => kind)
      expect(events.filter((kind) => kind.startsWith("account"))).toEqual(["account.spent", "account.open"])
    }).pipe(Effect.provide(layer))
  })
})

describe("an account that is spent twice in one day", () => {
  it.effect("is told to the owner each time", () => {
    const at = (resets_at: string): EndOfTurn => ({ _tag: "Quota", code: "usage_limit_reached", resets_at: resets_at as never })
    const { layer } = world({ opens: true, owed: [duty] })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* round
      yield* turnEnds(cto, at("2026-12-23T14:00:00.000Z"))
      yield* pass("2 hours")
      // Still spent when it is tried again: it is the same stop
      yield* round
      yield* turnEnds(cto, at("2026-12-23T14:30:00.000Z"))
      expect(yield* store.rows("outbox", { kind: "notice" })).toHaveLength(1)
      yield* pass("30 minutes")
      yield* round
      yield* turnEnds(cto, well)
      yield* pass("1 hour")
      yield* round
      yield* turnEnds(cto, at("2026-12-23T20:00:00.000Z"))
      const told = yield* store.rows("outbox", { kind: "notice" })
      expect(told.map(({ subject }) => subject).sort()).toEqual(["2026-12-23-quota-main-120000", "2026-12-23-quota-main-153000"])
      expect(yield* (yield* Records).list("notice")).toHaveLength(2)
    }).pipe(Effect.provide(layer))
  })
})

describe("a turn that is stopped", () => {
  const session = Effect.flatMap(Store, (store) => Effect.map(store.row("session", { state: "busy" }), (row) => row!.id))
  const stop = arrives("The owner changed their mind", "enters", { address: writer, kind: "stop", from_address: cto })

  it.effect("is told so inside it, is cut a minute later, and who stopped it says how it goes on", () => {
    const { asked, busy, goals, layer } = world({ opens: true, owed: [writing] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* round
      busy.add(yield* session)
      yield* stop
      yield* stopTurns
      yield* stopTurns
      expect(asked.filter((one) => one.startsWith("into the turn"))).toEqual([expect.stringContaining("changed their mind")])
      yield* pass("59 seconds")
      yield* stopTurns
      expect(asked.at(-1)).not.toContain("stop:")
      yield* pass("1 second")
      yield* stopTurns
      expect(asked.at(-1)).toContain("stop:")
      yield* turnEnds(writer, { _tag: "Cancelled" })
      yield* round
      expect(goals.size).toBe(0)
      expect(yield* stateOf(writing)).toMatchObject({ waits_for: "cto", passed_to: cto })
      expect(asked.at(-1)).toMatch(/duty.escalated[^]*general-cto stopped writer\/dates/)
    }).pipe(Effect.provide(layer))
  })

  it.effect("a stop for one that does nothing starts no turn", () => {
    const { asked, layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* stop
      yield* stopTurns
      yield* giveAll
      expect(asked).toEqual([])
    }).pipe(Effect.provide(layer))
  })

  it.effect("a change that was abandoned cuts it at once", () => {
    const { asked, busy, layer } = world({ opens: true, owed: [writing] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* round
      busy.add(yield* session)
      yield* arrives("It is not needed", "stops", { address: writer, kind: "change.abandoned", from_address: cto })
      yield* stopTurns
      expect(asked.at(-1)).toContain("stop: general-cto abandoned the change")
      yield* turnEnds(writer, { _tag: "Cancelled" })
      expect((yield* (yield* Store).rows("inbox")).map(({ state }) => state)).toEqual(["done", "done"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("a change that was abandoned cuts it also when its turn has not begun, and dsh says that it is idle", () => {
    const { asked, layer } = world({ opens: true, owed: [writing] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* round
      yield* arrives("It is not needed", "stops", { address: writer, kind: "change.abandoned", from_address: cto })
      yield* stopTurns
      expect(asked.at(-1)).toContain("stop: general-cto abandoned the change")
    }).pipe(Effect.provide(layer))
  })
})

it.effect("a round that was refused before it began is not an attempt", () => {
  const { layer } = world({ opens: true, owed: [duty] })
  return Effect.gen(function*() {
    yield* setClock()
    yield* round
    yield* turnEnds(cto, well)
    const { refused } = yield* AtWork
    const { id } = (yield* (yield* Store).row("session", {}))!
    yield* keepEvent({ session: id, _tag: "TurnStarted", turn: 2 })
    // For the figures, that have no other way to know when a turn began
    expect(yield* (yield* Store).rows("event", { kind: "session.turn-started" })).toMatchObject([{ subject: cto, data: { session: id, address: cto, turn: 2 } }])
    refused.add(id)
    yield* turnEnds(cto, { _tag: "Failed", why: "the turn ended as `blocked`" })
    expect(yield* stateOf(duty)).toMatchObject({ attempt: 1 })
    expect(yield* (yield* Store).row("session", {})).toMatchObject({ state: "idle" })
  }).pipe(Effect.provide(layer))
})

it.effect("the conversation of a CTO is made shorter between two turns, once it is long", () => {
  const { asked, layer, tokens } = world({ opens: true })
  return Effect.gen(function*() {
    yield* setClock()
    yield* arrives("hello")
    yield* giveAll
    tokens.now = 80_001
    yield* turnEnds(cto, well)
    yield* giveAll
    yield* giveAll
    expect(asked.filter((one) => one === "shorter")).toHaveLength(1)
    tokens.now = 10_000
    yield* arrives("and then?")
    yield* giveAll
    expect(asked.at(-1)).toContain("and then?")
  }).pipe(Effect.provide(layer))
})

it.effect("the limit between two turns is the one of the price of its cache", () => {
  const { asked, layer, tokens } = world({ opens: true })
  return Effect.gen(function*() {
    yield* setClock()
    yield* arrives("hello")
    yield* giveAll
    // What reading from the cache costs twice as much makes a long conversation dearer, and the limit is 60,000
    for (const [now, times] of [[60_000, 0], [60_001, 1]] as const) {
      tokens.now = now
      yield* turnEnds(cto, well)
      yield* giveAll
      yield* giveAll
      expect(asked.filter((one) => one === "shorter")).toHaveLength(times)
    }
  }).pipe(Effect.provide(accountsWith({ read: 0.1, write: 1 })), Effect.provide(layer))
})

it.effect("a CTO whose conversation cannot be made shorter now has its messages all the same, and it is tried after its next turn", () => {
  const { asked, jobs, layer, tokens } = world({ opens: true })
  return Effect.gen(function*() {
    yield* setClock()
    yield* arrives("hello")
    yield* giveAll
    tokens.now = 90_000
    yield* turnEnds(cto, well)
    jobs.now = "full"
    yield* giveAll
    // There is room again before it arrives, and nothing says so
    jobs.now = "at once"
    yield* arrives("and then?")
    yield* giveAll
    expect(asked.at(-1)).toContain("and then?")
    expect(asked).not.toContain("shorter")
    yield* turnEnds(cto, well)
    yield* giveAll
    expect(asked.at(-1)).toBe("shorter")
  }).pipe(Effect.provide(layer))
})

it.effect("a CTO waits ten minutes for a conversation that never ends getting shorter, and no more", () => {
  const { asked, jobs, layer, shortens, tokens } = world({ opens: true })
  jobs.now = "apart"
  shortens.now = Effect.never
  return Effect.gen(function*() {
    yield* setClock()
    yield* arrives("hello")
    yield* giveAll
    tokens.now = 90_000
    yield* turnEnds(cto, well)
    yield* giveAll
    yield* arrives("and then?")
    yield* pass("9 minutes")
    yield* giveAll
    expect(asked.at(-1)).toBe("shorter")
    yield* pass("1 minute")
    yield* giveAll
    expect(asked.at(-1)).toContain("and then?")
  }).pipe(Effect.provide(layer))
})

it.effect("the conversation of a new session is made shorter although the one of the session before it still is", () => {
  const { asked, jobs, layer, open, shortens, tokens } = world({ opens: true })
  jobs.now = "apart"
  shortens.now = Effect.never
  return Effect.gen(function*() {
    yield* setClock()
    yield* arrives("hello")
    yield* giveAll
    tokens.now = 90_000
    yield* turnEnds(cto, well)
    yield* giveAll
    yield* pass("1 second")
    yield* (yield* Store).transaction((tx) => tx.update("session", { address: cto }, { state: "ended" }))
    open.clear()
    shortens.now = Effect.succeed("done")
    yield* arrives("hello again")
    yield* giveAll
    yield* turnEnds(cto, well)
    yield* giveAll
    yield* pass("1 second")
    expect(asked.filter((one) => one === "shorter")).toHaveLength(2)
    yield* arrives("and then?")
    yield* giveAll
    expect(asked.at(-1)).toContain("and then?")
  }).pipe(Effect.provide(layer))
})

it.effect("a conversation that was made shorter has the prompt of now, and one that could stay keeps its own", () => {
  const { guidance, layer, open, tokens } = world({ opens: true })
  const long = Effect.gen(function*() {
    tokens.now = 80_001
    yield* turnEnds(cto, well)
    yield* giveAll
    tokens.now = 10_000
  })
  return Effect.gen(function*() {
    yield* setClock()
    const store = yield* Store
    const prompt = Effect.gen(function*() {
      const row = yield* store.row("session", {})
      return yield* store.readText({ path: row!.brief_path!, sha256: row!.brief_sha256! })
    })
    yield* arrives("hello")
    yield* giveAll
    const before = yield* prompt
    yield* long
    expect(yield* prompt).toBe(before)
    expect(open.size).toBe(1)

    guidance.system = "You are `general-cto`, of a newer mstack."
    yield* arrives("and then?")
    yield* giveAll
    // It is not given in the middle of a conversation
    expect(yield* prompt).toBe(before)
    yield* long
    expect(yield* prompt).toBe(guidance.system)
    // dsh gives it only to a session that it opens
    expect(open.size).toBe(0)
    expect(yield* store.rows("session", { state: { not: "ended" } })).toHaveLength(1)
  }).pipe(Effect.provide(layer))
})
