import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Stream } from "effect"
import { pass, setClock } from "../../test/support/clock.ts"
import type { Caller } from "../core/program/caller.ts"
import { version } from "../core/program/version.ts"
import { Address } from "../core/schema/address.ts"
import { ChangeName, ProjectName, Uuid } from "../core/schema/ids.ts"
import { MachineStore, Store } from "../core/services/store.ts"
import { addWake, notTaken } from "../notifier/wakes.ts"
import answer from "./answer.ts"
import askOwner from "./ask-owner.ts"
import inbox from "./inbox.ts"
import notifyOwner from "./notify-owner.ts"
import { act, actOnce, desk, generalCto, requestFile } from "./owner-side/fixtures/desk.ts"
import { layerTeamDuties, passUp, says } from "./owner-side/fixtures/team.ts"

type Line = Record<string, any>
const service: Caller = { _tag: "Service" }

/** What `inbox --follow` gives while the rest of the test goes on. The clock moves only while a line is waited for. */
const follow = Effect.fnUntraced(function*(after?: number) {
  const lines: Array<Line> = []
  const call = { caller: service, requestId: Uuid.make("00000000-0000-4000-8000-000000000001") }
  const outputs = inbox.run("only", { follow: true, ...(after === undefined ? {} : { after }) }, call)
  const running = yield* Effect.forkScoped(Stream.runForEach(outputs, (line) => Effect.sync(() => void lines.push(line))))
  const step = Effect.andThen(Effect.promise(() => new Promise<void>((next) => setImmediate(next))), pass("50 millis"))
  return {
    lines,
    signals: () => lines.filter((line) => "seq" in line),
    until: (isThere: () => boolean) =>
      step.pipe(
        // One that ended gives nothing more
        Effect.andThen(Effect.suspend(() => (running.pollUnsafe() === undefined ? Effect.void : Fiber.join(running)))),
        Effect.repeat({ while: () => !isThere() })
      ),
    /** Long enough for whatever would come. */
    aWhile: step.pipe(Effect.repeat({ times: 40 }))
  }
})

const ask = (question: string, more: object = {}) =>
  actOnce(askOwner, "only", {
    kind: "product",
    question,
    case: "Un estudio.",
    options: [{ key: "A", text: "Sí", cost: "nada", recommended: true }, { key: "B", text: "No", cost: "nada" }],
    ...more
  }, { caller: generalCto })
const tell = (kind: string, text: string) => actOnce(notifyOwner, "only", { kind, text }, { caller: generalCto })
const markOfFirst = Effect.map(act(inbox, "only", {}), ([first]) => first!["mark"] as string)

const seqOf = (kind: "decision.asked" | "notice" | "duty.escalated" | "reply") =>
  Effect.map(Effect.flatMap(Store, (store) => store.row("event", { kind }, { order: ["-seq"] })), (row) => row!.seq)

/** With a request that the owner confirmed and the team did not take. */
const withRequest = Layer.provideMerge(layerTeamDuties, desk({ "requests/2026-12-20-facturas.md": requestFile({ state: "confirmed" }) }))

describe("what the notifier follows", () => {
  it.effect("shows the supervisor's line until marked, and only wakes for a notice that is not quiet", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const send = (to: string, line: string, quiet: boolean) => store.transaction((tx) => tx.send({
        kind: "happened", from: "supervisor", to: Address.make(to), subject: "dates",
        body: { what: "checks.passed", facts: {}, line, quiet }
      }))
      yield* send("general-cto", "For the CTO.", false)
      const quiet = yield* send("controller", "First.", true)
      const loud = yield* send("controller", "Second.", false)
      const items = yield* act(inbox, "only", {})
      expect(items.map(({ mark, text }) => [mark.split("@")[0], text])).toEqual([
        [`happened/${quiet}`, "First."], [`happened/${loud}`, "Second."]
      ])
      const its = yield* follow()
      yield* its.until(() => its.signals().length >= 2)
      expect(its.signals()).toMatchObject([
        { kind: "happened", mark: items[0]!["mark"], wakes: false },
        { kind: "happened", mark: items[1]!["mark"], wakes: true }
      ])
      yield* act(inbox, "only", { shown: items[0]!["mark"] })
      expect(yield* act(inbox, "only", {})).toEqual(items.slice(1))
    }).pipe(Effect.scoped, Effect.provide(desk())))

  it.effect("starts with the version, then what is open in its order, and then what arrives", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { id } = yield* ask("¿Uno?")
      const mark = yield* markOfFirst
      const its = yield* follow()
      yield* its.until(() => its.signals().length === 1)
      expect(its.lines[0]).toEqual({ version })
      expect(its.signals()).toEqual([{ seq: yield* seqOf("decision.asked"), mark, kind: "decision.asked", wakes: true }])

      yield* tell("notice", "Hay copia nueva")
      yield* its.until(() => its.signals().length === 2)
      expect(its.signals()[1]).toMatchObject({ kind: "notice", wakes: false })
      yield* tell("stopped", "Se detuvo el cobro")
      yield* passUp("2026-12-20-facturas")
      yield* says("reply", "Mañana no, hoy.")
      yield* its.until(() => its.signals().length === 5)
      expect(its.signals().slice(2)).toMatchObject([{ kind: "notice", wakes: true }, { kind: "duty.escalated", wakes: true }, { kind: "reply", wakes: true }])
      const seqs = its.signals().map(({ seq }) => seq as number)
      expect(seqs).toEqual(seqs.toSorted((a, b) => a - b))

      // It was said once, and what else changes in the store says nothing
      yield* act(inbox, "only", { shown: mark })
      yield* actOnce(answer, "only", { decision: id, option: "A", words: "Sí" })
      yield* its.aWhile
      expect(its.signals()).toHaveLength(5)
    }).pipe(Effect.scoped, Effect.provide(withRequest)))

  it.effect("what was shown and is still open does not wake, and what was closed is not there", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* ask("¿Uno?")
      const mark = yield* markOfFirst
      yield* act(inbox, "only", { shown: mark })
      yield* tell("stopped", "Se detuvo el cobro")
      const notice = (yield* act(inbox, "only", {}))[1]!
      yield* act(inbox, "only", { shown: notice["mark"] })
      const its = yield* follow()
      yield* its.until(() => its.signals().length === 1)
      yield* its.aWhile
      expect(its.signals()).toMatchObject([{ mark, wakes: false }])

      // Another text is another thing to show
      yield* ask("¿Uno?", { case: "Dos estudios." })
      yield* its.until(() => its.signals().length === 2)
      expect(its.signals()[1]).toMatchObject({ kind: "decision.asked", wakes: true })
      expect(its.signals()[1]!["mark"]).not.toBe(mark)
    }).pipe(Effect.scoped, Effect.provide(desk())))

  it.effect("a duty that passed up and a question do not wake again once they were shown", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* passUp("2026-12-20-facturas")
      yield* says("question", "¿Con impuestos?")
      const items = yield* act(inbox, "only", {})
      expect(items.map(({ mark }) => (mark as string).split("/")[0])).toEqual(["duty", "question"])
      const waiting = yield* follow()
      yield* waiting.until(() => waiting.signals().length === 2)
      expect(waiting.signals().map(({ wakes }) => wakes)).toEqual([true, true])

      yield* act(inbox, "only", { shown: items[0]!["mark"] })
      const one = yield* follow()
      yield* one.until(() => one.signals().length === 2)
      expect(one.signals()).toMatchObject([{ kind: "duty.escalated", mark: items[0]!["mark"], wakes: false }, { kind: "question", wakes: true }])
      yield* act(inbox, "only", { shown: items[1]!["mark"] })
      const none = yield* follow()
      yield* none.until(() => none.signals().length === 2)
      expect(none.signals().map(({ wakes }) => wakes)).toEqual([false, false])
      expect(yield* act(inbox, "only", {})).toHaveLength(2)
    }).pipe(Effect.scoped, Effect.provide(withRequest)))

  it.effect("goes on after a position, and says of one that was asked twice only the last time", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* ask("¿Uno?")
      const first = yield* seqOf("decision.asked")
      yield* ask("¿Dos?")
      yield* ask("¿Uno?", { case: "Dos estudios." })
      const all = yield* follow(0)
      yield* all.until(() => all.signals().length === 2)
      yield* all.aWhile
      expect(all.signals().map(({ mark }) => mark.split("@")[0])).toEqual(["decision/2026-12-23-dos", "decision/2026-12-23-uno"])
      const last = yield* seqOf("decision.asked")
      expect(all.signals().at(-1)!["seq"]).toBe(last)

      const after = yield* follow(first)
      yield* after.until(() => after.signals().length === 2)
      const none = yield* follow(last)
      yield* none.aWhile
      expect(none.signals()).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(desk())))

  it.effect("says every 15 seconds that it is there, with the ports of what is running", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* (yield* Store).transaction((tx) =>
        Effect.gen(function*() {
          const row = {
            change: ChangeName.make("fechas"), commit: null, unsaved: null, pid: null, pid_started_at: null, log_path: null,
            asked_by: "writer/fechas", asked_at: tx.at, ready_at: null, ended_at: null, end_reason: null
          }
          yield* tx.insert("serve", { ...row, side: "change", state: "ready", port_base: 4010 } as never)
          yield* tx.insert("serve", { ...row, side: "base", state: "starting", port_base: 4020 } as never)
        }))
      const its = yield* follow()
      const beats = () => its.lines.filter((line) => "serving" in line)
      yield* its.until(() => beats().length === 1)
      expect(beats()[0]).toEqual({ at: expect.any(String), serving: [4010] })
      yield* its.until(() => beats().length === 3)
      const [, second, third] = beats().map(({ at }) => Date.parse(at))
      expect(third! - second!).toBeGreaterThanOrEqual(14_900)
      expect(third! - second!).toBeLessThanOrEqual(15_100)
    }).pipe(Effect.scoped, Effect.provide(desk())))

  it.effect("takes nothing that a chat was woken for", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* ask("¿Uno?")
      yield* addWake(ProjectName.make("facturas"), "chat-1", 1)
      const its = yield* follow()
      yield* its.until(() => its.signals().length === 1)
      yield* its.aWhile
      expect(yield* notTaken("chat-1", ["facturas"])).toHaveLength(1)
      expect(yield* (yield* Store).rows("shown")).toEqual([])
      expect(yield* (yield* MachineStore).rows("wake", { taken_at: { not: null } })).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(desk())))
})
